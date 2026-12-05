// 질문 모드: 세무사가 화면에서 논점을 물으면 답변 엔진(src/answer/answer.ts)을 작업(job)으로 돌린다.
//
// 답 하나에 5~10분 걸리므로 요청은 곧바로 작업 번호만 돌려주고, 화면이 몇 초마다 상태를 묻는다.
//  - 보내기 전에 개인 번호를 가리고(mask.ts) 가린 글만 저장 · 전송한다.
//  - AI 검색과 같은 월 한도로 막는다. 돌고 있는 질문의 예상 비용은 AI 검색 · 사건 요약과 같은 예약 장부(aiAcquire)에 잡는다 —
//    서로의 예약을 보고, 왕복 비용을 적을 때마다 그만큼 예약을 줄이고, 끝나면 돌려준다(lessons 19).
//  - 비용은 왕복이 끝날 때마다 바로 적는다. 도중에 끊긴 시도는 받은 데까지 어림해 적는다(estimated).
//    서버가 왕복 도중에 꺼지면 그 왕복의 비용은 적히지 않는다(알 길이 없다).
//  - 한 사람이 동시에 하나만. 서버가 다시 켜지면 돌던 작업은 "중단됨"으로 읽힌다(이 서버가 시작한 작업은 메모리에 있다).
//  - 답마다 모델 · 프롬프트 버전 · 자료 동기화 날짜 · 도구 기록을 저장한다(CLAUDE.md 7).
//  - 답이 끝나면 조문 인용 · 사건번호를 원문 목록과 대조하고, 선례마다 모델이 원문을 열었는지 붙인다(CLAUDE.md 3, lessons 16).
//    열지 않은 선례 중 받아 둔 원문이 있던 것, 답이 '원문 미확인'이라 적은 것도 붙인다(CLAUDE.md 9 — 확인할 수 없음은 줄일 결함).
//  - 어떤 경우에도 예외를 밖으로 던지지 않는다 — 작업 안의 오류는 failed + 메시지.
//
// 저장: DATA_DIR/answers/<사용자>/<id>.json
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { recordUsage } from "../ai/budget.ts";
import { billingContext } from '../billing/meter.ts';
import { maskPersonal } from "../ai/mask.ts";
import { aiAcquire, toKrw, type AiHold } from "../ai/search.ts";
import type { AnswerOptions, AnswerPartial, AnswerResult } from "../answer/answer.ts";
import { MODELS, PROMPT_VERSION } from "../answer/config.ts";
import type { ToolCallRecord } from "../answer/tools.ts";
import { LAW_ALIASES } from "../corpus/aliases.ts";
import { writeFileAtomic } from "../corpus/atomicWrite.ts";
import { extractCaseNumbers, normalizeCourtNo, normalizeTribunalNo, type CaseCheck } from "../eval/caseNumbers.ts";
import type { CitationCheck } from "../eval/citations.ts";
import type { Doc } from "../search/documents.ts";
import { extractNtsNos, ntsNoKey, ntsNoKeys, ntsNoPrefix, STRONG_PREFIX } from "../search/ntsNo.ts";
import type { VersionLabelCheck } from "../eval/versionLabels.ts";
import type { PostVerifyResult } from "../answer/postcheck.ts";
import type { EventDraft } from "./events.ts";

export type AnswerFn = (question: string, opts: AnswerOptions) => Promise<AnswerResult>;

export interface AskDeps {
  beforePaid?: (user: string) => Promise<void>;
  /** 자료 폴더(DATA_DIR). 답 · 비용 기록을 여기에 둔다. */
  dir: string;
  /** 답변 엔진. 테스트는 가짜를 끼운다. 기본은 src/answer/answer.ts */
  answer?: AnswerFn;
  hasKey?: boolean;
  budgetUsd?: number;
  /** 코퍼스 동기화 날짜. 기본 loadCorpus().syncedAt */
  syncedAt?: () => string;
  /** 오늘(한국 시간 YYYY-MM-DD) — 기준일 없는 질문의 인용 대조 기준 */
  today?: () => string;
  checkCitations?: (text: string, asOf: string) => Promise<CitationCheck[]>;
  checkCaseNumbers?: (text: string) => CaseCheck[];
  /** "(YYYY.M.D. 시행본)" 표기 대조. 기본 src/eval/versionLabels.ts */
  checkVersionLabels?: (text: string) => VersionLabelCheck[];
  /** 선례 사후 확인(테스트는 가짜 — 비용 0). 없으면 열쇠가 있을 때 src/answer/postcheck.ts가 작은 모델로 한다 */
  postVerify?: (text: string, targets: { cited: string; ref: string }[]) => Promise<PostVerifyResult>;
  /** 예규 번호가 받아 둔 목록에 있는지 */
  rulingListed?: (no: string) => boolean;
  /** 받아 둔 예규 목록에 있는 부서 접두인지(PrecedentDeps) */
  ntsPrefix?: (prefix: string) => boolean;
  /** 번호의 문서 중 판단 이유까지 받아 둔 것(PrecedentDeps) */
  docAvailable?: PrecedentDeps["docAvailable"];
  /** 질문이 끝났을 때 이용 기록 한 줄(src/web/events.ts) — 질문 · 답 본문은 넣지 않는다. 없으면 기록하지 않는다 */
  recordEvent?: (user: string, ev: Omit<EventDraft, "actor" | "role" | "session">, text?: string) => Promise<string>;
  /** 결과 저장(테스트가 실패를 흉내 낸다). 기본은 writeFileAtomic */
  writeFile?: (file: string, data: string) => Promise<void>;
}

export interface Miss {
  status: "not_available";
  reason: "invalid_input" | "no_key" | "over_budget" | "busy" | "not_found" | "error";
  message: string;
}

export interface StartResult {
  status: "started" | "not_available";
  id?: string;
  reason?: Miss["reason"];
  message?: string;
}

export interface PrecedentCheck {
  cited: string;
  key: string;
  kind: "재결례" | "판례" | "예규";
  /** found: 목록에 있음 · not_found: 목록에 없음 · not_listed: 판례 목록에 없음(세법 밖일 수 있어 단정 안 함) · unchecked: 대조 못 함 */
  status: "found" | "not_found" | "not_listed" | "unchecked";
  date?: string;
  title?: string;
  /** 모델이 get_document로 원문(본문)을 열어 봤는가 */
  opened: boolean;
  /** get_document로 찾았지만 본문이 없어 제목 · 요지만 봤다 */
  gistOnly?: true;
  /** 열지 않았는데 답이 '원문 미확인 · 요지만 확인'처럼 확인하지 못했다고 적었다(그 문장 · 표 칸, 또는 그런 제목 아래 목록) */
  saidUnverified?: true;
  /** 열지 않았지만 받아 둔 원문(판단 이유)이 있어 열 수 있었다 — 그 문서 "src:id"(화면이 ?doc=로 잇는다). 밖에서 받아야 하는 것은 넣지 않는다. */
  couldOpen?: string;
}

