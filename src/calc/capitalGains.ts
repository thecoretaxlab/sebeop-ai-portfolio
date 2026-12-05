// 양도소득세 계산기 — 부동산(주택 · 토지 · 건물) · 조합원입주권 · 분양권.
//
// 원칙(CLAUDE.md 1 · 2 · 8): 세액은 코드가 계산하고 모델은 옮겨 적는다. 세율표(소득세법 제55조제1항) · 장기보유특별공제표(제95조제2항) ·
// 기본공제(제103조) · 고가주택 기준(제89조제1항제3호 · 시행령 제156조) · 환산취득가액 · 개산공제 · 입주권 산식(시행령)은
// 양도일(기준일) 시행본 원문에서 읽는다 — 상수를 기억하지 않는다. 표를 읽지 못하거나 시행본이 없으면 추정하지 않고 "확인할 수 없음".
// 조문 밖의 숫자(단기 세율 · 중과 가산율처럼 줄글에 적힌 것)는 기간표로 두되, 그 시행본 원문에 그 숫자가 있는지 확인(probe)하고 없으면 멈춘다.
//
// 판단(1세대1주택 여부 · 조정대상지역 중과 대상 여부 · 비사업용 토지 여부 · 거주기간)은 입력값이다 — 세무사 · 질문 모드가 조문 · 선례로 정하고, 여기서는 계산만 한다.
// 계산하지 않는 것: 감면 · 농어촌특별세 · 가산세 · 분할납부 · 예정신고 세액공제, 청산금을 받은 입주권, 상속 · 증여 특례 기산일(입력한 취득일을 그대로 쓴다).
import { normalizeDate } from "../corpus/corpus.ts";
import { getArticle } from "../corpus/lookup.ts";
import { booleanInput, invalidBooleanFields, numberInput } from "./input.ts";
import { parseBoxTable } from "../search/text.ts";

export type AssetKind = "house" | "membership" | "presale" | "land";

export interface CgtInput {
  /** house 주택(딸린 토지 포함) · membership 조합원입주권(원조합원) · presale 분양권 · land 토지 · 건물 */
  asset: AssetKind;
  /** 양도일 = 기준일 */
  transferDate: string;
  /** 취득일(입주권은 종전 주택 · 토지의 취득일) */
  acquisitionDate: string;
  transferPrice: number;
  /** 실지 취득가액. 없으면 converted(환산취득가액)가 있어야 한다 */
  acquisitionPrice?: number;
  /** 환산취득가액: 취득 당시 · 양도 당시 기준시가 */
  converted?: { standardAtAcquisition: number; standardAtTransfer: number };
  /** 자본적지출 + 양도비(실지). 환산취득가액이면 무시하고 개산공제를 쓴다 */
  expenses?: number;
  /** 거주기간(년) — 1세대1주택 표 2용 */
  residenceYears?: number;
  /** 1세대1주택 비과세 대상(판단은 입력자) */
  oneHouse?: boolean;
  /** 조정대상지역 중과 대상: 1세대 2주택(two) · 3주택 이상(three) — 유예 · 제외 판단은 입력자 */
  heavy?: "none" | "two" | "three";
  nonBusinessLand?: boolean;
  unregistered?: boolean;
  /** 같은 해에 양도소득 기본공제를 이미 썼으면 true */
  basicDeductionUsed?: boolean;
  /** 조합원입주권(청산금을 납부한 경우): 관리처분계획인가일 · 종전자산 평가액(권리가액) · 납부한 청산금(분담금) · 인가 후 양도비 */
  membership?: { approvalDate: string; valuation: number; paidIn: number; postExpenses?: number };
}

export interface CgtStep {
  key: string;
  label: string;
  amount: number;
  /** 식 — 숫자는 원 단위 */
  formula: string;
  /** 근거(법령명 조문(시행본)) */
  cite?: string;
}

export interface CgtCite {
  law: string;
  article: string;
  /** 그 시행본의 시행일 YYYY-MM-DD */
  effectiveDate: string;
  /** "소득세법 제55조제1항(2023-01-01 시행본)" */
  cite: string;
  /** 무엇에 썼는가 */
  used: string;
}

export interface Bracket {
  upTo: number;
  rate: number;
}

export interface CgtFound {
  status: "found";
  asOf: string;
  input: CgtInput;
  steps: CgtStep[];
  summary: {
    holdingYears: number;
    gain: number;
    taxableGain: number;
    ltDeduction: number;
    income: number;
    basicDeduction: number;
    taxBase: number;
    rateLabel: string;
    tax: number;
    localTax: number;
    total: number;
    exempt: boolean;
    brackets: Bracket[];
  };
  cites: CgtCite[];
  /** 계산에 쓴 가정 · 계산하지 않은 것(사실만) */
  notes: string[];
}

export interface CgtMiss {
  status: "not_available";
  reason: "invalid_input" | "unsupported_period" | "unsupported_case" | "article_missing" | "table_unreadable" | "text_mismatch";
  message: string;
  /** invalid_input일 때 빠지거나 틀린 입력 칸 이름(이용 기록 집계용) */
  fields?: string[];
}

