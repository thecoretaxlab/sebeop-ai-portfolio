// 사건 AI 요약: 재결례 · 판례 · 심사례 · 예규 한 건의 원문을 읽고 쟁점 · 사실관계 · 주장 · 판단 · 결론으로 정리한다.
//
// 인용 검증(CLAUDE.md 3 · 4): 항목마다 원문에서 그대로 따온 구절을 받아, 그 구절이 원문에 실제로 있는지 글자로 확인한다.
// 없으면 그 항목은 내보내지 않는다. 한 번 만든 요약은 저장해 두고 다시 돈을 쓰지 않는다.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { AI_SEARCH } from "../answer/config.ts";
import { DATA_DIR } from "../corpus/paths.ts";
import { getDocument } from "../search/documents.ts";
import { askClaude } from "./ask.ts";
import { aiAcquire, logAnswer, monthKrw, paidAsk, toKrw, type AiMiss, type AiOptions } from "./search.ts";

export const PARTS = ["쟁점", "사실관계", "납세자 주장", "과세관청 주장", "판단", "결론"] as const;
export type Part = (typeof PARTS)[number];

export interface CaseItem {
  part: Part;
  text: string;
  /** 원문에서 그대로 따온 구절(원문에 있는 것이 확인됨) */
  quote: string;
}

const squeeze = (s: string) => s.replace(/\s+/g, "");
/** 따온 구절이 이보다 짧으면(띄어쓰기 빼고) 어디에나 있는 말이라 근거가 못 된다 */
const MIN_QUOTE = 8;

/**
 * 따온 구절이 원문에 있는 항목만 남긴다(띄어쓰기 · 줄바꿈 차이는 무시). 예외를 던지지 않는다.
 * docText가 여러 토막이면(긴 원문의 앞 · 뒤) 구절은 한 토막 안에 있어야 한다 — 모델이 보지 못한 가운데나 잘린 이음새는 근거가 못 된다.
 */
export function checkCase(items: unknown, docText: string | string[]): { items: CaseItem[]; dropped: number } {
  const hays = (Array.isArray(docText) ? docText : [docText]).map(squeeze);
  const kept: CaseItem[] = [];
  let dropped = 0;
  for (const it of Array.isArray(items) ? items : []) {
    const part = PARTS.find((p) => p === it?.part);
    const text = typeof it?.text === "string" ? it.text.trim() : "";
    const quote = typeof it?.quote === "string" ? it.quote.trim() : "";
    const q = squeeze(quote);
    if (part && text && q.length >= MIN_QUOTE && hays.some((h) => h.includes(q))) kept.push({ part, text, quote });
    else dropped++;
  }
  return { items: kept, dropped };
}

export interface AiCaseFound {
  status: "found";
  items: CaseItem[];
  dropped: number;
  /** 원문이 길어 가운데를 빼고 읽었으면 true */
  truncated: boolean;
  model: string;
  promptVersion: string;
  /** 저장해 둔 요약을 다시 보여준 것이면 true(비용 0) */
  cached: boolean;
  krw: number;
  monthKrw: number;
  budgetKrw: number;
}

export type AiCaseResult = AiCaseFound | AiMiss;

export const CASE_SYSTEM = `당신은 세무사 사무실 직원이 조세 사건(조세심판원 결정 · 법원 판결 · 국세청 심사결정 · 예규) 한 건을 빨리 파악하도록 돕습니다. 사건 원문이 주어지면 항목별로 정리합니다. 직원은 이 정리를 보고 원문의 어느 부분을 자세히 읽을지 정합니다.

항목(part)과 개수:
- 쟁점: 1개. 이 사건에서 다투는 것.
- 사실관계: 2~4개. 판단에 영향을 준 사실(날짜 · 금액 · 거래 내용).
- 납세자 주장: 1~3개. 청구인 · 원고의 주장.
- 과세관청 주장: 1~3개. 처분청 · 피고의 주장.
- 판단: 2~5개. 판단한 기관이 결론에 이른 이유와 기준으로 삼은 법리.
- 결론: 1개. 결과(인용 · 기각 · 각하, 원고 승 · 패 등)와 그 이유 한 줄.

각 항목은 text와 quote를 가집니다.
- text: 쉬운 말로 쓴 한 문장. 원문에 있는 내용만 씁니다.
- quote: 그 내용이 적힌 원문 구절을 그대로 복사한 것(15~80자쯤). 시스템이 quote가 원문에 있는지 글자 단위로 확인하고, 없으면 그 항목을 직원에게 보여주지 않습니다. 그러니 한 글자도 바꾸지 말고, "…"로 줄이거나 떨어진 구절을 이어 붙이지 말고, 원문에서 이어진 한 구절을 옮겨 적습니다.

원문에 없는 항목은 만들지 않습니다(예: 예규에는 주장이 없습니다). "○○○"처럼 가려진 표기는 그대로 둡니다. 원문 가운데가 "(중략)"으로 빠져 있으면 주어진 부분만으로 정리합니다.`;