export interface AskCheck {
  /** 조문 대조 기준일 */
  asOf: string;
  /** 기준일을 주지 않아 다른 날짜로 대조했다(화면이 밝힌다) */
  asOfAssumed: boolean;
  /** 대조 기준일을 어디서 정했나: 입력한 기준일 · 답이 조문을 조회한 기준일(가장 많이 쓴 것) · 오늘 */
  asOfFrom: "input" | "tools" | "today";
  /** 대조에 실패하면 null(errors에 이유). asOf: 이 인용만 다른 기준일로 대조했으면 그 날짜 */
  citations: (CitationCheck & { asOf?: string })[] | null;
  precedents: PrecedentCheck[] | null;
  /** 시행본 표기 대조(그날 시행된 시행본이 있는가). 대조에 실패하면 null. 이 기능 전의 기록에는 없다 */
  versionLabels?: VersionLabelCheck[] | null;
  /** '확인하지 못함'이라 적었는데 그 종류의 도구(훈령 → search_admrul, 조문 → get_article)를 한 번도 부르지 않은 것(2026-10-06). 0이어야 한다 */
  toolGaps?: string[];
  /** 열지 않은 선례를 코드가 열어 작은 모델이 답의 문장과 대조한 결과(src/answer/postcheck.ts). null = 못 함, 없음 = 대상 없음 · 열쇠 없음 */
  postVerify?: PostVerifyResult | null;
  errors: string[];
}

export interface AskRecord {
  status: "running" | "done" | "failed";
  id: string;
  user: string;
  /** 가린 질문(기준일 줄을 붙이기 전) */
  question: string;
  asOf?: string;
  deep: boolean;
  model: string;
  servedBy: string[];
  fallbackRan?: boolean;
  promptVersion: string;
  syncedAt: string;
  effort: string;
  maxTurns: number;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  text?: string;
  stopReason?: string | null;
  turns?: number;
  usage?: AnswerResult["usage"];
  costUsd?: number;
  costKrw?: number;
  toolCalls?: Pick<ToolCallRecord, "name" | "input" | "status" | "reason" | "opened" | "openedGist">[];
  check?: AskCheck;
  error?: string;
  /** 결과를 파일에 쓰지 못했다(서버를 다시 켜면 사라진다) */
  unsaved?: string;
}

export interface AskSummary {
  id: string;
  title: string;
  startedAt: string;
  status: AskRecord["status"];
  deep: boolean;
  costKrw?: number;
}

export interface AskJobs {
  start(user: string, body: unknown): Promise<StartResult>;
  get(user: string, id: string): Promise<AskRecord | Miss>;
  list(user: string): Promise<AskSummary[]>;
  /** 작업이 끝날 때까지 기다린다(테스트용). 없는 작업이면 바로 돌아온다. */
  wait(id: string): Promise<void>;
}

const EFFORT = "high";
const MAX_TURNS = 45;
const MAX_QUESTION = 12_000;
const TITLE_LEN = 80;
const RESTARTED = "서버가 다시 켜져 중단됨 — 다시 물어 주세요.";
/** 돌고 있는 질문 하나의 예상 비용(달러). 평가 15번 실측: Opus 5 $2.2 · Fable 5.1 $3.3 — 여유를 둔다. 한도 예약(aiAcquire)에만 쓴다. */
const ESTIMATE_USD = { default: 3, deep: 5 } as const;

const SAFE_NAME = /^[\p{L}\p{N}_-]{1,64}$/u;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/**
 * 사용자 이름 → 폴더 이름. 글자 · 숫자 · _ · - 만으로 된 이름(한글 포함)은 그대로 쓰고,
 * 그 밖의 글자가 섞인 이름은 바꾼 모양 뒤에 원래 이름의 해시를 붙인다 — "김 세무"와 "김_세무"가 같은 폴더가 되지 않게.
 * "~"는 그대로 쓰는 이름에 나올 수 없어 두 갈래가 겹치지 않는다.
 */
export function safeUser(name: string): string {
  if (SAFE_NAME.test(name) && !WINDOWS_RESERVED.test(name)) return name;
  const base = name.replace(/[^\p{L}\p{N}_-]/gu, "_").slice(0, 48) || "_";
  return `${base}~${createHash("sha256").update(name).digest("hex").slice(0, 12)}`;
}

/** run-eval.ts의 prompt()와 같은 모양: 질문 뒤에 기준일 줄 */
export const withAsOf = (question: string, asOf?: string) => (asOf ? `${question}\n\n기준일: ${asOf}` : question);

const ID = /^[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$/;

function newId(now: Date): string {
  const k = new Date(now.getTime() + 9 * 3600_000).toISOString(); // 한국 시간
  return `${k.slice(0, 10).replaceAll("-", "")}-${k.slice(11, 19).replaceAll(":", "")}-${randomBytes(3).toString("hex")}`;
}

function validDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const kstToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());

/** 기준일을 주지 않은 질문: 답이 get_article에 가장 많이 넘긴 기준일(같으면 먼저 나온 것) */
export function toolsAsOf(toolCalls: ToolCallRecord[]): string | undefined {
  const count = new Map<string, number>();
  for (const c of toolCalls) {
    const d = c.name === "get_article" && c.status === "found" ? String(c.input?.as_of ?? "") : "";
    if (validDate(d)) count.set(d, (count.get(d) ?? 0) + 1);
  }
  let best: string | undefined;
  for (const [d, n] of count) if (!best || n > count.get(best)!) best = d;
  return best;
}

/** "소법" · "「소득세법」" · "소득세법 시행령" → 띄어쓰기 없는 정식 이름 */
const lawKey = (law: string) => {
  const s = law.replace(/[「」\s]/g, "");
  return (LAW_ALIASES[s] ?? s).replace(/\s+/g, "");
};
/** "제97조의2제1항제3호" → "제97조의2" */
const articleBase = (a: string) => a.replace(/\s+/g, "").match(/^제\d+조(?:의\d+)?/)?.[0] ?? a.replace(/\s+/g, "");

