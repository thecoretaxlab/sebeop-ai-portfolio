// 답 뒤 선례 사후 확인(2026-10-06): 답이 인용했지만 열어 보지 않은 선례 중 받아 둔 원문이 있는 것을 코드가 열어,
// 답이 그 선례에 대해 쓴 문장이 원문과 맞는지 작은 모델(MODELS.search)에게 대조시킨다. 모델이 "요지만 확인"으로 남긴 것(lessons 46)을
// 사람 대신 기계가 한 번 더 본다 — 결과는 답을 고치지 않고 "확인 결과"로 붙인다. 모델이 든 인용 구절은 원문에 글자 그대로 있어야 남긴다(case.ts와 같은 규칙).
import { costUsd } from "../ai/budget.ts";
import type { Ask } from "../ai/ask.ts";
import { MODELS } from "./config.ts";
import { openDocuments, type DocumentResult } from "./materials.ts";

export interface PostVerifyTarget {
  /** 답에 적힌 번호(그대로) */
  cited: string;
  /** 받아 둔 문서 "src:id" */
  ref: string;
}

export interface PostVerifyItem extends PostVerifyTarget {
  /** 답에서 이 번호를 적은 문장(최대 3개) */
  claims: string[];
  status: "지지" | "불일치" | "판단불가" | "열지 못함";
  note?: string;
  /** 원문에서 글자 그대로 따온 근거 구절(확인된 것만) */
  quote?: string;
  docTitle?: string;
  docDate?: string;
}

export interface PostVerifyResult {
  items: PostVerifyItem[];
  /** 모델을 불렀을 때만 */
  usage?: { input: number; output: number; usd: number; model: string };
  message?: string;
}

export const POSTCHECK_PROMPT_VERSION = "postcheck-2026-10-06.1";

export const POSTCHECK_SYSTEM = `세무사 사무소의 검토보고서에 인용된 선례(예규 · 재결례 · 판례)마다, 보고서가 그 선례에 대해 쓴 문장이 선례 원문과 맞는지 대조합니다.
항목마다 status를 하나 고릅니다.
- 지지: 원문이 그 문장을 뒷받침한다(사실관계 · 결론 · 이유가 문장과 맞는다).
- 불일치: 원문이 문장과 어긋나거나, 문장이 원문에 없는 내용(다른 결론 · 다른 사실관계 · 다른 규정)을 그 선례의 것으로 적었다.
- 판단불가: 원문이 잘려 있거나 요지뿐이어서 가릴 수 없다.
note에는 한 문장으로 이유를 적고, quote에는 판단의 근거가 된 원문 구절을 120자 이내로 글자 그대로 옮깁니다(바꿔 쓰지 않습니다. 없으면 빈 문자열).
원문에 없는 지식으로 판단하지 않습니다. 문장이 원문을 넘어 일반화했더라도 원문과 어긋나지 않으면 지지입니다.`;

const SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          cited: { type: "string" },
          status: { type: "string", enum: ["지지", "불일치", "판단불가"] },
          note: { type: "string" },
          quote: { type: "string" },
        },
        required: ["cited", "status", "note", "quote"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
} as const;

const compact = (s: string) => s.replace(/\s+/g, "");
const LINE_MAX = 320;

/** 답에서 그 번호를 적은 줄 · 문장(최대 n개). 번호는 띄어쓰기 · 줄표 표기가 달라도 붙여 쓴 글자로 맞춘다. */
export function claimsFor(text: string, cited: string, n = 3): string[] {
  const key = compact(cited).replace(/[-–]/g, "-");
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (!compact(line).replace(/[–]/g, "-").includes(key)) continue;
    const s = line.replace(/^[-*>\s]+|^\|/g, "").trim();
    out.push(s.length > LINE_MAX ? `${s.slice(0, LINE_MAX)}…` : s);
    if (out.length >= n) break;
  }
  return out;
}

function excerpt(doc: Extract<DocumentResult, { status: "found" }>["docs"][number], maxChars: number): string {
  const parts: string[] = [`${doc.kind} ${doc.number} ${doc.date} 「${doc.title}」${doc.outcome ? ` (${doc.outcome})` : ""}`];
  let left = maxChars;
  // 요지 · 판단 · 회신 같은 결론 칸을 앞에
  const order = [...doc.sections].sort((a, b) => rank(a.label) - rank(b.label));
  for (const s of order) {
    if (left <= 0) break;
    const t = s.text.length > left ? `${s.text.slice(0, left)}…` : s.text;
    parts.push(`[${s.label}] ${t}`);
    left -= t.length;
  }
  return parts.join("\n");
}

function rank(name: string): number {
  if (/요지|회신|답변|주문/.test(name)) return 0;
  if (/판단|결론|이유/.test(name)) return 1;
  if (/질의|청구|사실/.test(name)) return 2;
  return 3;
}

export interface PostVerifyDeps {
  ask: Ask;
  open?: (ref: string) => Promise<DocumentResult>;
  /** 한 번에 대조할 선례 수(기본 12) · 선례마다 넘길 원문 글자 수(기본 5,000) */
  limit?: number;
  maxChars?: number;
}

