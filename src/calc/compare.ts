// 경우별 비교표 — 같은 사실관계를 두 길 이상(증여 · 매매 · 상속 …)으로 나눠 세 계산기(양도 · 증여 · 취득)를 나란히 부르고,
// 열마다 세액 · 주체별 소계 · 세율 · 기한 · 적용 시행본 · 가정을 붙인다(docs/계산기-벤치마크.md 6절 1 — "각 열에 적용 시행본이 붙는 비교표").
//
// 원칙: 여기에는 세법 상수 · 세법 논리가 없다. 숫자는 전부 계산기 결과를 옮긴 것이다. 계산기가 없는 세목(상속세 · 보유세 · 부담부증여의 양도 부분)은
// 셀에 "확인할 수 없음(계산기 없음)"으로 남기고 그 열의 합계를 비운다 — 가까운 값으로 메우지 않는다(CLAUDE.md 8). 결과 어디에도 '유리' · '불리'를 적지 않는다:
// 숫자와 차이만 보이고 판단은 세무사가 한다(테스트로 검사). 예외는 밖으로 던지지 않는다 — 입력이 틀리면 not_available(invalid_input · too_many · cycle),
// 계산기가 던지면 그 part만 not_available(reason error).
import { CALC_VERSION, COMPARE_VERSION } from "../answer/config.ts";
import { loadCorpus, normalizeDate } from "../corpus/corpus.ts";
import { calcAcquisitionTax, type AcqHeavy, type AcqInput, type AcqResult } from "./acquisitionTax.ts";
import { calcCapitalGains, type CgtInput, type CgtResult } from "./capitalGains.ts";
import { calcGiftTax, type GiftInput, type GiftResult } from "./giftTax.ts";
import { PRESETS, type PresetId } from "./presets.ts";

export type CalcKind = "cgt" | "gift" | "acq";
export type Payer = "transferor" | "donee" | "acquirer" | "heir" | "donor";
/** 계산기가 없는 세목 */
export type NoCalcTax = "inheritance" | "property_holding" | "cgt_onerous_gift";
/** 앞 part 결과를 다음 part 입력으로(앞 번호만 허용 → 순환 없음. 뒤 번호 · 자기 자신이면 not_available reason "cycle") */
export interface PartLink {
  /** 같은 열 안의 part 번호(0부터) */
  part: number;
  /** netProceeds = cgt 양도가액 − summary.total · payable = gift summary.payable · total = acq summary.total 또는 cgt summary.total */
  take: "netProceeds" | "payable" | "total";
  /** value(gift · acq) · transferPrice(cgt) */
  into: "value" | "transferPrice";
}
export type Part =
  | { calc: "cgt"; payer: Payer; input: CgtInput; from?: PartLink }
  | { calc: "gift"; payer: Payer; input: GiftInput; from?: PartLink }
  | { calc: "acq"; payer: Payer; input: AcqInput; from?: PartLink }
  /** 계산기 없는 세목 → 셀 '확인할 수 없음(계산기 없음)', 열 합계 null */
  | { calc: "none"; payer: Payer; tax: NoCalcTax; note: string };
export interface Scenario {
  id: string;
  label: string;
  /** 1~4개 */
  parts: Part[];
  assumptions?: string[];
}
export interface CompareInput {
  title?: string;
  presetId?: PresetId;
  shared?: Record<string, string | number | boolean | null>;
  /** 차이의 기준 열 id(없으면 첫 열) */
  baseline?: string;
  /** 2~6개(넘으면 reason "too_many") */
  scenarios: Scenario[];
}
export interface VersionRef {
  law: string;
  article: string;
  effectiveDate: string;
  cite: string;
  used: string;
}
export type PartResult =
  | { calc: CalcKind; payer: Payer; asOf: string; status: "found"; amount: number; amounts: Record<string, number>; rateLabel: string; deadline?: string; versions: VersionRef[]; notes: string[]; steps?: unknown[] }
  | { calc: CalcKind | "none"; payer: Payer; asOf?: string; status: "not_available"; reason: string; message: string; fields?: string[] };