const CASE_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: { part: { type: "string", enum: [...PARTS] }, text: { type: "string" }, quote: { type: "string" } },
        required: ["part", "text", "quote"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
};

/** 모델에 보낼 원문 길이(글자). 넘으면 앞 · 뒤를 남기고 가운데를 뺀다 — 결론은 끝에 있다. */
const MAX_CHARS = 36_000;
const HEAD = 24_000;

/** 모델에 보낼 원문. 길면 앞 · 뒤 토막만 보내고, 인용 확인도 그 두 토막으로 한다(모델이 읽은 글이 근거다). */
export function caseBody(full: string): { body: string; parts: string[]; truncated: boolean } {
  if (full.length <= MAX_CHARS) return { body: full, parts: [full], truncated: false };
  const parts = [full.slice(0, HEAD), full.slice(-(MAX_CHARS - HEAD))];
  return { body: `${parts[0]}\n\n(중략)\n\n${parts[1]}`, parts, truncated: true };
}

/**
 * 저장 파일 이름. 파일 이름에 못 쓰는 글자를 "_"로 바꾸면 서로 다른 ID("a:1" · "a_1")가 한 파일에 겹치므로,
 * 바꾼 글자가 있을 때만 원래 ID의 해시를 붙인다(예전 저장본의 이름은 그대로).
 */
function cacheFile(dir: string, src: string, id: string): string {
  const raw = `${src}_${id}`;
  const safe = raw.replace(/[^\w가-힣-]/g, "_");
  const name = safe === raw ? safe : `${safe}.${createHash("sha1").update(raw).digest("hex").slice(0, 10)}`;
  return path.join(dir, "ai", "case", `${name}.json`);
}
const SRC_OK = /^[A-Za-z]{1,32}$/;

export async function aiCase(src: string, id: string, opts: Omit<AiOptions, "today">): Promise<AiCaseResult> {
  try {
    const dir = opts.dir ?? DATA_DIR;
    if (!SRC_OK.test(src) || !id || id.length > 100) return { status: "not_available", reason: "not_found", message: "자료 종류나 번호가 올바르지 않습니다." };
    const file = cacheFile(dir, src, id);
    if (existsSync(file)) {
      try {
        const saved = JSON.parse(readFileSync(file, "utf8")) as AiCaseFound;
        if (saved.promptVersion === AI_SEARCH.casePromptVersion) return { ...saved, cached: true, krw: 0, monthKrw: monthKrw(dir), budgetKrw: AI_SEARCH.budgetKrw };
      } catch {
        // 깨진 저장본은 다시 만든다
      }
    }
    const d = getDocument(src, id);
    if (d.status !== "found") return { status: "not_available", reason: "not_found", message: d.message };
    const full = d.sections.map((s) => `【${s.label}】\n${s.text}`).join("\n\n");
    if (!d.hasBody || squeeze(full).length < 300) {
      return { status: "not_available", reason: "no_body", message: "이 사건은 본문을 받아 두지 않아 요약할 수 없습니다. 원문 링크에서 확인해 주세요." };
    }
    const { body, parts, truncated } = caseBody(full);
    const user = `사건: ${d.caseNo} ${d.title}\n\n원문:\n${body}`;
    const hold = aiAcquire(opts);
    if (!hold.ok) return hold.miss;
    let r: Awaited<ReturnType<typeof paidAsk>>;
    try {
      await opts.beforePaid?.();
      r = await paidAsk(opts.ask ?? askClaude, { kind: "case", system: CASE_SYSTEM, user, schema: CASE_SCHEMA, maxTokens: 3000 }, dir, opts.user);
    } finally {
      hold.release();
    }
    if (!r.ok) return { status: "not_available", reason: "ai_failed", message: r.message };

    const checked = checkCase((r.json as { items?: unknown } | null)?.items, parts);
    const found: AiCaseFound = {
      status: "found",
      items: checked.items,
      dropped: checked.dropped,
      truncated,
      model: r.model,
      promptVersion: AI_SEARCH.casePromptVersion,
      cached: false,
      krw: toKrw(r.usd),
      monthKrw: monthKrw(dir),
      budgetKrw: AI_SEARCH.budgetKrw,
    };
    try {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(found), "utf8");
    } catch {
      // 저장을 못 하면 다음에 다시 만들 뿐이다
    }
    await logAnswer(dir, { kind: "case", src, id, model: found.model, promptVersion: found.promptVersion, items: found.items.length, dropped: found.dropped, truncated, krw: found.krw, ...(opts.user && { user: opts.user }) });
    return found;
  } catch (e) {
    return { status: "not_available", reason: "ai_failed", message: `사건 요약 중 문제가 생겼습니다(${e instanceof Error ? e.message : "알 수 없는 오류"}).` };
  }
}