export type CgtResult = CgtFound | CgtMiss;

// ── 숫자 읽기 ────────────────────────────────────────────────────

/** "1,400만원" · "1천200만원" · "1억5천만원" · "3억원" → 원. 못 읽으면 undefined */
export function parseKoreanWon(s: string): number | undefined {
  const m = s.replace(/,/g, "").replace(/\s+/g, "").match(/^(?:(\d+)억)?([\d천백]*만)?(\d+)?원$/);
  if (!m) return undefined;
  const [, eok, manPart, rest] = m;
  if (!eok && !manPart && !rest) return undefined;
  let total = eok ? Number(eok) * 100_000_000 : 0;
  if (manPart) {
    const mm = manPart.slice(0, -1).match(/^(?:(\d+)천)?(?:(\d+)백)?(\d+)?$/);
    if (!mm) return undefined;
    const [, cheon, baek, digits] = mm;
    if (!cheon && !baek && !digits) return undefined;
    total += ((cheon ? Number(cheon) * 1000 : 0) + (baek ? Number(baek) * 100 : 0) + (digits ? Number(digits) : 0)) * 10_000;
  }
  if (rest) total += Number(rest);
  return total;
}

const PERCENT = /(\d+(?:\.\d+)?)\s*퍼센트|100분의\s*(\d+(?:\.\d+)?)/;
const percentOf = (s: string): number | undefined => {
  const m = s.match(PERCENT);
  return m ? Number(m[1] ?? m[2]) : undefined;
};

const stripImg = (t: string) => t.replace(/<img[^>]*>/g, "").replace(/<\/img>/g, "");
const BOX = /┌[\s\S]*?┘/g;