export interface CompareColumn {
  id: string;
  label: string;
  parts: PartResult[];
  /** 세목별 소계 — 그 세목의 part가 하나라도 확인할 수 없으면 null */
  byTax: Partial<Record<CalcKind, number | null>>;
  /** 주체별 소계(확인된 것만) — 합계는 '가족 합계(주체 다름)'로 표기 */
  byPayer: Partial<Record<Payer, number>>;
  /** 한 part라도 not_available이면 null */
  total: number | null;
  partial: { sum: number; missing: string[] };
  versions: VersionRef[];
  assumptions: string[];
  misses: { part: number; calc: string; reason: string; message: string }[];
}
export type RowGroup = "기준일" | "주체" | "세액" | "합계" | "세율" | "기한" | "시행본" | "가정" | "확인할 수 없음";
/** 행 그룹의 순서(화면 · markdown이 그대로 쓴다) */
export const ROW_GROUPS: readonly RowGroup[] = ["기준일", "주체", "세액", "합계", "세율", "기한", "시행본", "가정", "확인할 수 없음"];
export interface CompareRow {
  /** asOf · payers · payer:<payer> · tax:<kind> · total · partial · delta · rate:<kind> · deadline:<kind> · versions · version:<법령 조문> · assumptions · misses */
  key: string;
  label: string;
  group: RowGroup;
  /** 열마다 하나. null = 그 열에 해당 없음 */
  cells: ({ text: string; amount?: number | null; href?: string; na?: { reason: string } } | null)[];
}
export interface CompareFound {
  status: "found";
  input: CompareInput;
  columns: CompareColumn[];
  rows: CompareRow[];
  /** 열들이 쓴 모든 (법령, 조문)마다 열별 시행일(없으면 null). differs = 값이 둘 이상 다를 때 */
  versionsMatrix: { law: string; article: string; byColumn: Record<string, string | null>; differs: boolean; why?: "기준일 다름" | "적용 조문 다름" }[];
  asOfSpan: { min: string; max: string; mixed: boolean };
  /** 숫자 · 차이만. 결과 어디에도 '유리' · '불리' 낱말 없음 */
  diffs: { baseline: string; comparable: string[]; deltas: Record<string, number>; caveat: string };
  /** 비교 자체의 한계 — 출처와 함께(part 노트에서 끌어올린 것 · 프리셋이 적은 것) */
  limits: { text: string; source: "part" | "preset"; part?: [string, number] }[];
  meta: { syncedAt: string; calcVersion: string; compareVersion: string; computedAt: string };
  /** server.ts가 붙인다 */
  resultId?: string;
}
export type CompareMiss = { status: "not_available"; reason: "invalid_input" | "too_many" | "cycle"; message: string };
export type CompareResult = CompareFound | CompareMiss;

export interface CompareDeps {
  cgt?: typeof calcCapitalGains;
  gift?: typeof calcGiftTax;
  acq?: typeof calcAcquisitionTax;
  syncedAt?: () => string;
  now?: () => string;
}

// ── 표기 ──
const won = (n: number) => Math.round(n).toLocaleString("ko-KR");
const signed = (n: number) => (n > 0 ? `+${won(n)}` : won(n));
const CALC_LABEL: Record<CalcKind, string> = { cgt: "양도소득세(+지방소득세)", gift: "증여세", acq: "취득세(+지방교육세 · 농특세)" };
const CALC_SHORT: Record<CalcKind, string> = { cgt: "양도소득세", gift: "증여세", acq: "취득세" };
const PAYER_LABEL: Record<Payer, string> = { transferor: "양도자", donee: "수증자", acquirer: "취득자", heir: "상속인", donor: "증여자" };
const NONE_TAX_LABEL: Record<NoCalcTax, string> = { inheritance: "상속세", property_holding: "보유세(재산세 · 종합부동산세)", cgt_onerous_gift: "양도소득세(부담부증여 양도 부분)" };
/** 취득세 계산기의 중과 종류 표시(계산기 입력 설명의 말 그대로) */
const ACQ_HEAVY_LABEL: Record<AcqHeavy, string> = { none: "", corp: "법인 중과", two: "2주택 조정 · 3주택 비조정 중과", three: "3주택 조정 · 4주택 중과", gift: "조정대상지역 증여 중과", four: "4주택(2020년 상반기)" };
const TAKE_LABEL: Record<PartLink["take"], string> = { netProceeds: "양도세 차감 후 매각대금(비용·채무 차감 전)", payable: "납부세액", total: "세액 합계" };
const INTO_LABEL: Record<PartLink["into"], string> = { value: "가액(value)", transferPrice: "양도가액(transferPrice)" };
const CAVEAT = "합계는 납세자가 다른 세액(양도소득세는 양도자 · 증여세 · 취득세는 수증자 · 취득자)을 더한 가족 합계다 — 주체별 소계(byPayer)를 함께 본다. 확인할 수 없는 셀이 있는 열은 비교에서 뺐다.";
/** part 노트 가운데 '비교의 한계'로 끌어올릴 문장 */
const LIMIT_RE = /계산하지 않았다|계산하지 않는다|반영하지 않/;