/** 조문마다 답이 get_article로 조회한 기준일(같은 조문을 여러 날짜로 봤으면 가장 많이 쓴 것) */
export function articleAsOf(toolCalls: ToolCallRecord[]): Map<string, string> {
  const per = new Map<string, Map<string, number>>();
  for (const c of toolCalls) {
    const d = c.name === "get_article" && c.status === "found" ? String(c.input?.as_of ?? "") : "";
    if (!validDate(d)) continue;
    const k = `${lawKey(String(c.input?.law ?? ""))}|${articleBase(String(c.input?.article ?? ""))}`;
    const m = per.get(k) ?? new Map<string, number>();
    m.set(d, (m.get(d) ?? 0) + 1);
    per.set(k, m);
  }
  const out = new Map<string, string>();
  for (const [k, m] of per) out.set(k, [...m].sort((a, b) => b[1] - a[1])[0][0]);
  return out;
}

// ── 선례 번호: 목록 대조 + 원문을 열었는가 ─────────────────────────

// 예규 번호 찾기 · 열쇠는 검색 모드 · AI 요약 검증과 같은 공용 규칙(src/search/ntsNo.ts — lessons 15 · 21 · 25)을 쓴다.

// 국세법령정보시스템 표기의 판례 · 재결례 번호("대법원-2026-두-30895", "조심-2024-서-5496")는 예규 번호와 모양이 같다 — 사건번호로 돌린다
const DASHED_CASE = /(?<![가-힣A-Za-z0-9-])(대법원|[가-힣]{1,8}(?:법원|고법|지법|행법)|조심|국심)-(\d{4})-([가-힣]{1,3})-(\d{2,6})(?!\d)/g;

/** 줄표로 이은 사건번호를 checkCaseNumbers가 읽는 모양("대법원 2026두30895")으로 */
export const undashCases = (text: string) => text.replace(DASHED_CASE, "$1 $2$3$4");

/** 새 번호 "서면-2022-부동산-1930" · "사전-2026-법규부가-0965" — 모양만으로 예규 번호다 */
const NEW_NO = /^[가-힣]{1,6}-\d{4}-[가-힣A-Za-z0-9]{1,12}-\d{1,6}$/;
/**
 * 받아 둔 목록의 부서 접두를 모를 때(목록을 못 읽음) 옛 번호 후보로 볼 부서 모양: …팀 · …과 · 다섯 자리 분류("소득46011").
 * 모양만으로 분명하지 않은 것(STRONG_PREFIX가 아닌 "관리과-12")은 목록에 있거나 연 것만 센다.
 */
const OLD_SHAPE = /^(?:[가-힣]{1,10}\d?팀|[가-힣]{1,10}과|[가-힣]{1,6}\d{5})$/;
const shapePrefix = (p: string) => OLD_SHAPE.test(p);

/**
 * 번호 앞의 마크다운 글머리표("- 서면-…") · 띄어 쓴 줄표 구분("같은 취지 - 서면-…")을 가운뎃점으로 바꾼다.
 * 공용 추출기(extractNtsNos)는 번호 속 띄어 쓴 줄표("법규과 - 3304")를 붙여 읽느라 줄표 앞뒤 공백을 지운다 — 그러면 글머리표가
 * 번호 앞에 붙어("-서면-…") 번호로 못 읽는다. 뒤가 한글이고 앞이 숫자가 아닌 줄표만 구분으로 본다("2022 - 부동산"은 번호 속).
 */
const unbullet = (text: string) => text.replace(/^(\s*)[-*+](?=\s)/gm, "$1·").replace(/(?<=[^\d\s])\s+-\s+(?=[가-힣])/g, " · ");

/**
 * 글 속 예규 번호(적힌 모양 그대로, 줄표 · 띄어쓰기만 붙여서). 0 채움만 다른 같은 번호는 한 번만(앞에 나온 표기).
 * isPrefix: 받아 둔 목록의 부서 접두인지 — 주면 접두는 맞고 끝 번호만 지어낸 번호도 후보가 된다(ntsNo.ts extractNtsNos).
 */
export function extractRulingNos(text: string, isPrefix: (prefix: string) => boolean = shapePrefix): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const no of extractNtsNos(unbullet(text), isPrefix)) {
    const k = ntsNoKey(no);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(no);
  }
  return out;
}

/** 모양이나 목록 접두로 예규 번호라 할 만한가(아니면 목록에 있거나 연 것만 센다) */
function firmRulingNo(no: string, listPrefix?: (prefix: string) => boolean): boolean {
  if (NEW_NO.test(no)) return true;
  const p = ntsNoPrefix(ntsNoKey(no));
  return !!p && (STRONG_PREFIX.test(p) || !!listPrefix?.(p));
}

/**
 * 연 문서 번호 하나에서 대조 열쇠들: 예규는 목록 표기의 모든 열쇠(ntsNoKeys — 대괄호 속 옛 번호 · 날짜 꼬리 · 0 채움 · 부처 이름),
 * 재결례 · 판례는 정규화한 모양.
 */
function keysOf(s: string): string[] {
  const out = new Set<string>(ntsNoKeys(s));
  for (const part of s.split(/[[\]()（）,，]/)) {
    const p = part.trim();
    if (!p) continue;
    out.add(ntsNoKey(p));
    const t = normalizeTribunalNo(p);
    if (t) out.add(t);
    const c = normalizeCourtNo(p);
    if (c) out.add(c);
  }
  return [...out];
}

/**
 * get_document로 찾은(found) 문서의 번호 열쇠: 본문까지 연 것(full)과 제목 · 요지만 받은 것(gist).
 * 도구 기록에 연 문서 번호(opened · openedGist)가 있으면 그것만 믿는다 — 넘긴 ref는 검색 결과의 "src:id"일 수도 있고,
 * 번호를 넘겼어도 본문이 없었을 수 있다. 번호 기록이 없는 옛 기록만 넘긴 ref로 맞춘다.
 */
function openedKeys(toolCalls: ToolCallRecord[]): { full: Set<string>; gist: Set<string> } {
  const full = new Set<string>();
  const gist = new Set<string>();
  for (const c of toolCalls) {
    if (c.name !== "get_document" || c.status !== "found") continue;
    const known = c.opened !== undefined || c.openedGist !== undefined;
    for (const s of known ? (c.opened ?? []) : [String(c.input?.ref ?? "")]) for (const k of keysOf(s)) full.add(k);
    for (const s of c.openedGist ?? []) for (const k of keysOf(s)) gist.add(k);
  }
  return { full, gist };
}

