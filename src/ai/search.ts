// AI 검색: 말로 쓴 질문 → (1) 검색어로 풀기 → (2) 받아 둔 자료에서 찾기(코드) → (3) 찾은 자료만 읽고 요약 → (4) 인용 검증.
//
// 원칙(CLAUDE.md):
//  - 원문은 코드가 가져온다. 모델은 건네받은 자료만 읽는다(조문 · 사건번호를 기억해 내지 않는다).
//  - 요약 문장마다 자료 번호가 붙고, 없는 번호를 단 문장은 버린다(check.ts).
//  - 조문은 오늘 시행본이다 — 기준일을 결과에 밝힌다.
//  - 단추를 눌렀을 때만 불리고, 보내기 전에 개인 번호를 가린다(mask.ts). 월 한도를 넘으면 부르지 않는다(budget.ts).
//  - 어떤 경우에도 예외를 던지지 않는다.
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { AI_SEARCH, MODELS } from "../answer/config.ts";
import { loadCorpus, resolveLaw } from "../corpus/corpus.ts";
import { getExeItem } from "../corpus/exeBase.ts";
import { DATA_DIR } from "../corpus/paths.ts";
import { rulingEntry, type RulingSourceKind } from "../corpus/rulings.ts";
import { taxlawEntry } from "../corpus/taxlawList.ts";
import { currentArticle } from "../search/browse.ts";
import { isNtsPrefix } from "../search/documents.ts";
import { parse, runSearch } from "../search/search.ts";
import { readable } from "../search/text.ts";
import { askClaude, hasApiKey, THINK_ROOM, type Ask, type AskRequest, type AskResult } from "./ask.ts";
import { costUsd, kstMonth, monthSpentUsd, recordUsage } from "./budget.ts";
import { checkAnswer, type AiPoint, type AiSource } from "./check.ts";
import { maskPersonal } from "./mask.ts";
import { prepaidNow, reserveCeiling } from "../billing/meter.ts";
import { prepaidAccounts } from "../billing/wallet.ts";
import { AccountError } from "../web/auth.ts";

export type { Ask } from "./ask.ts";

export interface AiOptions {
  /** 서버가 새 유료 요청 직전에 계정별 한도를 차감한다. 캐시 열람은 차감하지 않는다. */
  beforePaid?: () => Promise<void>;
  today: string;
  /** 기록을 둘 곳(기본: 자료 폴더) */
  dir?: string;
  ask?: Ask;
  hasKey?: boolean;
  budgetUsd?: number;
  user?: string;
  /** 선불 계정의 요청 — 서비스 전체(내부 원가) 월 예산 게이트를 적용하지 않는다. 생략하면 billingContext로 판단한다. */
  prepaid?: boolean;
}

export interface AiMiss {
  status: "not_available";
  reason: "no_key" | "over_budget" | "empty" | "no_sources" | "no_body" | "not_found" | "ai_failed";
  message: string;
  queries?: string[];
  /** 계정 한도·잔액 거절의 HTTP 상태(402 · 429). 없으면 200 */
  httpStatus?: number;
}

/** beforePaid(계정별 횟수 한도 · 최소 잔액 · 백업 중)의 거절을 AI 장애(ai_failed)가 아니라 한도 사유로 돌려준다 — 질문 모드(src/web/ask.ts)와 같은 reason */
export function quotaMiss(e: unknown): AiMiss {
  return { status: "not_available", reason: "over_budget", message: e instanceof Error ? e.message : "이용 한도를 확인하지 못했습니다.", ...(e instanceof AccountError && { httpStatus: e.status }) };
}

/**
 * 선불 계정이 AI 검색 · 사건 요약을 시작하기 전에 있어야 하는 사용 가능 잔액(원). 첫 호출(검색어 풀이)보다 큰 요약 호출의 예약 상한으로 잡아
 * 첫 호출만 되고 다음 호출에서 잔액 부족으로 끝나는(횟수는 차감된) 일을 줄인다. 입력 추정: 검색 요약은 자료 24건 · 사건 요약은 본문 상한(36,000자).
 */
export const aiMinimumKrw = (kind: "search" | "summary") => (kind === "search" ? reserveCeiling(MODELS.search, 25_000, 1500 + THINK_ROOM) : reserveCeiling(MODELS.search, 30_000, 3000 + THINK_ROOM));