const CALCS = ["cgt", "gift", "acq", "none"];
const PAYERS: Payer[] = ["transferor", "donee", "acquirer", "heir", "donor"];
const NONE_TAXES = ["inheritance", "property_holding", "cgt_onerous_gift"];
const TAKE_FROM: Record<PartLink["take"], CalcKind[]> = { netProceeds: ["cgt"], payable: ["gift"], total: ["acq", "cgt"] };
const INTO_OF: Record<PartLink["into"], CalcKind[]> = { value: ["gift", "acq"], transferPrice: ["cgt"] };

type Found = Extract<PartResult, { status: "found" }>;
type RowKind = CalcKind | "inheritance" | "property_holding";
const ROW_KIND_ORDER: RowKind[] = ["cgt", "gift", "acq", "inheritance", "property_holding"];
const ROW_KIND_LABEL: Record<RowKind, string> = { ...CALC_LABEL, inheritance: "상속세", property_holding: "보유세(재산세 · 종합부동산세)" };
const isCalcKind = (k: string): k is CalcKind => k === "cgt" || k === "gift" || k === "acq";
/** 세액 행에서 part가 놓이는 세목(부담부증여의 양도 부분은 양도소득세 행) */
const kindOf = (p: Part): RowKind => (p.calc === "none" ? (p.tax === "cgt_onerous_gift" ? "cgt" : p.tax) : p.calc);
const shortLabel = (p: Part): string => (p.calc === "none" ? NONE_TAX_LABEL[p.tax] : CALC_SHORT[p.calc]);
const dedupe = (vs: VersionRef[]): VersionRef[] => {
  const seen = new Set<string>();
  return vs.filter((v) => {
    const k = `${v.law}|${v.article}|${v.effectiveDate}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

// ── 입력 검사(코드 검사만 — 세법 판단 없음) ──
function validate(input: CompareInput): CompareMiss | undefined {
  const bad = (message: string): CompareMiss => ({ status: "not_available", reason: "invalid_input", message });
  if (!input || typeof input !== "object" || !Array.isArray(input.scenarios)) return bad("scenarios 배열이 필요합니다.");
  const n = input.scenarios.length;
  if (n > 6) return { status: "not_available", reason: "too_many", message: `경우는 6개까지 견줍니다(받은 수: ${n}).` };
  if (n < 2) return bad(`경우는 둘 이상이어야 견줄 수 있습니다(받은 수: ${n}).`);
  const ids = new Set<string>();
  for (const [i, sc] of input.scenarios.entries()) {
    const at = `scenarios[${i}]`;
    if (!sc || typeof sc !== "object" || typeof sc.id !== "string" || !sc.id || typeof sc.label !== "string") return bad(`${at}: id · label이 필요합니다.`);
    if (ids.has(sc.id)) return bad(`${at}: id "${sc.id}"가 겹칩니다.`);
    ids.add(sc.id);
    if (!Array.isArray(sc.parts) || sc.parts.length < 1 || sc.parts.length > 4) return bad(`${at}(${sc.id}): parts는 1~4개여야 합니다(받은 수: ${Array.isArray(sc.parts) ? sc.parts.length : 0}).`);
    if (sc.assumptions !== undefined && (!Array.isArray(sc.assumptions) || sc.assumptions.some((a) => typeof a !== "string"))) return bad(`${at}(${sc.id}): assumptions는 문자열 배열이어야 합니다.`);
    for (const [j, p] of sc.parts.entries()) {
      const pat = `${at}(${sc.id}).parts[${j}]`;
      if (!p || typeof p !== "object" || !CALCS.includes(p.calc)) return bad(`${pat}: calc는 cgt · gift · acq · none 중 하나여야 합니다.`);
      if (!PAYERS.includes(p.payer)) return bad(`${pat}: payer는 ${PAYERS.join(" · ")} 중 하나여야 합니다.`);
      if (p.calc === "none") {
        if (!NONE_TAXES.includes(p.tax)) return bad(`${pat}: tax는 ${NONE_TAXES.join(" · ")} 중 하나여야 합니다.`);
        if (typeof p.note !== "string" || !p.note) return bad(`${pat}: 계산기 없는 세목은 note(무엇을 계산하지 않는지)가 필요합니다.`);
        continue;
      }
      if (!p.input || typeof p.input !== "object") return bad(`${pat}: input이 필요합니다.`);
      if (p.from === undefined) continue;
      const f = p.from;
      if (!f || typeof f !== "object" || !Number.isInteger(f.part)) return bad(`${pat}.from: part 번호(정수)가 필요합니다.`);
      if (!(f.take in TAKE_FROM) || !(f.into in INTO_OF)) return bad(`${pat}.from: take는 netProceeds · payable · total, into는 value · transferPrice 중 하나여야 합니다.`);
      if (f.part >= j) return { status: "not_available", reason: "cycle", message: `${pat}.from.part=${f.part}: 앞 번호(0~${j - 1})만 이어받을 수 있습니다 — 자기 자신이나 뒤 번호는 순환이 됩니다.` };
      if (f.part < 0) return bad(`${pat}.from.part=${f.part}: 0 이상이어야 합니다.`);
      const src = sc.parts[f.part];
      if (src.calc === "none") return bad(`${pat}.from: 계산기 없는 part(${f.part})에서는 이어받을 값이 없습니다.`);
      if (!TAKE_FROM[f.take].includes(src.calc)) return bad(`${pat}.from: take "${f.take}"는 ${TAKE_FROM[f.take].join(" · ")} part에서만 가져올 수 있습니다(앞 part는 ${src.calc}).`);
      if (!INTO_OF[f.into].includes(p.calc)) return bad(`${pat}.from: into "${f.into}"는 ${INTO_OF[f.into].join(" · ")} part에만 넣을 수 있습니다(이 part는 ${p.calc}).`);
    }
  }
  if (input.baseline !== undefined && !ids.has(input.baseline)) return bad(`baseline "${input.baseline}"이 scenarios의 id에 없습니다.`);
  return undefined;
}

// ── part 하나 돌리기 ──
type Calcs = Required<Pick<CompareDeps, "cgt" | "gift" | "acq">>;
type AnyInput = CgtInput | GiftInput | AcqInput;
type Internal = { result: PartResult; input?: AnyInput };

const dateOf = (p: Exclude<Part, { calc: "none" }>): string | undefined =>
  p.calc === "cgt" ? p.input.transferDate : p.calc === "gift" ? p.input.giftDate : p.input.acquisitionDate;

function rateLabelOf(calc: CalcKind, s: Record<string, unknown>): string {
  if (calc === "cgt") return typeof s.rateLabel === "string" ? s.rateLabel : "—";
  if (calc === "gift") {
    const rates = Array.isArray(s.brackets) ? (s.brackets as { rate?: unknown }[]).map((b) => b.rate).filter((r): r is number => typeof r === "number") : [];
    return rates.length ? `누진세율 ${rates.join(" · ")}%` : "누진세율";
  }
  const heavy = (h: unknown) => (typeof h === "string" && h !== "none" && h in ACQ_HEAVY_LABEL ? `(${ACQ_HEAVY_LABEL[h as AcqHeavy]})` : "");
  if (Array.isArray(s.parts) && s.parts.length > 1) return (s.parts as { label: string; rate: number; heavy: unknown }[]).map((x) => `${x.label} ${x.rate}%${heavy(x.heavy)}`).join(" · ");
  return `${String(s.rate)}%${heavy(s.heavy)}`;
}

async function runPart(p: Part, prev: Internal[], calc: Calcs): Promise<Internal> {
  if (p.calc === "none") {
    return { result: { calc: "none", payer: p.payer, status: "not_available", reason: "no_calculator", message: `계산기 없음(${NONE_TAX_LABEL[p.tax]}) — ${p.note}` } };
  }
  const asOf = normalizeDate(String(dateOf(p) ?? ""));
  const na = (reason: string, message: string, fields?: string[]): Internal => ({
    result: { calc: p.calc, payer: p.payer, ...(asOf && { asOf }), status: "not_available", reason, message, ...(fields && { fields }) },
    input: p.input,
  });
  let input: AnyInput = p.input;
  const linkNotes: string[] = [];
  if (p.from) {
    const src = prev[p.from.part];
    if (!src || src.result.status !== "found") {
      return na("upstream_not_available", `앞 part ${p.from.part + 1}이 확인할 수 없음이라 이어받을 값이 없다${src && src.result.status === "not_available" ? ` — (${src.result.reason}) ${src.result.message}` : ""}.`);
    }
    let value: number;
    let how: string;
    if (p.from.take === "netProceeds") {
      const tp = (src.input as CgtInput | undefined)?.transferPrice;
      if (typeof tp !== "number") return na("upstream_not_available", `앞 계산 ${p.from.part + 1}의 양도가액을 확인할 수 없어 양도세 차감 후 매각대금을 계산할 수 없습니다.`);
      value = tp - src.result.amount;
      how = `양도가액 ${won(tp)} − 세액 합계 ${won(src.result.amount)}`;
    } else {
      value = src.result.amount;
      how = `앞 part의 ${TAKE_LABEL[p.from.take]} ${won(value)}`;
    }
    input = { ...p.input, [p.from.into]: value } as AnyInput;
    linkNotes.push(`앞 part ${p.from.part + 1}(${CALC_SHORT[src.result.calc]})의 ${TAKE_LABEL[p.from.take]} ${won(value)}원을 ${INTO_LABEL[p.from.into]}으로 이어받았다(${how}).`);
  }
  let r: CgtResult | GiftResult | AcqResult;
  try {
    r = p.calc === "cgt" ? await calc.cgt(input as CgtInput) : p.calc === "gift" ? await calc.gift(input as GiftInput) : await calc.acq(input as AcqInput);
  } catch (e) {
    return { ...na("error", `계산기가 예외를 냈다 — ${e instanceof Error ? e.message : String(e)}`), input };
  }
  if (!r || typeof r !== "object" || (r.status !== "found" && r.status !== "not_available")) return { ...na("error", "계산기가 알 수 없는 모양의 결과를 돌려줬다."), input };
  if (r.status === "not_available") {
    return { result: { calc: p.calc, payer: p.payer, ...(asOf && { asOf }), status: "not_available", reason: r.reason, message: r.message, ...(r.fields && { fields: r.fields }) }, input };
  }
  const s = (r.summary ?? {}) as unknown as Record<string, unknown>;
  const amount = p.calc === "gift" ? s.payable : s.total;
  if (typeof amount !== "number" || !Number.isFinite(amount)) return { ...na("error", "계산기 결과에 세액 합계가 없다."), input };
  const amounts = Object.fromEntries(Object.entries(s).filter((e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1])));
  const versions = dedupe((r.cites ?? []).map((c) => ({ law: c.law, article: c.article, effectiveDate: c.effectiveDate, cite: c.cite, used: c.used })));
  return {
    result: {
      calc: p.calc, payer: p.payer, asOf: r.asOf || asOf || "", status: "found", amount, amounts, rateLabel: rateLabelOf(p.calc, s),
      ...(typeof s.deadline === "string" && { deadline: s.deadline }),
      versions, notes: [...linkNotes, ...(r.notes ?? [])], steps: r.steps,
    },
    input,
  };
}

// ── 열 ──
function makeColumn(sc: Scenario, parts: PartResult[]): CompareColumn {
  const byTax: Partial<Record<CalcKind, number | null>> = {};
  const byPayer: Partial<Record<Payer, number>> = {};
  const misses: CompareColumn["misses"] = [];
  const missing: string[] = [];
  let sum = 0;
  const versions: VersionRef[] = [];
  parts.forEach((r, j) => {
    const p = sc.parts[j];
    const kind = kindOf(p);
    if (r.status === "found") {
      sum += r.amount;
      byPayer[r.payer] = (byPayer[r.payer] ?? 0) + r.amount;
      if (isCalcKind(kind) && byTax[kind] !== null) byTax[kind] = (byTax[kind] ?? 0) + r.amount;
      versions.push(...r.versions);
    } else {
      misses.push({ part: j, calc: p.calc === "none" ? `none:${p.tax}` : p.calc, reason: r.reason, message: r.message });
      missing.push(`part ${j + 1} ${shortLabel(p)}`);
      if (isCalcKind(kind)) byTax[kind] = null;
    }
  });
  return {
    id: sc.id, label: sc.label, parts, byTax, byPayer,
    total: misses.length ? null : sum,
    partial: { sum, missing },
    versions: dedupe(versions),
    assumptions: [...(sc.assumptions ?? [])],
    misses,
  };
}

function buildMatrix(columns: CompareColumn[]): CompareFound["versionsMatrix"] {
  const keys = new Map<string, { law: string; article: string }>();
  for (const c of columns) for (const v of c.versions) keys.set(`${v.law}|${v.article}`, { law: v.law, article: v.article });
  const out: CompareFound["versionsMatrix"] = [];
  for (const { law, article } of keys.values()) {
    const byColumn: Record<string, string | null> = {};
    for (const c of columns) {
      const dates = [...new Set(c.versions.filter((v) => v.law === law && v.article === article).map((v) => v.effectiveDate))];
      byColumn[c.id] = dates.length ? dates.join(" · ") : null;
    }
    const values = Object.values(byColumn);
    const differs = new Set(values).size > 1;
    if (!differs) {
      out.push({ law, article, byColumn, differs });
      continue;
    }
    // 같은 기준일이면 같은 조문은 같은 시행본으로 풀리므로, 시행일이 서로 다르면 기준일이 다른 것이고 한쪽이 비어 있기만 하면 적용 조문이 다른 것이다
    const nonNull = new Set(values.filter((v): v is string => v !== null));
    out.push({ law, article, byColumn, differs, why: nonNull.size > 1 ? "기준일 다름" : "적용 조문 다름" });
  }
  return out;
}

// ── 행 ──
type Cell = CompareRow["cells"][number];
const cell = (text: string, amount?: number | null, na?: { reason: string }): Cell => ({ text, ...(amount !== undefined && { amount }), ...(na && { na }) });

function buildRows(input: CompareInput, columns: CompareColumn[], matrix: CompareFound["versionsMatrix"], diffs: CompareFound["diffs"]): CompareRow[] {
  const rows: CompareRow[] = [];
  const cols = columns.map((c, i) => ({ c, pairs: c.parts.map((r, j) => ({ r, p: input.scenarios[i].parts[j], j })) }));
  const push = (key: string, label: string, group: RowGroup, cells: Cell[]) => rows.push({ key, label, group, cells });
  const naReason = (r: PartResult) => (r.status === "not_available" ? r.reason : "");
  const naText = (r: PartResult) => (naReason(r) === "no_calculator" ? "확인할 수 없음(계산기 없음)" : `확인할 수 없음(${naReason(r)})`);

  // 기준일
  push("asOf", "기준일", "기준일", cols.map(({ pairs }) => {
    const dated = pairs.filter((x) => x.r.asOf);
    if (!dated.length) return null;
    const distinct = [...new Set(dated.map((x) => x.r.asOf!))];
    return cell(distinct.length === 1 ? distinct[0] : dated.map((x) => `${x.r.asOf}(${shortLabel(x.p)})`).join(" · "));
  }));

  // 주체
  push("payers", "납세자(주체)", "주체", cols.map(({ pairs }) => cell(pairs.map((x) => `${PAYER_LABEL[x.r.payer]} — ${shortLabel(x.p)}`).join(" · "))));
  for (const py of PAYERS.filter((py) => cols.some(({ pairs }) => pairs.some((x) => x.r.payer === py)))) {
    push(`payer:${py}`, `소계 · ${PAYER_LABEL[py]}`, "주체", cols.map(({ c, pairs }) => {
      const mine = pairs.filter((x) => x.r.payer === py);
      if (!mine.length) return null;
      const na = mine.find((x) => x.r.status !== "found");
      if (na) return cell(`확인할 수 없음(이 주체의 세액 중 빠진 것 있음)`, null, { reason: naReason(na.r) });
      return cell(won(c.byPayer[py] ?? 0), c.byPayer[py] ?? 0);
    }));
  }

  // 세액 — 세목마다 한 행: 금액 + 그 part의 시행본 수
  const kinds = ROW_KIND_ORDER.filter((k) => cols.some(({ pairs }) => pairs.some((x) => kindOf(x.p) === k)));
  for (const k of kinds) {
    push(`tax:${k}`, ROW_KIND_LABEL[k], "세액", cols.map(({ pairs }) => {
      const mine = pairs.filter((x) => kindOf(x.p) === k);
      if (!mine.length) return null;
      const na = mine.find((x) => x.r.status !== "found");
      if (na) return cell(naText(na.r), null, { reason: naReason(na.r) });
      const foundParts = mine.map((x) => x.r as Found);
      const sum = foundParts.reduce((s, r) => s + r.amount, 0);
      return cell(`${won(sum)} · 시행본 ${dedupe(foundParts.flatMap((r) => r.versions)).length}`, sum);
    }));
  }

  // 합계
  push("total", "가족 합계(납세자별 세액 합산)", "합계", cols.map(({ c }) => (c.total === null ? cell(`확인할 수 없음(${c.partial.missing.join(" · ")})`, null, { reason: "missing_part" }) : cell(won(c.total), c.total))));
  push("partial", "확인된 부분 합계", "합계", cols.map(({ c }) => cell(c.partial.missing.length ? `${won(c.partial.sum)} (빠진 것: ${c.partial.missing.join(" · ")})` : won(c.partial.sum), c.partial.sum)));
  const base = columns.find((c) => c.id === diffs.baseline)!;
  push("delta", `기준 열(${base.label}) 대비 차이`, "합계", cols.map(({ c }) => {
    if (c.id === base.id) return base.total === null ? cell("기준 열 — 확인할 수 없음", null, { reason: "baseline_missing" }) : cell("기준(0)", 0);
    if (base.total === null) return cell("기준 열을 확인할 수 없어 차이 없음", null, { reason: "baseline_missing" });
    if (c.total === null) return cell("비교에서 뺌(확인할 수 없는 셀)", null, { reason: "not_comparable" });
    return cell(signed(c.total - base.total), c.total - base.total);
  }));

  // 세율
  for (const k of (["cgt", "gift", "acq"] as CalcKind[]).filter((k) => kinds.includes(k))) {
    push(`rate:${k}`, `세율 · ${CALC_LABEL[k]}`, "세율", cols.map(({ pairs }) => {
      const mine = pairs.filter((x) => x.p.calc === k);
      if (!mine.length) return null;
      const na = mine.find((x) => x.r.status !== "found");
      if (na) return cell(naText(na.r), undefined, { reason: naReason(na.r) });
      return cell(mine.map((x) => (x.r as Found).rateLabel).join(" / "));
    }));
  }

  // 기한(계산기가 기한을 준 세목만)
  for (const k of (["cgt", "gift", "acq"] as CalcKind[]).filter((k) => cols.some(({ pairs }) => pairs.some((x) => x.p.calc === k && x.r.status === "found" && x.r.deadline)))) {
    push(`deadline:${k}`, `신고 · 납부 기한 · ${CALC_LABEL[k]}`, "기한", cols.map(({ pairs }) => {
      const d = [...new Set(pairs.filter((x) => x.p.calc === k && x.r.status === "found" && x.r.deadline).map((x) => (x.r as Found).deadline!))];
      return d.length ? cell(d.join(" · ")) : null;
    }));
  }

  // 시행본 — 열마다 쓴 조문 수, 그리고 열 사이에 다른 조문마다 한 행
  push("versions", "적용 시행본(조문 수)", "시행본", cols.map(({ c }) => cell(`${c.versions.length}개`)));
  for (const m of matrix.filter((x) => x.differs)) {
    push(`version:${m.law} ${m.article}`, `${m.law} ${m.article}${m.why ? `(${m.why})` : ""}`, "시행본", columns.map((c) => (m.byColumn[c.id] ? cell(`${m.byColumn[c.id]} 시행본`) : null)));
  }

  // 가정
  push("assumptions", "가정(입력)", "가정", cols.map(({ c }) => (c.assumptions.length ? cell(c.assumptions.join(" / ")) : null)));

  // 확인할 수 없음
  push("misses", "확인할 수 없음", "확인할 수 없음", cols.map(({ c }) => (c.misses.length ? cell(c.misses.map((m) => `(${m.reason}) ${m.message}`).join(" / ")) : null)));
  return rows;
}

function presetLimits(input: CompareInput): CompareFound["limits"] {
  if (!input.presetId) return [];
  const preset = PRESETS.find((p) => p.id === input.presetId);
  if (!preset) return [];
  try {
    const b = preset.build((input.shared ?? {}) as Record<string, unknown>);
    return "status" in b ? [] : b.limits.map((l) => ({ ...l, source: "preset" as const }));
  } catch {
    return [];
  }
}

const defaultSyncedAt = (): string => {
  try {
    return loadCorpus().syncedAt || "";
  } catch {
    return "";
  }
};

/** 경우별 비교. 실패는 예외가 아니라 not_available로 돌려주고, part 하나의 실패는 그 셀에만 남긴다. */
export async function compareScenarios(input: CompareInput, deps: CompareDeps = {}): Promise<CompareResult> {
  const bad = validate(input);
  if (bad) return bad;
  const calc: Calcs = { cgt: deps.cgt ?? calcCapitalGains, gift: deps.gift ?? calcGiftTax, acq: deps.acq ?? calcAcquisitionTax };

  const columns: CompareColumn[] = [];
  for (const sc of input.scenarios) {
    const done: Internal[] = [];
    for (const p of sc.parts) done.push(await runPart(p, done, calc));
    columns.push(makeColumn(sc, done.map((x) => x.result)));
  }

  const versionsMatrix = buildMatrix(columns);
  const dates = columns.flatMap((c) => c.parts.map((r) => r.asOf)).filter((d): d is string => !!d).sort();
  const asOfSpan = dates.length ? { min: dates[0], max: dates[dates.length - 1], mixed: dates[0] !== dates[dates.length - 1] } : { min: "", max: "", mixed: false };

  const baseline = input.baseline ?? columns[0].id;
  const base = columns.find((c) => c.id === baseline)!;
  const deltas: Record<string, number> = {};
  if (base.total !== null) for (const c of columns) if (c.id !== baseline && c.total !== null) deltas[c.id] = c.total - base.total;
  const diffs: CompareFound["diffs"] = { baseline, comparable: columns.filter((c) => c.total !== null).map((c) => c.id), deltas, caveat: CAVEAT };

  const limits: CompareFound["limits"] = [];
  const seen = new Set<string>();
  const lift = (text: string, part: [string, number]) => {
    if (!LIMIT_RE.test(text) || seen.has(text)) return;
    seen.add(text);
    limits.push({ text, source: "part", part });
  };
  columns.forEach((c, i) =>
    c.parts.forEach((r, j) => {
      const p = input.scenarios[i].parts[j];
      if (p.calc === "none") lift(p.note, [c.id, j]);
      else if (r.status === "found") for (const n of r.notes) lift(n, [c.id, j]);
    }),
  );
  for (const l of presetLimits(input)) if (!seen.has(l.text)) { seen.add(l.text); limits.push(l); }

  const rows = buildRows(input, columns, versionsMatrix, diffs);
  const meta = { syncedAt: deps.syncedAt ? deps.syncedAt() : defaultSyncedAt(), calcVersion: CALC_VERSION, compareVersion: COMPARE_VERSION, computedAt: deps.now ? deps.now() : new Date().toISOString() };
  return { status: "found", input, columns, rows, versionsMatrix, asOfSpan, diffs, limits, meta };
}

/** 비교표를 markdown으로 — 행 그룹 전부(기준일 → 주체 → 세액 → 합계 → 세율 → 기한 → 시행본 → 가정 → 확인할 수 없음) + 차이 + 한계 */
export function compareMarkdown(r: CompareFound): string {
  const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const label = (id: string) => r.columns.find((c) => c.id === id)?.label ?? id;
  const lines: string[] = [];
  lines.push(`# ${r.input.title ?? "경우별 비교표"}`, "");
  lines.push(`기준일 ${r.asOfSpan.min || "—"}${r.asOfSpan.mixed ? ` ~ ${r.asOfSpan.max}(열마다 다름)` : ""} · 코퍼스 동기화 ${r.meta.syncedAt || "—"} · 계산기 ${r.meta.calcVersion} · 비교표 ${r.meta.compareVersion} · 계산 ${r.meta.computedAt}`, "");
  lines.push(`| 항목 | ${r.columns.map((c) => esc(c.label)).join(" | ")} |`);
  lines.push(`|---|${r.columns.map(() => "---").join("|")}|`);
  let group: RowGroup | undefined;
  for (const row of r.rows) {
    if (row.group !== group) {
      group = row.group;
      lines.push(`| **${group}** |${r.columns.map(() => " ").join("|")}|`);
    }
    lines.push(`| ${esc(row.label)} | ${row.cells.map((c) => (c ? esc(c.text) : "—")).join(" | ")} |`);
  }
  lines.push("", "## 차이(숫자만)");
  const d = Object.entries(r.diffs.deltas);
  lines.push(`기준 열 ${label(r.diffs.baseline)} 대비: ${d.length ? d.map(([id, v]) => `${label(id)} ${signed(v)}원`).join(" · ") : "견줄 열 없음"}`);
  lines.push(r.diffs.caveat, "", "## 비교의 한계");
  for (const l of r.limits) lines.push(`- ${l.source === "preset" ? "(프리셋)" : `(${l.part ? `${label(l.part[0])} · part ${l.part[1] + 1}` : "part"})`} ${l.text}`);
  if (!r.limits.length) lines.push("- (적힌 한계 없음)");
  return lines.join("\n");
}