export interface PrecedentDeps {
  checkCaseNumbers: (text: string) => CaseCheck[];
  rulingListed: (no: string) => boolean;
  /** 받아 둔 예규 목록에 있는 부서 접두인지. 없으면(목록을 못 읽음) 옛 번호 모양(…팀 · …과 · 다섯 자리)으로만 고른다. */
  ntsPrefix?: (prefix: string) => boolean;
  /** 번호의 문서 중 판단 이유까지 받아 둔 것의 "src:id"(없으면 undefined). 받아 둔 자료만 본다 — 밖에서 받지 않는다. */
  docAvailable?: (kind: PrecedentCheck["kind"], no: string) => string | undefined;
}

export function precedentChecks(text: string, toolCalls: ToolCallRecord[], deps: PrecedentDeps): PrecedentCheck[] {
  const { full, gist } = openedKeys(toolCalls);
  const mark = (key: string) => ({ opened: full.has(key), ...(!full.has(key) && gist.has(key) && { gistOnly: true as const }) });
  const isPrefix = deps.ntsPrefix ?? shapePrefix;
  const out: PrecedentCheck[] = deps.checkCaseNumbers(undashCases(text)).map((c) => ({ ...c, ...mark(c.key) }));
  for (const no of extractRulingNos(text, isPrefix)) {
    let listed: boolean | undefined;
    try {
      listed = deps.rulingListed(no);
    } catch {
      listed = undefined;
    }
    const m = mark(ntsNoKey(no));
    // 모양 · 목록 접두로 분명하지 않은 옛 번호("관리과-12")는 목록에 있거나 연 것만 — 목록에 없다고 나오면 예규 번호가 아닐 가능성이 크다(목록을 못 읽었으면 '대조 못 함'으로 남긴다)
    if (!firmRulingNo(no, deps.ntsPrefix) && listed === false && !m.opened && !m.gistOnly) continue;
    out.push({ cited: no, key: no, kind: "예규", status: listed === undefined ? "unchecked" : listed ? "found" : "not_found", ...m });
  }
  const said = unverifiedKeys(text, isPrefix);
  return out.map((p) => {
    if (p.opened) return p;
    const saidUnverified = said.has(p.kind === "예규" ? ntsNoKey(p.key) : p.key);
    // 그때 본문이 없어 요지만 받은 것(gistOnly)은 열 수 있었던 것이 아니다. 목록에 없는 번호는 찾지 않는다.
    let couldOpen: string | undefined;
    if (!p.gistOnly && p.status === "found" && deps.docAvailable) {
      try {
        couldOpen = deps.docAvailable(p.kind, p.key) || undefined;
      } catch {
        couldOpen = undefined;
      }
    }
    return { ...p, ...(saidUnverified && { saidUnverified: true as const }), ...(couldOpen && { couldOpen }) };
  });
}

// ── '원문 미확인'이라 적은 자리 ─────────────────────────────────────

/** 확인하지 못했다고 밝히는 말: 원문 미확인 · 요지만 확인 · 확인하지 못함 · 확인되지 않음 · 원문을 열지(보지) 못함 */
const UNVERIFIED = /미확인|요지만|확인하지\s*못|확인되지\s*않|원문을?\s*(?:열|보)지\s*(?:못|않)/;
const LIST_LINE = /^\s*(?:[-*+]|\d{1,3}[.)])\s+/;
/** 목록 · 표의 제목 구실을 하는 줄: 줄 전체가 굵은 글씨이거나 쌍점으로 끝난다 */
const LABEL_LINE = /^\s*(?:\*\*[^*\n]+\*\*\s*[:：]?|[^|\n]{1,80}[:：])\s*$/;
/** 문장 끝(…다. …요. …음. …함. …됨. …임.)과 쌍반점. 날짜 · 번호 속 점("2021.5.11.")에서는 끊지 않는다. */
const SENTENCE_END = /(?<=[다요음함됨임])\.\s+|;\s*/;

/**
 * 답에서 '확인하지 못함'이 걸리는 글 토막들: 그 말이 든 문장 · 표 칸, 그 말이 든 # 제목 아래(다음 # 제목까지),
 * 그 말이 든 굵은 글씨 · 쌍점 제목 바로 아래의 목록 · 표("**요지만 확인(원문 미확인)**" 다음 "- 조심 …").
 */
export function unverifiedSegments(text: string): string[] {
  const out: string[] = [];
  let section = false;
  /** 제목 줄의 들여쓰기 — 이보다 깊은 목록 줄이 그 아래다(맨 바깥 제목은 -1: 모든 목록 · 표) */
  let label: number | undefined;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    if (/^\s*#{1,6}\s/.test(line)) {
      section = UNVERIFIED.test(line);
      label = undefined;
      if (section) out.push(line);
      continue;
    }
    const indent = line.length - line.trimStart().length;
    const isList = LIST_LINE.test(line);
    const isRow = line.trimStart().startsWith("|");
    if (section || (label !== undefined && ((isList && indent > label) || (isRow && label < 0)))) {
      out.push(line);
      continue;
    }
    label = undefined;
    if (LABEL_LINE.test(isList ? line.replace(LIST_LINE, "") : line)) {
      if (UNVERIFIED.test(line)) {
        out.push(line);
        label = isList ? indent : -1;
      }
      continue;
    }
    for (const cell of line.split("|")) for (const s of cell.split(SENTENCE_END)) if (UNVERIFIED.test(s)) out.push(s);
  }
  return out;
}

/** '확인하지 못함' 토막 속 번호들의 열쇠(사건번호는 정규화한 번호, 예규는 ntsNoKey) */
function unverifiedKeys(text: string, isPrefix: (prefix: string) => boolean): Set<string> {
  const keys = new Set<string>();
  for (const seg of unverifiedSegments(text)) {
    for (const c of extractCaseNumbers(undashCases(seg))) keys.add(c.key);
    for (const no of extractRulingNos(seg, isPrefix)) keys.add(ntsNoKey(no));
  }
  return keys;
}

/**
 * 지표(CLAUDE.md 9): 열지 않았지만 받아 둔 원문이 있던 선례 수 · 답이 확인하지 못했다고 적은 선례 수 · 그중 받아 둔 원문이 있던 수.
 * 마지막 것은 0이어야 한다 — 모델이 get_document 한 번이면 볼 수 있던 것을 '원문 미확인'으로 남겼다.
 */