/**
 * 답(text)과 대상 선례(targets: 답이 열지 않았지만 받아 둔 원문이 있는 것)를 받아 대조한다. 모델 호출은 한 번(항목을 모아서).
 * 예외를 던지지 않는다 — 실패하면 items는 "판단불가"에 message를 붙인다(CLAUDE.md 8).
 */
export async function verifyPrecedents(text: string, targets: PostVerifyTarget[], deps: PostVerifyDeps): Promise<PostVerifyResult> {
  const open = deps.open ?? openDocuments;
  const limit = deps.limit ?? 24;
  const maxChars = deps.maxChars ?? 5_000;
  const items: PostVerifyItem[] = [];
  const docText = new Map<string, string>();
  const blocks: string[] = [];
  for (const t of targets.slice(0, limit)) {
    const claims = claimsFor(text, t.cited);
    const base: PostVerifyItem = { ...t, claims, status: "판단불가" };
    let d: DocumentResult;
    try {
      d = await open(t.ref);
    } catch (e) {
      items.push({ ...base, status: "열지 못함", note: (e as Error).message });
      continue;
    }
    if (d.status !== "found" || !d.docs.length) {
      items.push({ ...base, status: "열지 못함", note: d.status === "found" ? "문서가 비어 있습니다." : d.message });
      continue;
    }
    const doc = d.docs[0]!;
    base.docTitle = doc.title;
    base.docDate = doc.date;
    if (!claims.length) {
      items.push({ ...base, note: "답에서 이 번호를 적은 문장을 찾지 못했습니다." });
      continue;
    }
    const ex = excerpt(doc, maxChars);
    docText.set(t.cited, doc.sections.map((s) => s.text).join("\n"));
    blocks.push(`### ${t.cited}\n보고서의 문장:\n${claims.map((c) => `- ${c}`).join("\n")}\n선례 원문:\n${ex}`);
    items.push(base);
  }
  const pending = items.filter((i) => i.status === "판단불가" && !i.note);
  if (!pending.length) return { items };

  // 한 번에 8건씩 — 선례마다 원문 5천 자가 붙어 한 번에 다 넘기면 길다(토큰 · 시간)
  const GROUP = 8;
  const usage = { input: 0, output: 0, usd: 0, model: "" };
  let message: string | undefined;
  for (let g0 = 0; g0 < pending.length; g0 += GROUP) {
    const group = pending.slice(g0, g0 + GROUP);
    const user = group.map((i) => blocks.find((b) => b.startsWith(`### ${i.cited}\n`)) ?? "").join("\n\n");
    const r = await deps.ask({ kind: "case", system: POSTCHECK_SYSTEM, user, schema: SCHEMA as unknown as Record<string, unknown>, maxTokens: 400 * group.length + 400 });
    if (r.usage && r.model) {
      const u = usageOf(r.usage, r.model);
      usage.input += u.input;
      usage.output += u.output;
      usage.usd += u.usd;
      usage.model = u.model;
    }
    if (!r.ok) {
      for (const i of group) i.note = `대조하지 못했습니다: ${r.message}`;
      message = r.message;
      continue;
    }
    const got = (r.json as { items?: { cited?: string; status?: string; note?: string; quote?: string }[] })?.items ?? [];
    for (const i of group) {
      const g = got.find((x) => compact(String(x.cited ?? "")) === compact(i.cited));
      if (!g || !["지지", "불일치", "판단불가"].includes(String(g.status))) {
        i.note = "모델이 이 항목을 돌려주지 않았습니다.";
        continue;
      }
      i.status = g.status as PostVerifyItem["status"];
      i.note = String(g.note ?? "").slice(0, 300) || undefined;
      const q = String(g.quote ?? "").trim();
      // 인용 구절은 원문에 글자 그대로 있어야 남긴다(띄어쓰기는 무시)
      const full = docText.get(i.cited) ?? "";
      if (q && compact(full).includes(compact(q))) i.quote = q.slice(0, 160);
      else if (q) i.note = `${i.note ?? ""} (모델이 든 구절이 원문에 없어 뺐습니다)`.trim();
    }
  }
  return { items, ...(usage.model && { usage }), ...(message && { message }) };
}

function usageOf(u: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }, model: string) {
  const usd = costUsd(MODELS.search, { input_tokens: u.input_tokens, output_tokens: u.output_tokens, cache_read_input_tokens: u.cache_read_input_tokens ?? 0, cache_creation_input_tokens: u.cache_creation_input_tokens ?? 0 });
  return { input: u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens, usd, model };
}

/** 요약 한 줄 */
export function postVerifySummary(r: PostVerifyResult | null | undefined): string {
  if (!r) return "";
  const n = (s: PostVerifyItem["status"]) => r.items.filter((i) => i.status === s).length;
  return `선례 사후 확인 ${r.items.length}건: 지지 ${n("지지")} · 불일치 ${n("불일치")} · 판단불가 ${n("판단불가")}${n("열지 못함") ? ` · 열지 못함 ${n("열지 못함")}` : ""}${r.usage ? ` (${r.usage.model} $${r.usage.usd.toFixed(3)})` : ""}`;
}