/** 날짜 문자열(YYYY-MM-DD) 비교용 */
const ymdOf = (y: string, m: string, d: string) => `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;

/**
 * 세율표(소득세법 제55조제1항 모양: 과세표준 구간 | 세율) → 구간. 표가 둘 이상이면 앞 글의 기간("YYYY년 M월 D일부터 … 까지" · "이후")으로 기준일이 든 표를 고른다.
 * 마지막 행은 "초과"로 끝나야(열린 구간) 하고 구간 · 세율은 증가해야 한다. 아니면 undefined.
 */
export function parseRateTable(text: string, asOf: string): { brackets: Bracket[] } | undefined {
  const t = stripImg(text);
  const tables: { start: number; box: string }[] = [];
  for (const m of t.matchAll(BOX)) tables.push({ start: m.index!, box: m[0] });
  if (!tables.length) return undefined;
  let box: string | undefined;
  if (tables.length === 1) box = tables[0].box;
  else {
    const hits: string[] = [];
    let prevEnd = 0;
    for (const tb of tables) {
      const before = t.slice(prevEnd, tb.start);
      prevEnd = tb.start + tb.box.length;
      const range = before.match(/(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일부터\s*(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일까지/);
      const after = before.match(/(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일\s*이후/);
      if (range) {
        if (asOf >= ymdOf(range[1], range[2], range[3]) && asOf <= ymdOf(range[4], range[5], range[6])) hits.push(tb.box);
      } else if (after) {
        if (asOf >= ymdOf(after[1], after[2], after[3])) hits.push(tb.box);
      }
    }
    if (hits.length !== 1) return undefined;
    box = hits[0];
  }
  const brackets: Bracket[] = [];
  let closed = false;
  for (const row of parseBoxTable(box)) {
    if (row.length < 2) continue;
    const [c0, c1] = row;
    const rate = percentOf(c1);
    if (rate === undefined) continue;
    const upper = c0.match(/([\d,억천백만]+원)\s*이하/);
    if (upper) {
      const upTo = parseKoreanWon(upper[1]);
      if (upTo === undefined) return undefined;
      brackets.push({ upTo, rate });
    } else if (/초과/.test(c0)) {
      brackets.push({ upTo: Infinity, rate });
      closed = true;
    }
  }
  if (!closed || brackets.length < 2) return undefined;
  for (let i = 1; i < brackets.length; i++) if (!(brackets[i].upTo > brackets[i - 1].upTo) || !(brackets[i].rate > brackets[i - 1].rate)) return undefined;
  return { brackets };
}

export interface YearRate {
  minYears: number;
  rate: number;
}

/** 장기보유특별공제표(제95조제2항): 표 1(보유기간) · 표 2(1세대1주택: 보유 · 거주). 옛 표 2는 보유기간 칸만 있다. */
export function parseDeductionTables(text: string): { table1: YearRate[]; table2?: { hold: YearRate[]; reside: YearRate[] } } | undefined {
  // 시행본마다 모양이 다르다: 표 1 · 표 2가 따로 그려진 것(2010 · 2024), 두 표가 나란히 한 상자에 그려져 칸이 "3년 이상 4년 미만 3년 이상 4년 미만" /
  // "100분의 10 100분의 24"처럼 합쳐 읽히는 것(2014), 표 2에 보유 · 거주 네 칸과 안쪽 경계선이 있는 것(2021~). "표 1" 글자는 본문에도 나오므로 위치로 쓰지 않는다.
  const boxes: string[] = stripImg(text).match(BOX) ?? [];
  if (!boxes.length) return undefined;
  const columns = (box: string): YearRate[][] => {
    const cols: YearRate[][] = [];
    for (const row of parseBoxTable(box)) {
      for (let i = 0; i + 1 < row.length; i += 2) {
        const periods = [...row[i].matchAll(/(\d+)년\s*이상/g)].map((m) => Number(m[1]));
        const rates = [...row[i + 1].matchAll(/(\d+(?:\.\d+)?)\s*퍼센트|100분의\s*(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1] ?? m[2]));
        // 한 칸에 표 둘이 겹쳐 읽히면(2014) 순서대로 다음 열로. 거주 칸의 "(보유기간 3년 이상에 한정함)"은 공제율이 없어 짝이 되지 않는다.
        for (let k = 0; k < Math.min(periods.length, rates.length); k++) (cols[i / 2 + k] ??= []).push({ minYears: periods[k], rate: rates[k] });
      }
    }
    return cols;
  };
  const ok = (list: YearRate[] | undefined) => !!list && list.length >= 2 && list.every((e, i) => i === 0 || (e.minYears > list[i - 1].minYears && e.rate > list[i - 1].rate));
  const first = columns(boxes[0]);
  if (!ok(first[0])) return undefined;
  const out: { table1: YearRate[]; table2?: { hold: YearRate[]; reside: YearRate[] } } = { table1: first[0] };
  const second = boxes.length >= 2 ? columns(boxes[1]) : first.slice(1);
  if (second.length) {
    if (!ok(second[0])) return undefined;
    if (second[1] && !ok(second[1])) return undefined;
    out.table2 = { hold: second[0], reside: second[1] ?? [] };
  }
  return out;
}

const rateFor = (list: YearRate[], years: number): number => list.filter((e) => e.minYears <= years).reduce((r, e) => Math.max(r, e.rate), 0);

/** 취득일부터 양도일까지 만 몇 년(같은 월 · 일이면 그 해를 채운 것). to < from이면 음수 */
export function yearsBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  let y = ty - fy;
  if (tm < fm || (tm === fm && td < fd)) y--;
  return y;
}

/** 누진세율 산출세액(원 미만 절사). extra는 구간마다 더하는 %p(중과 · 비사업용 토지) */
export function progressiveTax(base: number, brackets: Bracket[], extra = 0): number {
  if (base <= 0) return 0;
  let tax = 0;
  let prev = 0;
  for (const b of brackets) {
    const upper = Math.min(base, b.upTo);
    if (upper > prev) tax += (upper - prev) * ((b.rate + extra) / 100);
    prev = b.upTo;
    if (base <= b.upTo) break;
  }
  return Math.floor(tax);
}

// ── 조문 밖 숫자(줄글)의 기간표 — 시행본 원문에서 그 숫자를 확인(probe)한 뒤에만 쓴다 ─────────────

interface ShortTerm {
  from: string;
  /** 보유 1년 미만 · 1년 이상 2년 미만 세율(%). undefined면 기본세율 */
  house: { lt1: number; lt2?: number };
  land: { lt1: number; lt2: number };
  /** 분양권: 1년 미만 · 그 외 단일세율. 없으면 미지원 */
  presale?: { lt1: number; other: number };
  probes: string[];
}
const SHORT_TERM: ShortTerm[] = [
  { from: "2021-06-01", house: { lt1: 70, lt2: 60 }, land: { lt1: 50, lt2: 40 }, presale: { lt1: 70, other: 60 }, probes: ["100분의 70", "100분의 60", "100분의 50", "100분의 40"] },
  { from: "2014-01-01", house: { lt1: 40 }, land: { lt1: 50, lt2: 40 }, probes: ["100분의 50", "100분의 40"] },
  { from: "2010-01-01", house: { lt1: 50, lt2: 40 }, land: { lt1: 50, lt2: 40 }, probes: ["100분의 50", "100분의 40"] },
];
interface Heavy {
  from: string;
  two: number;
  three: number;
  /** 이 보유기간 미만이면 단기 세율과 견주어 큰 세액 */
  compareBelowYears: number;
  probe: string;
}
const HEAVY: Heavy[] = [
  { from: "2021-06-01", two: 20, three: 30, compareBelowYears: 2, probe: "100분의 20(제3호 및 제4호의 경우 100분의 30)" },
  { from: "2018-04-01", two: 10, three: 20, compareBelowYears: 1, probe: "100분의 10(제3호 및 제4호의 경우 100분의 20)" },
];
const SUPPORT_FROM = "2010-01-01";
const NON_BUSINESS_FROM = "2016-01-01";

/** 질문 모드 도구(snake_case · null 허용) 입력 → CgtInput */
export function cgtInputFromTool(t: Record<string, any>): CgtInput {
  const n = numberInput;
  const sa = n(t.standard_at_acquisition);
  const st = n(t.standard_at_transfer);
  const hasMembership = t.approval_date || t.valuation !== null && t.valuation !== undefined;
  return {
    asset: t.asset,
    transferDate: String(t.transfer_date ?? ""),
    acquisitionDate: String(t.acquisition_date ?? ""),
    transferPrice: n(t.transfer_price) as number,
    acquisitionPrice: n(t.acquisition_price),
    ...(sa !== undefined && st !== undefined && { converted: { standardAtAcquisition: sa, standardAtTransfer: st } }),
    expenses: n(t.expenses),
    residenceYears: n(t.residence_years),
    oneHouse: booleanInput(t.one_house),
    heavy: t.heavy ?? "none",
    nonBusinessLand: booleanInput(t.non_business_land),
    unregistered: booleanInput(t.unregistered),
    basicDeductionUsed: booleanInput(t.basic_deduction_used),
    ...(hasMembership && { membership: { approvalDate: String(t.approval_date ?? ""), valuation: n(t.valuation) as number, paidIn: n(t.paid_in) as number, postExpenses: n(t.post_expenses) } }),
  };
}

const won = (n: number) => Math.round(n).toLocaleString("ko-KR");
const dash = (yyyymmdd: string) => `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`;

type Art = { text: string; effectiveDate: string; cite: string; law: string; article: string };

/** 양도소득세 계산. 실패는 예외가 아니라 not_available로 돌려준다. */
export async function calcCapitalGains(input: CgtInput): Promise<CgtResult> {
  const miss = (reason: CgtMiss["reason"], message: string): CgtMiss => ({ status: "not_available", reason, message });

  // ── 입력 검사 ──
  const badFlags = invalidBooleanFields(input, ["oneHouse", "nonBusinessLand", "unregistered", "basicDeductionUsed"]);
  if (badFlags.length) return miss("invalid_input", `참거짓 값이 잘못되었습니다: ${badFlags.join(" · ")}`);
  if (input.heavy !== undefined && !["none", "two", "three"].includes(input.heavy)) return miss("invalid_input", "다주택 중과는 none · two · three 중 하나여야 합니다.");
  if (input.oneHouse && (input.asset !== "house" || input.unregistered || (input.heavy && input.heavy !== "none"))) return miss("invalid_input", "1세대 1주택 비과세는 주택에만 적용합니다. 미등기양도자산·다주택 중과와 동시에 선택할 수 없습니다. 입주권 비과세는 별도 요건 검토가 필요합니다.");
  const asOf = normalizeDate(input.transferDate ?? "");
  const acq = normalizeDate(input.acquisitionDate ?? "");
  if (!asOf) return miss("invalid_input", `양도일 "${input.transferDate}"을 날짜로 읽지 못했습니다. YYYY-MM-DD로 적어 주세요.`);
  if (!acq) return miss("invalid_input", `취득일 "${input.acquisitionDate}"을 날짜로 읽지 못했습니다.`);
  if (acq > asOf) return miss("invalid_input", `취득일(${acq})이 양도일(${asOf})보다 뒤입니다.`);
  if (!["house", "membership", "presale", "land"].includes(input.asset)) return miss("invalid_input", `자산 종류 "${input.asset}"은 house · membership · presale · land 중 하나여야 합니다.`);
  const nums: [string, number | undefined][] = [
    ["양도가액", input.transferPrice], ["취득가액", input.acquisitionPrice], ["필요경비", input.expenses],
    ["취득 당시 기준시가", input.converted?.standardAtAcquisition], ["양도 당시 기준시가", input.converted?.standardAtTransfer],
    ["거주기간", input.residenceYears], ["종전자산 평가액", input.membership?.valuation], ["납부 청산금", input.membership?.paidIn], ["인가 후 양도비", input.membership?.postExpenses],
  ];
  for (const [label, v] of nums) if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) return miss("invalid_input", `${label}은 0 이상의 숫자여야 합니다(받은 값: ${String(v)}).`);
  if (typeof input.transferPrice !== "number") return miss("invalid_input", "양도가액이 없습니다.");
  const converted = input.converted && input.acquisitionPrice === undefined;
  if (input.acquisitionPrice === undefined && !input.converted) return miss("invalid_input", "실지 취득가액이 없으면 환산취득가액용 기준시가(취득 당시 · 양도 당시)를 주어야 합니다.");
  if (converted && !(input.converted!.standardAtTransfer > 0)) return miss("invalid_input", "양도 당시 기준시가는 0보다 커야 환산할 수 있습니다.");
  if (input.asset === "membership") {
    const m = input.membership;
    const ad = m ? normalizeDate(m.approvalDate ?? "") : undefined;
    if (!m || !ad || typeof m.valuation !== "number" || typeof m.paidIn !== "number") return miss("invalid_input", "조합원입주권은 관리처분계획인가일 · 종전자산 평가액 · 납부한 청산금(분담금)이 있어야 합니다(청산금을 받은 경우는 아직 계산하지 않습니다).");
    if (ad < acq || ad > asOf) return miss("invalid_input", `관리처분계획인가일(${ad})은 취득일과 양도일 사이여야 합니다.`);
  }
  if (asOf < SUPPORT_FROM) return miss("unsupported_period", `${SUPPORT_FROM} 전 양도는 계산기가 지원하지 않습니다(그때의 세율 · 공제 체계는 따로 확인).`);
  const heavy = input.heavy && input.heavy !== "none" ? input.heavy : undefined;
  const heavyRule = heavy ? HEAVY.find((h) => asOf >= h.from) : undefined;
  if (heavy && !heavyRule) return miss("unsupported_case", "2018.4.1. 전 양도의 다주택 중과는 계산하지 않습니다(당시 제104조제1항의 중과 · 유예 부칙을 따로 확인).");
  const shortRule = SHORT_TERM.find((s) => asOf >= s.from)!;
  if (input.asset === "presale" && !shortRule.presale) return miss("unsupported_case", "2021.6.1. 전 분양권 양도는 계산하지 않습니다(조정대상지역 분양권 세율 · 보유기간 구분을 따로 확인).");
  if (input.nonBusinessLand && asOf < NON_BUSINESS_FROM) return miss("unsupported_case", `${NON_BUSINESS_FROM} 전 비사업용 토지 양도는 계산하지 않습니다(세율 적용 유예 부칙을 따로 확인).`);
  if (input.nonBusinessLand && input.asset !== "land") return miss("invalid_input", "비사업용 토지는 자산 종류가 land일 때만 적용합니다.");

  // ── 조문 읽기(양도일 시행본) ──
  const cites: CgtCite[] = [];
  const art = async (law: string, article: string, used: string): Promise<Art | CgtMiss> => {
    const r = await getArticle(law, article, asOf);
    if (r.status !== "found") return miss("article_missing", `${law} ${article}(기준일 ${asOf})을 확인할 수 없습니다 — ${r.message}`);
    const effectiveDate = dash(r.version.effectiveDate);
    const cite = `${law} ${article}(${effectiveDate} 시행본)`;
    cites.push({ law, article, effectiveDate, cite, used });
    return { text: r.focus?.text ?? r.text, effectiveDate, cite, law, article };
  };
  const isMiss = (x: unknown): x is CgtMiss => !!x && typeof x === "object" && (x as any).status === "not_available";
  const probe = (a: Art, needles: string[]): CgtMiss | undefined => {
    const plain = stripImg(a.text).replace(/\s+/g, "");
    const missing = needles.filter((n) => !plain.includes(n.replace(/\s+/g, "")));
    return missing.length ? miss("text_mismatch", `${a.cite} 원문에서 "${missing[0]}"을 찾지 못해 기간표의 숫자를 쓸 수 없습니다 — 개정됐을 수 있으니 조문을 확인하고 계산기 기간표를 고쳐야 합니다.`) : undefined;
  };

  const a55 = await art("소득세법", "제55조제1항", "기본세율표");
  if (isMiss(a55)) return a55;
  const rate = parseRateTable(a55.text, asOf);
  if (!rate) return miss("table_unreadable", `${a55.cite}의 세율표를 읽지 못했습니다(표 모양이 달라졌을 수 있음).`);
  const a104 = await art("소득세법", "제104조제1항", "세율 적용(단기 · 분양권 · 비사업용 · 미등기, 둘 이상이면 큰 세액)");
  if (isMiss(a104)) return a104;
  const p104 = probe(a104, shortRule.probes);
  if (p104) return p104;
  const a95 = await art("소득세법", "제95조제2항", "장기보유특별공제 표 1 · 표 2");
  if (isMiss(a95)) return a95;
  const ded = parseDeductionTables(a95.text);
  if (!ded) return miss("table_unreadable", `${a95.cite}의 장기보유특별공제표를 읽지 못했습니다.`);
  // 보유기간 조문은 번호가 옮겨 다닌 적이 있어 못 찾으면 근거 없이 센다(계산은 같다)
  const a95_4raw = await art("소득세법", "제95조제4항", "보유기간 = 취득일부터 양도일까지");
  const a95_4 = isMiss(a95_4raw) ? undefined : a95_4raw;
  const a103 = await art("소득세법", "제103조제1항", "양도소득 기본공제");
  if (isMiss(a103)) return a103;
  const basicM = stripImg(a103.text).match(/연\s*([\d,억천백만]+원)/);
  const basicAmount = basicM ? parseKoreanWon(basicM[1]) : undefined;
  if (basicAmount === undefined) return miss("table_unreadable", `${a103.cite}에서 기본공제 금액을 읽지 못했습니다.`);
  // 개인지방소득세 양도소득분(소득세의 10%). 2014년 독립세 전환 전 시행본에는 이 조문이 없다 — 그때는 조문 없이 10%로 계산하고 그 사실을 적는다
  const aLocalRaw = await art("지방세법", "제103조의3제1항", "양도소득에 대한 개인지방소득세(양도소득세의 10%)");
  const aLocal = isMiss(aLocalRaw) ? undefined : aLocalRaw;
  if (aLocal) {
    const pLocal = probe(aLocal, ["1천분의"]);
    if (pLocal) return pLocal;
  }

  let a104_7: Art | undefined;
  if (heavy) {
    const a = await art("소득세법", "제104조제7항", "조정대상지역 다주택 중과 가산율");
    if (isMiss(a)) return a;
    const p = probe(a, [heavyRule!.probe]);
    if (p) return p;
    a104_7 = a;
  }
  let a104_10: Art | undefined;
  if (input.unregistered) {
    const a = await art("소득세법", "제104조제1항제10호", "미등기양도자산 세율");
    if (isMiss(a)) return a;
    const p = probe(a, ["100분의 70"]);
    if (p) return p;
    a104_10 = a;
  }
  let a104_8: Art | undefined;
  if (input.nonBusinessLand) {
    const a = await art("소득세법", "제104조제1항제8호", "비사업용 토지 세율(기본세율 + 10%p)");
    if (isMiss(a)) return a;
    a104_8 = a;
  }
  let threshold: number | undefined;
  let aThreshold: Art | undefined;
  let a160: Art | undefined;
  let a159_4: Art | undefined;
  if (input.oneHouse) {
    const a89 = await art("소득세법", "제89조제1항제3호", "1세대1주택 비과세 · 고가주택 기준");
    if (isMiss(a89)) return a89;
    let m = stripImg(a89.text).match(/([\d,억천백만]+원)을\s*초과/);
    aThreshold = a89;
    if (!m) {
      const a156 = await art("소득세법 시행령", "제156조제1항", "고가주택 기준");
      if (isMiss(a156)) return a156;
      m = stripImg(a156.text).match(/([\d,억천백만]+원)을\s*초과/);
      aThreshold = a156;
    }
    threshold = m ? parseKoreanWon(m[1]) : undefined;
    if (threshold === undefined) return miss("table_unreadable", "고가주택 기준 금액을 조문에서 읽지 못했습니다.");
    const a = await art("소득세법 시행령", "제160조제1항", "고가주택 양도차익 · 장기보유특별공제 안분");
    if (isMiss(a)) return a;
    a160 = a;
    if (input.asset === "house") {
      const b = await art("소득세법 시행령", "제159조의4", "표 2 적용 요건(보유기간 중 거주기간)");
      if (isMiss(b)) return b;
      a159_4 = b;
    }
  }
  let a176: Art | undefined;
  let a163: Art | undefined;
  if (converted) {
    const a = await art("소득세법 시행령", "제176조의2제2항", "환산취득가액 산식");
    if (isMiss(a)) return a;
    a176 = a;
    const b = await art("소득세법 시행령", "제163조제6항", "필요경비 개산공제");
    if (isMiss(b)) return b;
    const p = probe(b, ["3／100"]);
    if (p) return p;
    a163 = b;
  }
  let a166: Art | undefined;
  let a166_5: Art | undefined;
  if (input.asset === "membership") {
    const a = await art("소득세법 시행령", "제166조제1항", "조합원입주권 양도차익(관리처분 전 · 후)");
    if (isMiss(a)) return a;
    a166 = a;
    const b = await art("소득세법 시행령", "제166조제5항", "입주권 장기보유특별공제의 보유기간(취득일~인가일)");
    if (isMiss(b)) return b;
    a166_5 = b;
  }

  // ── 계산 ──
  const steps: CgtStep[] = [];
  const notes: string[] = [];
  const push = (key: string, label: string, amount: number, formula: string, cite?: string) => steps.push({ key, label, amount, formula, cite });
  const years = yearsBetween(acq, asOf);
  push("holding", "보유기간(만)", years, `${acq} ~ ${asOf} → ${years}년`, a95_4?.cite);

  // 취득가액 · 필요경비
  let acquisitionCost: number;
  let expenses: number;
  if (converted) {
    const { standardAtAcquisition: sa, standardAtTransfer: st } = input.converted!;
    const base = input.asset === "membership" ? input.membership!.valuation : input.transferPrice;
    acquisitionCost = Math.floor((base * sa) / st);
    push("acquisitionCost", "환산취득가액", acquisitionCost, `${won(base)} × ${won(sa)} ÷ ${won(st)}`, a176!.cite);
    const pct = input.unregistered ? 0.3 : 3;
    expenses = Math.floor((sa * pct) / 100);
    push("expenses", "필요경비(개산공제)", expenses, `취득 당시 기준시가 ${won(sa)} × ${pct}%`, a163!.cite);
    notes.push("환산취득가액을 쓰면 실제 지출한 자본적지출 · 양도비 대신 개산공제만 공제한다(입력한 필요경비는 쓰지 않았다).");
  } else {
    acquisitionCost = input.acquisitionPrice!;
    push("acquisitionCost", "취득가액(실지)", acquisitionCost, won(acquisitionCost));
    expenses = input.expenses ?? 0;
    push("expenses", "필요경비(자본적지출 · 양도비)", expenses, won(expenses));
  }

  // 양도차익
  let gain: number;
  let gainBefore = 0;
  let gainAfter = 0;
  let ltYears = years;
  if (input.asset === "membership") {
    const m = input.membership!;
    gainBefore = m.valuation - acquisitionCost - expenses;
    gainAfter = input.transferPrice - (m.valuation + m.paidIn) - (m.postExpenses ?? 0);
    push("gainBefore", "관리처분계획인가 전 양도차익", gainBefore, `종전자산 평가액 ${won(m.valuation)} − 취득가액 ${won(acquisitionCost)} − 필요경비 ${won(expenses)}`, a166!.cite);
    push("gainAfter", "관리처분계획인가 후 양도차익", gainAfter, `양도가액 ${won(input.transferPrice)} − (평가액 ${won(m.valuation)} + 납부 청산금 ${won(m.paidIn)}) − 양도비 ${won(m.postExpenses ?? 0)}`, a166!.cite);
    gain = gainBefore + gainAfter;
    push("gain", "양도차익(합계)", gain, `${won(gainBefore)} + ${won(gainAfter)}`, a166!.cite);
    ltYears = yearsBetween(acq, normalizeDate(m.approvalDate)!);
    push("holdingBefore", "장기보유특별공제 보유기간(취득일~인가일)", ltYears, `${acq} ~ ${normalizeDate(m.approvalDate)} → ${ltYears}년`, a166_5!.cite);
    notes.push("조합원입주권은 원조합원이 청산금을 납부한 경우의 산식이다. 승계 조합원 · 청산금을 받은 경우는 계산하지 않았다.");
  } else {
    gain = input.transferPrice - acquisitionCost - expenses;
    push("gain", "양도차익", gain, `양도가액 ${won(input.transferPrice)} − 취득가액 ${won(acquisitionCost)} − 필요경비 ${won(expenses)}`);
  }

  // 고가주택 · 비과세
  let exempt = false;
  let ratio = 1;
  let taxableGain = gain;
  let taxableBefore = gainBefore;
  if (input.oneHouse && threshold !== undefined) {
    if (input.transferPrice <= threshold) {
      exempt = true;
      taxableGain = 0;
      push("taxableGain", "과세 양도차익(비과세)", 0, `양도가액 ${won(input.transferPrice)} ≤ ${won(threshold)} → 1세대1주택 전부 비과세`, aThreshold!.cite);
    } else {
      ratio = (input.transferPrice - threshold) / input.transferPrice;
      taxableGain = Math.floor(gain * ratio);
      taxableBefore = Math.floor(gainBefore * ratio);
      push("taxableGain", "과세 양도차익(고가주택 안분)", taxableGain, `${won(gain)} × (${won(input.transferPrice)} − ${won(threshold)}) ÷ ${won(input.transferPrice)}`, a160!.cite);
    }
    notes.push(`1세대1주택 요건 충족 여부는 입력값이다(고가주택 기준 ${won(threshold)}원은 ${aThreshold!.cite}에서 읽음).`);
  }

  // 장기보유특별공제
  let ltDeduction = 0;
  let ltLabel = "없음";
  if (exempt) {
    push("ltDeduction", "장기보유특별공제", 0, "비과세 — 해당 없음");
  } else if (input.unregistered) {
    push("ltDeduction", "장기보유특별공제", 0, "미등기양도자산은 제외", a95.cite);
  } else if (heavy) {
    push("ltDeduction", "장기보유특별공제", 0, "제104조제7항 중과 대상 주택은 제외", a95.cite);
  } else if (input.asset === "presale") {
    push("ltDeduction", "장기보유특별공제", 0, "분양권은 대상이 아님(조합원입주권만)", a95.cite);
  } else if ((input.asset === "membership" ? taxableBefore : taxableGain) <= 0) {
    push("ltDeduction", "장기보유특별공제", 0, "양도차익이 없음(양도차손)", a95.cite);
  } else if (ltYears < 3) {
    push("ltDeduction", "장기보유특별공제", 0, `보유 ${ltYears}년 — 3년 미만이라 없음`, a95.cite);
  } else {
    const baseAmount = input.asset === "membership" ? taxableBefore : taxableGain;
    let useTable2 = false;
    if (input.oneHouse && input.asset === "house" && ded.table2) {
      const needsResidence = /거주기간이?\s*2년\s*이상/.test(stripImg(a159_4?.text ?? ""));
      const res = input.residenceYears ?? 0;
      if (!needsResidence || res >= 2) useTable2 = true;
      else notes.push(`보유기간 중 거주기간이 2년 미만(입력 ${res}년)이라 표 2가 아니라 표 1을 적용했다(${a159_4!.cite}).`);
    }
    if (useTable2) {
      const hold = rateFor(ded.table2!.hold, ltYears);
      const reside = ded.table2!.reside.length ? rateFor(ded.table2!.reside, input.residenceYears ?? 0) : 0;
      const pct = hold + reside;
      ltDeduction = Math.floor((baseAmount * pct) / 100);
      ltLabel = `표 2 보유 ${hold}%${ded.table2!.reside.length ? ` + 거주 ${reside}%` : ""}`;
      push("ltDeduction", "장기보유특별공제(표 2)", ltDeduction, `${won(baseAmount)} × ${pct}%(보유 ${ltYears}년 ${hold}%${ded.table2!.reside.length ? ` + 거주 ${input.residenceYears ?? 0}년 ${reside}%` : ""})`, a95.cite);
    } else {
      const pct = rateFor(ded.table1, ltYears);
      ltDeduction = Math.floor((baseAmount * pct) / 100);
      ltLabel = `표 1 ${pct}%`;
      push("ltDeduction", `장기보유특별공제(표 1)${input.asset === "membership" ? " — 인가 전 양도차익에만" : ""}`, ltDeduction, `${won(baseAmount)} × ${pct}%(보유 ${ltYears}년)`, a95.cite);
    }
  }

  const income = taxableGain - ltDeduction;
  push("income", "양도소득금액", income, `${won(taxableGain)} − ${won(ltDeduction)}`);
  let basic = 0;
  if (exempt || income <= 0) push("basicDeduction", "기본공제", 0, "과세할 소득이 없음");
  else if (input.unregistered) push("basicDeduction", "기본공제", 0, "미등기양도자산은 공제하지 않음", a103.cite);
  else if (input.basicDeductionUsed) push("basicDeduction", "기본공제", 0, "같은 해에 이미 공제함(입력)", a103.cite);
  else {
    basic = Math.min(basicAmount, income);
    push("basicDeduction", "기본공제", basic, `연 ${won(basicAmount)}`, a103.cite);
  }
  const taxBase = Math.max(0, income - basic);
  push("taxBase", "과세표준", taxBase, `${won(income)} − ${won(basic)}`);

  // 세율 — 해당하는 세율마다 세액을 내고 큰 것
  const candidates: { label: string; tax: number; cite: string }[] = [];
  const extra = (input.nonBusinessLand ? 10 : 0) + (heavy ? heavyRule![heavy] : 0);
  const basicLabel = `기본세율${input.nonBusinessLand ? " + 10%p(비사업용 토지)" : ""}${heavy ? ` + ${heavyRule![heavy]}%p(${heavy === "two" ? "2주택" : "3주택 이상"} 중과)` : ""}`;
  const basicCite = [a55.cite, input.nonBusinessLand ? a104_8!.cite : "", heavy ? a104_7!.cite : ""].filter(Boolean).join(" · ");
  const houseLike = input.asset === "house" || input.asset === "membership";
  if (input.asset === "presale") {
    const r = years < 1 ? shortRule.presale!.lt1 : shortRule.presale!.other;
    candidates.push({ label: `분양권 ${r}%`, tax: Math.floor((taxBase * r) / 100), cite: a104.cite });
  } else {
    candidates.push({ label: basicLabel, tax: progressiveTax(taxBase, rate.brackets, extra), cite: basicCite });
    const st = houseLike ? shortRule.house : shortRule.land;
    const shortRate = years < 1 ? st.lt1 : years < 2 ? st.lt2 : undefined;
    if (shortRate !== undefined) candidates.push({ label: `보유 ${years < 1 ? "1년 미만" : "1년 이상 2년 미만"} ${shortRate}%`, tax: Math.floor((taxBase * shortRate) / 100), cite: a104.cite });
  }
  if (input.unregistered) candidates.push({ label: "미등기 70%", tax: Math.floor((taxBase * 70) / 100), cite: a104_10!.cite });
  const best = candidates.reduce((a, b) => (b.tax > a.tax ? b : a));
  const tax = taxBase > 0 ? best.tax : 0;
  const formula =
    candidates.length > 1
      ? `${candidates.map((c) => `${c.label} → ${won(c.tax)}`).join(" / ")} 중 큰 것`
      : `${won(taxBase)} × ${best.label}`;
  push("tax", "양도소득세 산출세액", tax, taxBase > 0 ? formula : "과세표준 0", [a104.cite, best.cite].filter((x, i, arr) => arr.indexOf(x) === i).join(" · "));
  const localTax = Math.floor(tax / 10);
  push("localTax", "개인지방소득세(양도소득분)", localTax, `${won(tax)} × 10%`, aLocal?.cite);
  if (!aLocal) notes.push("개인지방소득세 조문(지방세법 제103조의3)은 이 양도일 시행본에 없어(2014년 독립세 전환 전) 조문 없이 소득세액의 10%로 계산했다.");
  push("total", "합계(양도소득세 + 지방소득세)", tax + localTax, `${won(tax)} + ${won(localTax)}`);

  notes.push(
    "보유기간은 입력한 취득일부터 양도일까지 만으로 셌다(상속 · 증여 특례 기산일은 반영하지 않음).",
    "감면 · 농어촌특별세 · 가산세 · 예정신고 · 분할납부는 계산하지 않았다. 세액은 원 미만 절사.",
    "조정대상지역 · 주택 수 · 중과 유예 · 비사업용 여부 · 1세대1주택 요건은 입력값이다 — 판단은 조문 · 선례로 한다.",
  );

  return {
    status: "found",
    asOf,
    input,
    steps,
    summary: { holdingYears: years, gain, taxableGain, ltDeduction, income, basicDeduction: basic, taxBase, rateLabel: taxBase > 0 ? best.label : "—", tax, localTax, total: tax + localTax, exempt, brackets: rate.brackets },
    cites,
    notes,
  };
}