export function unverifiedStats(precedents: PrecedentCheck[] | null | undefined): { couldOpen: number; saidUnverified: number; saidButCouldOpen: number } {
  const p = precedents ?? [];
  return {
    couldOpen: p.filter((x) => x.couldOpen).length,
    saidUnverified: p.filter((x) => x.saidUnverified).length,
    saidButCouldOpen: p.filter((x) => x.saidUnverified && x.couldOpen).length,
  };
}

// ── '확인하지 못함'이라 적었는데 도구를 안 부른 것 ────────────────────────

/** 훈령 · 고시 · 사무처리규정 · 지침을 가리키는 말 */
const RULE_WORDS = /훈령|고시|처리규정|사무처리|지침|행정규칙|예규집/;
const ADMRUL_TOOLS = new Set(["search_admrul", "get_admrul"]);
const ARTICLE_TOOLS = new Set(["get_article", "get_history", "get_addenda", "get_interpretations"]);

/**
 * '확인하지 못함' 토막이 훈령 · 고시를 말하는데 search_admrul · get_admrul을 한 번도 안 불렀거나, 받아 둔 법령 이름을 말하는데 그 법령으로
 * get_article(연혁 · 부칙 · 통칙 포함)을 한 번도 안 불렀으면 그 토막을 돌려준다(평가 15번 재실행: 훈령 도구를 안 부르고 "훈령 원문 미확인", 지방세법을 안 열고 "미확인").
 * lawNames: 받아 둔 법령의 이름들(붙여 쓴 것 · 약칭 포함). 조문 도구 호출의 law가 그 이름으로 시작하면(시행령 · 시행규칙도) 부른 것으로 본다.
 */
export function unverifiedToolGaps(text: string, toolCalls: ToolCallRecord[], lawNames: Iterable<string>): string[] {
  const names = [...new Set([...lawNames].map((n) => compactText(n)).filter((n) => n.length >= 3))].sort((a, b) => b.length - a.length);
  const calledAdmrul = toolCalls.some((c) => ADMRUL_TOOLS.has(c.name));
  const calledLaws = toolCalls.filter((c) => ARTICLE_TOOLS.has(c.name)).map((c) => compactText(String(c.input?.law ?? "")));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const seg of unverifiedSegments(text)) {
    const s = seg.trim();
    const c = compactText(s);
    if (!calledAdmrul && RULE_WORDS.test(s)) {
      const key = `admrul|${c}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(`훈령 · 고시를 확인하지 못했다고 적었지만 search_admrul · get_admrul을 부르지 않았습니다: "${s.slice(0, 80)}"`);
      }
    }
    let covered = "";
    for (const name of names) {
      if (!c.includes(name) || covered.includes(name)) continue;
      covered += `|${name}`;
      if (calledLaws.some((l) => l.startsWith(name) || name.startsWith(l) && l.length >= 3)) continue;
      const key = `law|${name}|${c}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(`${name}을(를) 확인하지 못했다고 적었지만 그 법령으로 get_article을 부르지 않았습니다(받아 둔 법령입니다): "${s.slice(0, 80)}"`);
    }
  }
  return out;
}

const compactText = (s: string) => s.replace(/\s+/g, "");

// ── 작업 ─────────────────────────────────────────────────────────