export interface AiSearchFound {
  status: "found";
  /** 밖으로 보낸 질문(개인 번호를 가린 것) */
  question: string;
  /** 풀어 쓴 검색어 */
  queries: string[];
  /** 조문의 기준일(오늘 시행본) */
  asOf: string;
  /** 질문에 지난 연도가 적혀 있으면 그 연도 — 화면이 "그해 시행본은 조문 화면에서 확인"을 알린다 */
  pastYear?: string;
  points: AiPoint[];
  caveat: string;
  dropped: number;
  sources: Omit<AiSource, "text">[];
  model: string;
  promptVersion: string;
  syncedAt: string;
  /** 이번 검색 비용 · 이번 달 합계 · 한도(원) */
  krw: number;
  monthKrw: number;
  budgetKrw: number;
}

export type AiSearchResult = AiSearchFound | AiMiss;

const clip = (s: string, n: number) => {
  const t = s.replace(/[ \t]+/g, " ").replace(/\n{2,}/g, "\n").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
const ymd = (s: string) => (s && s.length === 8 ? `${s.slice(0, 4)}.${s.slice(4, 6)}.${s.slice(6, 8)}` : s);

export const budgetUsd = () => AI_SEARCH.budgetKrw / AI_SEARCH.krwPerUsd;
export const toKrw = (usd: number) => Math.round(usd * AI_SEARCH.krwPerUsd);
const thisMonth = () => kstMonth(new Date().toISOString());
/**
 * 이번 달 서비스 전체(내부 원가) 지출. 선불 계정의 사용량은 본인 잔액에서 1.5배로 차감되므로 내부 예산(AI_BUDGET_KRW)에 넣지 않는다 —
 * 넣으면 고객이 쓸수록 내부 계정이 먼저 막히고, 거꾸로 내부 사용이 고객을 막는다(docs/선불요금-설계.md).
 */
const internalSpentUsd = (dir: string) => {
  let paid: Set<string>;
  try { paid = prepaidAccounts(dir); } catch { paid = new Set(); } // 장부를 못 읽으면 아무도 빼지 않는다(예산은 더 엄격한 쪽으로)
  return monthSpentUsd(dir, thisMonth(), (u) => paid.has(u));
};
export const monthKrw = (dir: string = DATA_DIR) => toKrw(internalSpentUsd(dir));
const isPrepaid = (opts: Pick<AiOptions, "prepaid">) => opts.prepaid ?? prepaidNow();

/** 지금 AI를 부를 수 있는지. 못 부르면 이유. pendingUsd: 이미 나가 있는(아직 기록되지 않은) 호출의 어림 비용. 선불 계정은 열쇠만 본다(한도는 본인 잔액·횟수). */
export function aiGate(opts: Pick<AiOptions, "dir" | "hasKey" | "budgetUsd" | "prepaid"> = {}, pendingUsd = 0): AiMiss | undefined {
  if (!(opts.hasKey ?? hasApiKey())) {
    return { status: "not_available", reason: "no_key", message: "이 서버에 AI 열쇠가 없어 AI 기능을 쓸 수 없습니다. 일반 검색은 그대로 됩니다." };
  }
  if (isPrepaid(opts)) return undefined;
  const spent = internalSpentUsd(opts.dir ?? DATA_DIR);
  const limit = opts.budgetUsd ?? budgetUsd();
  if (spent + pendingUsd >= limit) {
    // 다 쓴 것이 아니라 나가 있는 요청의 예약 때문이면 그 요청이 끝난 뒤 다시 된다 — "다음 달까지"라고 하지 않는다
    const message =
      spent < limit && pendingUsd > 0
        ? `지금 진행 중인 AI 요청(질문 · AI 검색)의 예상 비용까지 더하면 이번 달 AI 한도(${AI_SEARCH.budgetKrw.toLocaleString()}원)에 닿습니다. 진행 중인 요청이 끝난 뒤에 다시 해 주세요. 일반 검색은 그대로 됩니다.`
        : `이번 달 AI 한도(${AI_SEARCH.budgetKrw.toLocaleString()}원)를 다 써서 다음 달까지 AI 기능이 꺼집니다. 일반 검색은 그대로 됩니다.`;
    return { status: "not_available", reason: "over_budget", message };
  }
  return undefined;
}

/**
 * 요청 하나(검색 = 호출 2번, 사건 요약 = 1번)가 쓸 수 있는 돈의 어림 상한. 실측은 검색 54~61원 · 사건 요약 약 110원(Sonnet 5.5)이라
 * 넉넉히 잡는다. 비용은 호출이 끝나야 기록되므로, 한도 바로 밑에서 여러 사람이 동시에 누르면 모두 문을 지나 한도를 넘긴다 —
 * 나가 있는 요청마다 이만큼을 미리 잡아 두고 끝나면 돌려받는다(이 프로세스 안에서).
 */
const HOLD_USD = 0.2;

/**
 * 나가 있는 요청의 예약(달러) 장부 하나 — AI 검색 · 사건 요약 · 질문 모드(src/web/ask.ts)가 같이 쓴다. 따로 두면 서로의 예약을
 * 몰라 한도를 넘긴다. 한도는 비용 기록 파일(자료 폴더)마다라 장부도 자료 폴더마다 둔다.
 */
const held = new Map<string, number>();
const heldKey = (dir?: string) => path.resolve(dir ?? DATA_DIR);

/** 그 자료 폴더에 지금 잡혀 있는 예약의 합(달러) */
export const aiHeldUsd = (dir?: string) => held.get(heldKey(dir)) ?? 0;

export interface AiHold {
  ok: true;
  /** 남은 예약을 돌려준다. 여러 번 불러도 한 번만. */
  release: () => void;
  /** 이만큼을 비용 기록에 적었다 — 그만큼 예약을 줄인다(적은 몫을 기록과 예약에 두 번 세지 않게). 예약보다 많이 써도 0 아래로는 안 간다. */
  spent: (usd: number) => void;
}

/**
 * 예약을 잡는다. 이미 쓴 돈 + 다른 요청의 예약이 한도에 닿으면 잡지 않고 이유를 준다(이 요청 몫은 넣지 않는다 — 한도 바로 밑에서도 하나는 된다).
 * amountUsd: 이 요청의 어림 상한(기본: AI 검색 · 사건 요약 한 번). 질문 모드는 답 하나의 예상 비용을 넘긴다.
 */
export function aiAcquire(opts: Pick<AiOptions, "dir" | "hasKey" | "budgetUsd" | "prepaid"> = {}, amountUsd = HOLD_USD): AiHold | { ok: false; miss: AiMiss } {
  const key = heldKey(opts.dir);
  const blocked = aiGate(opts, aiHeldUsd(opts.dir));
  if (blocked) return { ok: false, miss: blocked };
  // 선불 요청은 내부 예산 장부에 잡지 않는다 — 본인 잔액을 wallet이 예약한다(meteredCall).
  if (isPrepaid(opts)) return { ok: true, release: () => {}, spent: () => {} };
  let left = Number.isFinite(amountUsd) && amountUsd > 0 ? amountUsd : 0;
  held.set(key, aiHeldUsd(opts.dir) + left);
  const give = (usd: number) => {
    const d = Math.min(left, Number.isFinite(usd) && usd > 0 ? usd : 0);
    if (!(d > 0)) return;
    left -= d;
    const rest = (held.get(key) ?? 0) - d;
    if (rest > 1e-9) held.set(key, rest);
    else held.delete(key);
  };
  return { ok: true, release: () => give(left), spent: give };
}

/**
 * 모델을 부르고 비용을 적는다. usd는 이번 호출 비용.
 * 실패한 호출도 사용량이 있으면(답이 끊김 · 형식 오류 · 거절) 적는다. 사용량 없이 과금됐을 수 있는 실패(시간 초과)는
 * 보낸 글자 수 · 답 상한으로 어림해 적는다 — 한도는 넘치게 세는 쪽이 안전하다.
 */
export async function paidAsk(ask: Ask, req: AskRequest, dir: string, user?: string): Promise<AskResult & { usd: number }> {
  const r = await ask(req);
  const estimated = !r.usage && !r.ok && !!r.maybeBilled;
  // 한글은 대략 글자당 1토큰 안쪽 — 글자 수를 그대로 토큰으로 친다(넘치게)
  const usage = r.usage ?? (estimated ? { input_tokens: req.system.length + req.user.length, output_tokens: req.maxTokens + THINK_ROOM } : undefined);
  if (!usage) return { ...r, usd: 0 };
  const usd = costUsd(MODELS.search, usage);
  try {
    await recordUsage(dir, { at: new Date().toISOString(), kind: req.kind, model: r.model ?? MODELS.search, input: usage.input_tokens, output: usage.output_tokens, usd, ...(user && { user }), ...(estimated && { estimated: true }) });
  } catch {
    // 기록을 못 해도 답은 돌려준다
  }
  return { ...r, usd };
}

/** 재현 기록(CLAUDE.md 7): 어떤 모델 · 프롬프트 · 자료로 무슨 답을 냈는지 */
export async function logAnswer(dir: string, rec: object): Promise<void> {
  try {
    await mkdir(path.join(dir, "logs"), { recursive: true });
    await appendFile(path.join(dir, "logs", "ai-answers.jsonl"), JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n", "utf8");
  } catch {
    // 기록 실패는 답을 막지 않는다
  }
}

// ── (1) 검색어 풀기 ───────────────────────────────────────────────

export const REWRITE_SYSTEM = `당신은 한국 세법 자료 검색 도우미입니다. 사용자가 말로 쓴 질문을, 세무사 사무실의 세법 자료 검색창에 넣을 검색어로 바꿉니다.

검색창은 적은 낱말이 "모두" 들어 있는 자료만 찾습니다. 낱말이 많으면 아무것도 안 나옵니다. 그래서:
- 검색어 하나는 한두 낱말, 많아야 세 낱말로 짧게 씁니다.
- 일상어가 아니라 법령 · 예규 · 판례가 실제로 쓰는 용어로 씁니다(예: "아이 학원비" → "교육비").
- 첫 검색어는 질문의 핵심 개념을 가리키는 세법 용어 "한 낱말"입니다. 조문 제목에 그대로 나올 만한 말이 가장 좋습니다.
- 그 뒤에 서로 다른 각도의 검색어를 2~3개 더 냅니다.
- 질문에 이미 세법 자료에 쓰일 만한 낱말이 있으면 다른 말로 바꾸지 말고 그대로 씁니다. 낱말을 붙여 새 합성어를 만들지 않습니다(자료에 그런 낱말이 없으면 아무것도 안 나옵니다). 낱말 사이는 띄어 씁니다.
- "비과세", "공제", "가산세"처럼 혼자서는 너무 넓은 낱말은 단독 검색어로 쓰지 않고 다른 낱말과 짝지어 씁니다.
- 질문이 세법상 서로 다른 경우로 읽힐 수 있으면(취득 원인 · 소득 종류 · 납세자 유형 등이 적혀 있지 않을 때) 한 경우로 단정하지 말고 경우마다 검색어를 하나씩 냅니다.
- 법령 이름, 조문 번호, 사건번호는 적지 않습니다. 기억에 의존한 번호는 틀릴 수 있고, 찾는 일은 검색이 합니다.
- 연도 · 금액 · 사람 이름 같은 개별 사정은 뺍니다. "[가림]"은 가려진 개인정보이니 무시합니다.`;

const REWRITE_SCHEMA = {
  type: "object",
  properties: { queries: { type: "array", items: { type: "string" }, description: "검색어 3~4개. 각 한두 낱말." } },
  required: ["queries"],
  additionalProperties: false,
};

// ── (2) 자료 모으기 ───────────────────────────────────────────────

/** 검색어 하나에서 종류마다 가져올 건수 */
const TAKE = { articles: 3, bsc: 2, exe: 2, ntsCgmExpc: 3, ttSpecialDecc: 3, prec: 3, ntsDcs: 2 } as const;
const MAX_SOURCES = 24;
/** 찾은 자료가 가리키는 조문을 몇 개까지 넣을지 */
const MAX_CITED = 4;
const KIND_ORDER = ["조문", "기본통칙", "집행기준", "예규", "재결례", "판례", "심사례"];

type Draft = Omit<AiSource, "n">;
type CaseHit = { src: string; id: string; date: string; caseNo: string; title: string; snippet: string; outcome?: string };

function articleDraft(law: string, article: string, today: string): Draft | undefined {
  const a = currentArticle(law, article, today);
  return a && { kind: "조문", label: `${a.law} ${a.article}${a.title ? `(${a.title})` : ""}`, href: `?q=${encodeURIComponent(`${a.law} ${a.article}`)}`, text: clip(readable(a.text), 1400) };
}

/**
 * 글 속의 "○○법 제N조" 표기들(법령명 확인 전). 「소득세법」처럼 낫표로 싼 것, "구 소득세법"의 "구"도 다룬다.
 * 항 · 호는 떼고 조 단위로 돌려준다.
 */
export function lawArticleMentions(text: string): { law: string; article: string }[] {
  const out: { law: string; article: string }[] = [];
  for (const m of text.matchAll(/「?\s?([가-힣ㆍ·]+법(?:\s?시행령|\s?시행규칙)?)\s?」?\s?(제\d+조(?:의\d+)?)/g)) {
    out.push({ law: m[1].replace(/^구(?=[가-힣])/, "").replace(/\s+/g, " "), article: m[2] });
  }
  return out;
}

/** 글 속의 "○○법 제N조" 표기들 → 받아 둔 법령의 조문("법령명|제N조"). 법령명을 못 알아보면 버린다. */
function articleRefs(text: string): string[] {
  const out: string[] = [];
  for (const m of lawArticleMentions(text)) {
    const law = resolveLaw(m.law);
    if (law.ok) out.push(`${law.law.currentName}|${m.article}`);
  }
  return out;
}

async function gatherOne(q: string, today: string, cited: Map<string, Set<string>>): Promise<Draft[]> {
  const out: Draft[] = [];
  const r = await runSearch(q, { today, limit: 5 });
  if (r.type !== "keyword") return out;
  // 조문: 검색어가 제목에 든 것 위주로. 본문에만 든 조문은 엉뚱한 것이 많아 하나만.
  const hits = r.articles?.hits ?? [];
  for (const h of [...hits.filter((x) => x.in === "title").slice(0, TAKE.articles), ...hits.filter((x) => x.in !== "title").slice(0, 1)].slice(0, TAKE.articles)) {
    const d = articleDraft(h.law, h.article, today);
    if (d) out.push(d);
  }
  // 찾은 재결례가 관련법령으로 적은 조문(사건마다 한 번씩 센다)
  if (r.ttSpecialDecc?.status === "found") for (const h of r.ttSpecialDecc.hits) addCited(cited, `?doc=${h.src}:${h.id}`, h.cites.flatMap(articleRefs));
  for (const h of r.bsc?.hits.slice(0, TAKE.bsc) ?? []) {
    out.push({ kind: "기본통칙", label: `${h.law} 기본통칙 ${h.no}${h.title ? `(${h.title})` : ""}`, href: `?q=${encodeURIComponent(`${h.law} ${h.article || ""}`.trim())}&tab=bsc`, text: clip(h.text, 700) });
  }
  if (r.exe?.status === "found") {
    for (const h of r.exe.hits.slice(0, TAKE.exe)) {
      const it = getExeItem(h.sn, undefined, h.bookTitle);
      out.push({ kind: "집행기준", label: `${h.law} 집행기준 ${h.no}${h.title ? `(${h.title})` : ""}`, href: `?exe=${encodeURIComponent(h.sn)}&book=${encodeURIComponent(h.bookTitle)}`, text: clip(it.status === "found" ? it.item.text : h.snippet, 700) });
    }
  }
  for (const h of (r.ntsCgmExpc?.hits ?? []).filter((x) => x.gist).slice(0, TAKE.ntsCgmExpc)) {
    out.push({ kind: "예규", label: h.caseNo || h.title, href: `?doc=ntsCgmExpc:${h.id}`, text: clip(`${h.title}\n${h.gist}`, 600), date: ymd(h.date) });
  }
  const cases = (kind: string, hits: CaseHit[], take: number) => {
    for (const h of hits.slice(0, take)) {
      const summary = h.src === "ntsPrec" || h.src === "ntsDcs" ? taxlawEntry(h.id)?.gist : rulingEntry(h.src as RulingSourceKind, h.id)?.summary;
      out.push({ kind, label: h.caseNo || h.title, href: `?doc=${h.src}:${h.id}`, text: clip(`${h.title}\n${summary || h.snippet}`, 600), date: ymd(h.date), ...(h.outcome && { outcome: h.outcome }) });
    }
  };
  if (r.ttSpecialDecc?.status === "found") cases("재결례", r.ttSpecialDecc.hits, TAKE.ttSpecialDecc);
  if (r.prec?.status === "found") cases("판례", r.prec.hits, TAKE.prec);
  if (r.ntsDcs?.status === "found") cases("심사례", r.ntsDcs.hits, TAKE.ntsDcs);
  return out;
}

/** 자료 하나(주소)가 가리키는 조문들을 모은다 — 같은 사건이 검색어 여럿에서 나오거나 관련법령 · 요지에 같은 조문이 두 번 적혀도 한 번 */
function addCited(cited: Map<string, Set<string>>, doc: string, refs: string[]) {
  if (!refs.length) return;
  const set = cited.get(doc) ?? new Set<string>();
  for (const r of refs) set.add(r);
  cited.set(doc, set);
}

/** 한 자료를 알아보는 열쇠. 주소만으로는 같은 조문에 달린 통칙 여러 개가 하나로 겹친다(주소가 조문 화면이다). */
const draftKey = (d: Draft) => `${d.kind}|${d.label}|${d.href}`;

/**
 * 자료 합치기: 가리키는 조문(cited, 많이 가리킨 순) → 검색어별 결과를 돌아가며 하나씩. 같은 자료는 한 번, 모두 max건까지.
 * 읽는 순서는 조문 → 통칙 · 집행기준 → 예규 → 사건.
 */
export function mergeDrafts(perQuery: Draft[][], cited: Draft[], max: number): Draft[] {
  const picked: Draft[] = [];
  const seen = new Set<string>();
  const take = (d: Draft | undefined) => {
    if (!d || picked.length >= max || seen.has(draftKey(d))) return;
    seen.add(draftKey(d));
    picked.push(d);
  };
  for (const d of cited) take(d);
  // 검색어를 돌아가며 하나씩 — 첫 검색어만 자리를 다 차지하지 않게
  for (let i = 0; picked.length < max && perQuery.some((l) => i < l.length); i++) for (const list of perQuery) take(list[i]);
  return picked.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
}

async function gather(queries: string[], today: string): Promise<Draft[]> {
  const perQuery: Draft[][] = [];
  const cited = new Map<string, Set<string>>();
  for (const q of queries) perQuery.push(await gatherOne(q, today, cited));
  // 찾은 예규 · 사건이 스스로 가리키는 조문(관련법령, 요지 속 "○○법 제N조")을 많이 가리킨 순으로 먼저 넣는다.
  // 키워드로는 조문 제목에 그 말이 없으면 못 찾기 때문이다(조문 제목과 일상어가 다른 경우).
  for (const d of perQuery.flat()) if (d.kind !== "조문") addCited(cited, d.href, articleRefs(d.text));
  const count = new Map<string, number>();
  for (const refs of cited.values()) for (const k of refs) count.set(k, (count.get(k) ?? 0) + 1);
  const citedDrafts: Draft[] = [];
  for (const [k] of [...count].sort((a, b) => b[1] - a[1]).slice(0, MAX_CITED)) {
    const [law, article] = k.split("|");
    const d = articleDraft(law, article, today);
    if (d) citedDrafts.push(d);
  }
  return mergeDrafts(perQuery, citedDrafts, MAX_SOURCES);
}

// ── (3) 요약 ──────────────────────────────────────────────────────

export const SUMMARY_SYSTEM = `당신은 세무사 사무실 직원을 돕는 세법 자료 요약 도우미입니다. 직원의 질문과, 사무실 검색 시스템이 찾아 온 자료(조문 · 기본통칙 · 집행기준 · 예규 · 재결례 · 판례)가 번호와 함께 주어집니다. 직원은 이 요약을 보고 어느 원문을 열어 볼지 정합니다.

이 요약은 세무 판단의 출발점으로 쓰이기 때문에, 틀린 조문 번호나 지어낸 내용 하나가 실제 신고 오류로 이어질 수 있습니다. 그래서 아래 자료에 적힌 내용만 씁니다. 자료에 없는 조문 번호 · 사건번호 · 금액 · 기간 · 비율은, 알고 있다고 생각되더라도 쓰지 않습니다. 시스템이 문장마다 근거 번호를 검사해서, 근거가 없는 문장은 직원에게 보이지 않습니다.

쓰는 법:
- points는 3~6개, 각각 한두 문장입니다. 질문에 자료로 바로 답할 수 있으면 첫 point가 그 답입니다.
- point마다 sources에 그 문장의 근거가 된 자료 번호를 넣습니다. 조문 번호나 사건번호를 문장에 적을 때는 자료의 이름에 적힌 표기 그대로 적습니다.
- 조문 · 통칙 · 집행기준은 규정으로, 재결례 · 판례 · 심사례는 개별 사건의 판단으로 구별해 씁니다("…라고 본 사례가 있습니다"). 사건의 결과(인용 · 기각 · 국승 · 국패)가 있으면 함께 적습니다.
- 자료끼리 결론이 다르면 한쪽으로 정리하지 말고 둘 다 적습니다.
- 질문과 관계없는 자료는 쓰지 않습니다. 세액 계산은 하지 않습니다.
- 질문이 여러 경우로 읽히면(사실관계가 적혀 있지 않으면) 한 경우로 단정하지 말고, 어떤 경우를 전제로 한 문장인지 밝혀 경우별로 씁니다.
- 자료로 답할 수 없으면 points를 비우고 caveat에 무엇이 부족한지 적습니다.
- caveat에는 자료에서 확인되지 않은 부분이나 사실관계에 따라 결론이 달라지는 점을 한두 문장으로 적습니다. 없으면 빈 문자열입니다.
- 조문은 기준일 시행본입니다. 과거 거래에 대한 질문이면 그때 시행된 조문과 부칙을 따로 확인해야 한다는 점을 caveat에 적습니다.
- "~합니다"체의 평이한 문장으로 씁니다.`;

const SUMMARY_SCHEMA = {
  type: "object",
  properties: {
    points: {
      type: "array",
      items: {
        type: "object",
        properties: { text: { type: "string" }, sources: { type: "array", items: { type: "integer" } } },
        required: ["text", "sources"],
        additionalProperties: false,
      },
    },
    caveat: { type: "string" },
  },
  required: ["points", "caveat"],
  additionalProperties: false,
};

const sourcesBlock = (sources: AiSource[]) =>
  sources.map((s) => `[${s.n}] (${s.kind}) ${s.label}${s.date ? ` · ${s.date}` : ""}${s.outcome ? ` · 결과: ${s.outcome}` : ""}\n${s.text}`).join("\n\n");

// ── 진입점 ────────────────────────────────────────────────────────

/** 같은 질문을 다시 누르면 돈을 다시 쓰지 않는다(그날 · 서버가 켜져 있는 동안) */
const memo = new Map<string, AiSearchFound>();
const MEMO_MAX = 200;

export async function aiSearch(q: string, opts: AiOptions): Promise<AiSearchResult> {
  try {
    const dir = opts.dir ?? DATA_DIR;
    const question = maskPersonal(q).replace(/\s+/g, " ").trim().slice(0, 300);
    if (!question.replaceAll("[가림]", "").trim()) return { status: "not_available", reason: "empty", message: "질문을 적어 주세요." };
    const blocked = aiGate(opts);
    if (blocked) return blocked;
    const ask = opts.ask ?? askClaude;
    const key = `${opts.today}|${question}`;
    const cached = opts.ask ? undefined : memo.get(key);
    if (cached) return { ...cached, krw: 0, monthKrw: monthKrw(dir) };
    const hold = aiAcquire(opts);
    if (!hold.ok) return hold.miss;
    try {
      // 계정 한도 · 잔액 거절은 AI 장애가 아니다 — 사유와 상태 코드를 그대로 돌려준다
      try { await opts.beforePaid?.(); } catch (e) { return quotaMiss(e); }
      return await searchOnce(question, key, ask, dir, opts);
    } finally {
      hold.release();
    }
  } catch (e) {
    return { status: "not_available", reason: "ai_failed", message: `AI 검색 중 문제가 생겼습니다(${e instanceof Error ? e.message : "알 수 없는 오류"}). 일반 검색은 그대로 됩니다.` };
  }
}

async function searchOnce(question: string, key: string, ask: Ask, dir: string, opts: AiOptions): Promise<AiSearchResult> {
  // (1)
  const rw = await paidAsk(ask, { kind: "rewrite", system: REWRITE_SYSTEM, user: question, schema: REWRITE_SCHEMA, maxTokens: 300 }, dir, opts.user);
  if (!rw.ok) return { status: "not_available", reason: "ai_failed", message: rw.message };
  const raw = (rw.json as { queries?: unknown } | null)?.queries;
  const rewritten = (Array.isArray(raw) ? raw : [])
    .filter((x): x is string => typeof x === "string")
    .map((x) => maskPersonal(x).replace(/\s+/g, " ").trim())
    .filter((x) => x && x.length <= 40);
  // 직원이 이미 짧은 검색어로 쳤으면 그것도 그대로 찾는다
  const pq = parse(question, opts.today);
  // 낱말이 4~5개면 이웃한 두 낱말씩도 찾는다 — 모델이 질문의 낱말을 다른 말로 바꿔 버려도 놓치지 않게
  const words = pq.kind === "keyword" ? pq.terms.split(" ") : [];
  const own = words.length && words.length <= 3 ? [words.join(" ")] : words.length <= 5 ? words.slice(1).map((w, i) => `${words[i]} ${w}`) : [];
  const queries = [...new Set([...rewritten.slice(0, 4), ...own])].slice(0, 7);

  // (2)
  const sources: AiSource[] = (await gather(queries, opts.today)).map((d, i) => ({ n: i + 1, ...d }));
  if (!sources.length) {
    return { status: "not_available", reason: "no_sources", message: "풀어 쓴 검색어로도 받아 둔 자료에서 찾지 못했습니다. 아래 검색어를 눌러 직접 찾아보거나 낱말을 바꿔 보세요.", queries };
  }

  // (3)
  const user = `질문: ${question}\n기준일: ${opts.today} (조문은 이 날 시행본)\n\n자료:\n${sourcesBlock(sources)}`;
  const sm = await paidAsk(ask, { kind: "search", system: SUMMARY_SYSTEM, user, schema: SUMMARY_SCHEMA, maxTokens: 1500 }, dir, opts.user);
  if (!sm.ok) return { status: "not_available", reason: "ai_failed", message: sm.message, queries };

  // (4)
  // 예규 번호는 받아 둔 목록의 부서 접두로 가린다 — 목록을 못 읽으면 모양이 분명한 번호만(예외를 내지 않는다)
  const listedPrefix = (p: string) => {
    try {
      return isNtsPrefix(p);
    } catch {
      return false;
    }
  };
  const checked = checkAnswer(sm.json as { points?: unknown; caveat?: unknown }, sources, listedPrefix);
  const year = question.match(/(?:19|20)\d{2}(?=\s*년)/)?.[0];
  const used = new Set(checked.points.flatMap((p) => p.sources));
  const found: AiSearchFound = {
    status: "found",
    question,
    queries,
    asOf: opts.today,
    ...(year && year < opts.today.slice(0, 4) && { pastYear: year }),
    points: checked.points,
    caveat: checked.caveat,
    dropped: checked.dropped,
    // 인용된 자료를 앞에
    sources: sources.map(({ text: _, ...s }) => s).sort((a, b) => Number(used.has(b.n)) - Number(used.has(a.n)) || a.n - b.n),
    model: sm.model,
    promptVersion: AI_SEARCH.promptVersion,
    syncedAt: loadCorpus().syncedAt,
    krw: toKrw(rw.usd + sm.usd),
    monthKrw: monthKrw(dir),
    budgetKrw: AI_SEARCH.budgetKrw,
  };
  if (!opts.ask) {
    if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value!);
    memo.set(key, found);
  }
  await logAnswer(dir, {
    kind: "search",
    question,
    queries,
    model: found.model,
    promptVersion: found.promptVersion,
    syncedAt: found.syncedAt,
    sources: sources.map((s) => s.label),
    points: found.points,
    caveat: found.caveat,
    dropped: found.dropped,
    krw: found.krw,
    ...(opts.user && { user: opts.user }),
  });
  return found;
}