export function createAskJobs(deps: AskDeps): AskJobs {
  const running = new Map<string, Promise<void>>(); // id → 작업
  const active = new Map<string, string>(); // 사용자 → 돌고 있는(또는 시작 중인) id
  // 이 서버가 시작한 작업의 최신 기록. 파일보다 먼저 본다 — 끝나는 순간 파일을 읽다가 "중단됨"으로 오인하지 않고,
  // 결과를 파일에 쓰지 못했어도 서버가 켜져 있는 동안은 보여 준다.
  const live = new Map<string, AskRecord>();
  // 목록용 요약 캐시(사용자/id → 파일 크기 · mtime · 요약). 끝난 답 파일은 바뀌지 않으므로 새 파일 · 바뀐 파일만 다시 푼다 —
  // 답 하나 30~100KB × 수백 건을 목록 요청마다 통째로 JSON.parse하던 비용(점검 2026-10-17 확정 11)을 없앤다.
  const summaries = new Map<string, { size: number; mtimeMs: number; summary: AskSummary }>();
  const write = deps.writeFile ?? writeFileAtomic;
  const summarize = (rec: AskRecord): AskSummary => {
    const q = rec.question.replace(/\s+/g, " ").trim();
    return {
      id: rec.id,
      title: q.length > TITLE_LEN ? `${q.slice(0, TITLE_LEN)}…` : q,
      startedAt: rec.startedAt,
      status: rec.status,
      deep: rec.deep,
      ...(rec.costKrw !== undefined && { costKrw: rec.costKrw }),
    };
  };

  const userDir = (user: string) => path.join(deps.dir, "answers", safeUser(user));
  const fileOf = (user: string, id: string) => path.join(userDir(user), `${id}.json`);

  async function save(rec: AskRecord): Promise<void> {
    await mkdir(userDir(rec.user), { recursive: true });
    await write(fileOf(rec.user, rec.id), JSON.stringify(rec, null, 2));
  }

  /** 이 서버가 시작하지 않은 running은 서버가 다시 켜지기 전의 작업이다 */
  const settle = (rec: AskRecord): AskRecord => (rec.status === "running" && !live.has(rec.id) ? { ...rec, status: "failed", error: RESTARTED } : rec);

  async function load(user: string, id: string): Promise<AskRecord | undefined> {
    if (!ID.test(id)) return undefined;
    const mem = live.get(id);
    if (mem) return mem.user === user ? mem : undefined;
    try {
      const rec = settle(JSON.parse(await readFile(fileOf(user, id), "utf8")) as AskRecord);
      // 폴더 이름이 겹치는 일이 없도록 했지만, 기록의 주인도 한 번 더 본다
      return rec.user === user ? rec : undefined;
    } catch {
      return undefined;
    }
  }

  async function verify(text: string, toolCalls: ToolCallRecord[], asOf: string | undefined, user?: string): Promise<AskCheck> {
    const fromTools = asOf ? undefined : toolsAsOf(toolCalls);
    const at = asOf ?? fromTools ?? (deps.today ?? kstToday)();
    const asOfFrom: AskCheck["asOfFrom"] = asOf ? "input" : fromTools ? "tools" : "today";
    const check: AskCheck = { asOf: at, asOfAssumed: asOfFrom !== "input", asOfFrom, citations: null, precedents: null, errors: [] };
    try {
      const run = deps.checkCitations ?? (await import("../eval/citations.ts")).checkCitations;
      const base = await run(text, at);
      if (asOf) check.citations = base;
      else {
        // 기준일을 주지 않았으면 인용마다 답이 그 조문을 조회한 기준일로 대조한다(취득일 · 양도일처럼 시점이 둘 이상인 답)
        const dates = articleAsOf(toolCalls);
        const byDate = new Map<string, CitationCheck[]>([[at, base]]);
        for (const d of new Set(dates.values())) if (!byDate.has(d)) byDate.set(d, await run(text, d));
        check.citations = base.map((c, i) => {
          const d = dates.get(`${lawKey(c.law)}|${articleBase(c.article)}`);
          const alt = d && d !== at ? byDate.get(d)?.[i] : undefined;
          return alt && alt.cited === c.cited ? { ...alt, asOf: d } : c;
        });
      }
    } catch (e) {
      check.errors.push(`조문 인용 대조 실패: ${(e as Error)?.message ?? e}`);
    }
    try {
      // 넘겨받지 않은 것만 자료에서(테스트는 가짜를 끼운다). 부서 접두는 목록 대조(rulingListed)를 넘겨받았으면 같이 넘겨받은 것만 쓴다.
      const need = !deps.checkCaseNumbers || !deps.rulingListed || !deps.docAvailable;
      const real = need ? await loadPrecedentDeps() : undefined;
      check.precedents = precedentChecks(text, toolCalls, {
        checkCaseNumbers: deps.checkCaseNumbers ?? real!.checkCaseNumbers,
        rulingListed: deps.rulingListed ?? real!.rulingListed,
        ntsPrefix: deps.ntsPrefix ?? (deps.rulingListed ? undefined : real!.ntsPrefix),
        docAvailable: deps.docAvailable ?? real!.docAvailable,
      });
    } catch (e) {
      check.errors.push(`사건 · 예규 번호 대조 실패: ${(e as Error)?.message ?? e}`);
    }
    try {
      const labels = deps.checkVersionLabels ?? (await import("../eval/versionLabels.ts")).checkVersionLabels;
      check.versionLabels = labels(text);
    } catch (e) {
      check.versionLabels = null;
      check.errors.push(`시행본 표기 대조 실패: ${(e as Error)?.message ?? e}`);
    }
    try {
      // 받아 둔 법령 이름(자료가 없으면 빈 목록 — 훈령 검사만 한다)
      let names: string[] = [];
      try {
        names = [...(await import("../corpus/corpus.ts")).loadCorpus().byName.keys()];
      } catch {
        names = [];
      }
      check.toolGaps = unverifiedToolGaps(text, toolCalls, names);
    } catch (e) {
      check.errors.push(`도구 미호출 대조 실패: ${(e as Error)?.message ?? e}`);
    }
    // 열지 않았지만 받아 둔 원문이 있는 선례는 코드가 열어 작은 모델이 답의 문장과 대조한다(수십 원 — 월 한도에 적는다).
    // 서버가 deps.postVerify를 넘길 때만(열쇠가 있을 때, server.ts) — 테스트는 넘기지 않으므로 밖으로 나가지 않는다.
    try {
      const targets = (check.precedents ?? []).filter((p) => !p.opened && p.couldOpen).map((p) => ({ cited: p.cited, ref: p.couldOpen! }));
      if (targets.length && deps.postVerify) {
        check.postVerify = await deps.postVerify(text, targets);
        const u = check.postVerify.usage;
        if (u) await recordUsage(deps.dir, { at: new Date().toISOString(), kind: "postcheck", model: u.model, input: u.input, output: u.output, usd: Number(u.usd.toFixed(6)), ...(user && { user }) });
      }
    } catch (e) {
      check.postVerify = null;
      check.errors.push(`선례 사후 확인 실패: ${(e as Error)?.message ?? e}`);
    }
    return check;
  }

  async function bill(rec: AskRecord, usd: number, input: number, output: number, model: string, estimated?: boolean): Promise<boolean> {
    if (!(usd > 1e-9)) return true;
    try {
      await recordUsage(deps.dir, { at: new Date().toISOString(), kind: "answer", model, input, output, usd: Number(usd.toFixed(6)), user: rec.user, ...(estimated && { estimated }) });
      return true;
    } catch (e) {
      console.error(`[질문 모드] 비용 기록 실패: ${(e as Error)?.message ?? e}`);
      return false;
    }
  }

  async function run(rec: AskRecord, answer: AnswerFn, hold: Pick<AiHold, "spent">): Promise<void> {
    const t0 = Date.now();
    const p = { recorded: 0 };
    // 적은 몫은 비용 기록에 있으니 예약에서 뺀다(한도 계산에 두 번 세지 않게)
    const recorded = (usd: number) => {
      p.recorded += usd;
      hold.spent(usd);
    };
    // 왕복마다 바로 적는다. 엔진이 알려 주지 않은 몫(가짜 엔진 · 알림 실패)은 끝에 합계와 맞춰 적는다.
    const onTurn: AnswerOptions["onTurn"] = async (t) => {
      if (await bill(rec, t.usd, t.input, t.output, t.model, t.estimated)) recorded(t.usd);
    };
    const settleBill = async (total: number, usage: AnswerResult["usage"] | undefined, model: string) => {
      const rest = total - p.recorded;
      if (rest > 1e-6 && (await bill(rec, rest, usage?.input ?? 0, usage?.output ?? 0, model))) recorded(rest);
    };
    let done: AskRecord;
    try {
      const r = await answer(withAsOf(rec.question, rec.asOf), { model: rec.model as AnswerOptions["model"], grounded: true, effort: EFFORT, maxTurns: MAX_TURNS, onTurn });
      await settleBill(r.costUsd, r.usage, r.servedBy.at(-1) ?? rec.model);
      done = {
        ...rec,
        status: "done",
        text: r.text,
        servedBy: r.servedBy,
        fallbackRan: r.fallbackRan,
        promptVersion: r.promptVersion,
        stopReason: r.stopReason,
        turns: r.turns,
        usage: r.usage,
        costUsd: r.costUsd,
        costKrw: toKrw(r.costUsd),
        toolCalls: r.toolCalls.map(slimCall),
        check: await verify(r.text, r.toolCalls, rec.asOf, rec.user),
      };
    } catch (e) {
      const partial = (e as { partial?: AnswerPartial } | undefined)?.partial;
      if (partial) await settleBill(partial.costUsd, partial.usage, partial.servedBy.at(-1) ?? rec.model);
      const cost = partial?.costUsd ?? p.recorded;
      done = {
        ...rec,
        status: "failed",
        error: `답변을 만들지 못했습니다: ${(e as Error)?.message ?? String(e)}`,
        ...(cost > 0 && { costUsd: cost, costKrw: toKrw(cost) }),
        ...(partial && { servedBy: partial.servedBy, usage: partial.usage, turns: partial.turns, toolCalls: partial.toolCalls.map(slimCall) }),
      };
      console.error(`[질문 모드] ${rec.id} 실패: ${(e as Error)?.stack ?? e}`);
    }
    done.finishedAt = new Date().toISOString();
    done.durationMs = Date.now() - t0;
    live.set(rec.id, done);
    if (deps.recordEvent) {
      // 도구별 호출 수 · 미확인 수, 대조 결과의 건수만(본문 · 인용 글 없음)
      const toolCounts: Record<string, { n: number; notAvailable: number }> = {};
      for (const t of done.toolCalls ?? []) {
        const c = (toolCounts[t.name] ??= { n: 0, notAvailable: 0 });
        c.n++;
        if (t.status === "not_available") c.notAvailable++;
      }
      const ck = done.check;
      const check = ck && {
        asOfFrom: ck.asOfFrom,
        citations: ck.citations?.length ?? null,
        citationsBad: ck.citations ? ck.citations.filter((c) => !String((c as { status?: string }).status ?? "").startsWith("ok")).length : null,
        precedents: ck.precedents?.length ?? null,
        precedentsNotOpened: ck.precedents ? ck.precedents.filter((p) => !(p as { opened?: boolean }).opened).length : null,
        toolGaps: ck.toolGaps?.length ?? 0,
        postVerifyDisagree: ck.postVerify && typeof ck.postVerify === "object" ? ((ck.postVerify as { disagree?: unknown[] }).disagree?.length ?? null) : null,
        errors: ck.errors.length,
      };
      void deps
        .recordEvent(rec.user, {
          kind: "ask",
          via: "ask",
          ...(rec.asOf && { asOf: rec.asOf }),
          outcome: done.status === "done" ? { status: "found" } : { status: "error", message: (done.error ?? "").slice(0, 200) },
          payload: {
            askId: rec.id,
            deep: rec.deep,
            status: done.status,
            turns: done.turns ?? null,
            costUsd: done.costUsd ?? null,
            durationMs: done.durationMs,
            stopReason: done.stopReason ?? null,
            fallbackRan: !!done.fallbackRan,
            toolCounts,
            ...(check && { check }),
          },
          link: { target: rec.id, targetKind: "ask", askId: rec.id },
          meta: { promptVersion: done.promptVersion, model: done.servedBy?.at(-1) ?? rec.model },
          ttl: "keep",
        })
        .catch(() => undefined);
    }
    try {
      await save(done);
      // 파일에 들어갔으면 메모리는 비운다 — 안 그러면 답 본문 · 도구 기록이 서버가 켜진 동안 질문 수만큼 쌓인다(점검 2026-10-17 확정 12)
      live.delete(rec.id);
    } catch (e) {
      const why = (e as Error)?.message ?? String(e);
      console.error(`[질문 모드] ${rec.id} 저장 실패: ${why}`);
      live.set(rec.id, { ...done, unsaved: `결과를 파일에 저장하지 못했습니다(${why}). 서버를 다시 켜면 이 답은 사라지니 지금 복사해 두세요.` });
    }
  }

  return {
    async start(user, body) {
      const miss = (reason: Miss["reason"], message: string): StartResult => ({ status: "not_available", reason, message });
      const b = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
      const raw = typeof b.question === "string" ? b.question.trim() : "";
      if (!raw) return miss("invalid_input", "질문을 적어 주세요.");
      if (raw.length > MAX_QUESTION) return miss("invalid_input", `질문이 너무 깁니다(${MAX_QUESTION.toLocaleString()}자까지).`);
      if (b.asOf !== undefined && b.asOf !== null && typeof b.asOf !== "string") return miss("invalid_input", "기준일은 YYYY-MM-DD 날짜로 적어 주세요.");
      const asOf = typeof b.asOf === "string" && b.asOf.trim() ? b.asOf.trim() : undefined;
      if (asOf && !validDate(asOf)) return miss("invalid_input", "기준일은 YYYY-MM-DD 날짜로 적어 주세요.");

      // 여기서부터 자리를 잡을 때까지 await가 없다 — 같은 사람이 거의 동시에 두 번 보내도 하나만 시작한다.
      const busy = active.get(user);
      if (busy) return { ...miss("busy", "이미 답을 만드는 질문이 있습니다. 끝난 뒤에 다시 물어 주세요."), id: busy };
      const deep = b.deep === true;
      // 월 한도 + 나가 있는 다른 요청(질문 · AI 검색 · 사건 요약)의 예약을 보고, 이 질문의 예상 비용을 같은 장부에 잡는다
      const gateOpts = { dir: deps.dir, ...(deps.hasKey !== undefined && { hasKey: deps.hasKey }), ...(deps.budgetUsd !== undefined && { budgetUsd: deps.budgetUsd }) };
      // 선불 계정은 서비스 내부 월 예산 게이트를 보지 않는다(장부가 잔액으로 막는다) — aiAcquire가 prepaidNow()를 읽도록 장부 문맥 안에서 부른다(점검 2026-10-17 확정 13의 질문 모드 쪽)
      const hold = billingContext({ dir: deps.dir, user, ref: "gate", kind: "question" }, () => aiAcquire(gateOpts, deep ? ESTIMATE_USD.deep : ESTIMATE_USD.default));
      if (!hold.ok) return miss(hold.miss.reason as Miss["reason"], hold.miss.message);
      const now = new Date();
      const id = newId(now);
      active.set(user, id);
      const release = () => {
        hold.release();
        if (active.get(user) === id) active.delete(user);
      };

      let answer: AnswerFn;
      let syncedAt = "";
      try {
        answer = deps.answer ?? (await import("../answer/answer.ts")).answer;
        syncedAt = deps.syncedAt ? deps.syncedAt() : (await import("../corpus/corpus.ts")).loadCorpus().syncedAt;
      } catch (e) {
        if (!deps.answer) {
          release();
          return miss("error", `답변 엔진을 불러오지 못했습니다: ${(e as Error)?.message ?? e}`);
        }
        answer = deps.answer;
      }

      const rec: AskRecord = {
        status: "running",
        id,
        user,
        question: maskPersonal(raw),
        ...(asOf && { asOf }),
        deep,
        model: deep ? MODELS.deep : MODELS.default,
        servedBy: [],
        promptVersion: PROMPT_VERSION,
        syncedAt,
        effort: EFFORT,
        maxTurns: MAX_TURNS,
        startedAt: now.toISOString(),
      };
      try {
        await save(rec);
      } catch (e) {
        release();
        return miss("error", `질문을 저장하지 못해 시작하지 않았습니다: ${(e as Error)?.message ?? e}`);
      }
      try { await deps.beforePaid?.(user); }
      catch (e) {
        release();
        const message = e instanceof Error ? e.message : "이용 한도를 확인하지 못했습니다.";
        await save({ ...rec, status: "failed", error: message, finishedAt: new Date().toISOString() }).catch(() => undefined);
        return miss("over_budget", message);
      }
      live.set(id, rec);
      const job = billingContext({dir:deps.dir,user,ref:id,kind:'question'},()=>run(rec, answer, hold))
        .catch((e) => console.error(`[질문 모드] ${id}: ${(e as Error)?.stack ?? e}`))
        .finally(() => {
          running.delete(id);
          release();
        });
      running.set(id, job);
      return { status: "started", id };
    },

    async get(user, id) {
      return (await load(user, id)) ?? { status: "not_available", reason: "not_found", message: "그 질문을 찾지 못했습니다." };
    },

    async list(user) {
      const dir = userDir(user);
      const out: AskSummary[] = [];
      const seen = new Set<string>();
      // 이 서버가 다루는 중인 작업(돌고 있거나 파일에 못 쓴 것)은 메모리가 최신
      for (const r of live.values()) if (r.user === user) { seen.add(r.id); out.push(summarize(r)); }
      let files: string[] = [];
      if (existsSync(dir)) {
        try { files = (await readdir(dir)).filter((f) => f.endsWith(".json")); }
        catch { /* 폴더를 못 읽으면 메모리에 있는 것만 */ }
      }
      for (const f of files) {
        const id = f.slice(0, -5);
        if (seen.has(id) || !ID.test(id)) continue;
        const key = `${safeUser(user)}/${id}`;
        let st: { size: number; mtimeMs: number } | undefined;
        try { st = await stat(path.join(dir, f)); } catch { continue; }
        const hit = summaries.get(key);
        if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) { out.push(hit.summary); continue; }
        const rec = await load(user, id);
        if (!rec) continue;
        const summary = summarize(rec);
        // 돌고 있던 작업이 다른 서버 판에서 남긴 "running"은 settle이 failed로 바꾼 값이라 그대로 기억해도 된다(파일이 바뀌면 다시 푼다)
        summaries.set(key, { size: st.size, mtimeMs: st.mtimeMs, summary });
        out.push(summary);
      }
      return out.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id));
    },

    async wait(id) {
      await running.get(id);
    },
  };
}

/** 저장할 도구 기록: 이름 · 입력 · status · reason(+ 연 문서 번호) */
const slimCall = ({ name, input, status, reason, opened, openedGist }: ToolCallRecord) => ({
  name,
  input,
  status,
  ...(reason && { reason }),
  ...(opened && { opened }),
  ...(openedGist && { openedGist }),
});

// ── 선례 대조에 쓰는 자료(검색 모드와 같은 목록 · 받아 둔 본문만) ─────────

/**
 * 판단 이유가 담기는 칸. src/answer/materials.ts shape(get_document가 '원문을 봤다'고 기록하는 기준)와 같아야 한다 — lessons 33.
 * 재결례 · 해석례는 "이유", 판례 · 헌재 · 심사례는 "전문". 예규는 회신이 본론이라 따지지 않는다.
 */
const REASON_LABEL: Partial<Record<string, string>> = { ttSpecialDecc: "이유", expc: "이유", prec: "전문", detc: "전문", ntsPrec: "전문", ntsDcs: "전문" };
/** 법제처 자료의 빈 칸: '(내용없음)' · 틀 자리표시('@f_str2#') */
const isBlank = (text: string) => {
  const c = text.replace(/@f_\w*#/g, "").replace(/\s/g, "");
  return !c || /^\(?내용없음\)?$/.test(c);
};

/** 열면 판단 이유까지 보이는 문서인가(본문 파일이 있어도 이유 칸이 비었으면 요지만 보인다) */
export function reasonReadable(d: Pick<Doc, "src" | "hasBody" | "sections" | "source">): boolean {
  if (!d.hasBody) return false;
  const label = REASON_LABEL[d.src];
  if (!label) return true;
  const reason = d.sections.find((s) => s.label === label);
  // 국세법령정보시스템 문서(source)는 전문 대신 결정 칸에 본문이 오기도 해서 칸이 아예 없는 것은 따지지 않는다
  return reason ? !isBlank(reason.text) : !!d.source;
}

/** 예규 목록의 부서 접두 모음(목록이 늘면 다시 만든다) */
let prefixCache: { n: number; set: Set<string> } | undefined;

/** 선례 대조의 기본 자료: 사건번호 목록 · 예규 목록 · 부서 접두 · 받아 둔 본문(검색 모드와 같은 목록). 밖에서 받지 않는다. */
export async function loadPrecedentDeps(): Promise<Required<PrecedentDeps>> {
  const [{ checkCaseNumbers }, docs] = await Promise.all([import("../eval/caseNumbers.ts"), import("../search/documents.ts")]);
  let prefixes: Set<string> | undefined;
  return {
    checkCaseNumbers,
    rulingListed: (no) => docs.findByCaseNo(no, "예규").docs.length > 0,
    ntsPrefix: (p) => {
      if (!prefixes) {
        const list = docs.ntsDocs();
        if (prefixCache?.n !== list.length) {
          const set = new Set<string>();
          for (const d of list) {
            for (const k of ntsNoKeys(d.caseNo)) {
              const x = ntsNoPrefix(k);
              if (x) set.add(x);
            }
          }
          prefixCache = { n: list.length, set };
        }
        prefixes = prefixCache.set;
      }
      return prefixes.has(p);
    },
    docAvailable: (kind, no) => {
      for (const d of docs.findByCaseNo(no, kind).docs) {
        const doc = docs.getDocument(d.src, d.id);
        if (doc.status === "found" && reasonReadable(doc)) return `${d.src}:${d.id}`;
      }
      return undefined;
    },
  };
}
