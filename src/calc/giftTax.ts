// 증여세 계산기(상속세 및 증여세법).
//
// 원칙(capitalGains.ts와 같다): 공제액(제53조 · 제53조의2) · 세율표(제26조) · 과세최저한(제55조) · 할증(제57조) · 신고세액공제(제69조 + 부칙 특례) ·
// 합산 기준(제47조) · 신고기한(제68조) · 연부연납 요건(제71조) · 가산율(국세기본법 시행규칙)을 증여일 시행본 원문에서 읽는다. 읽지 못하면 "확인할 수 없음".
// 판단(증여재산 평가액 · 인정되는 채무액 · 관계 · 세대생략 여부 · 10년 내 종전 증여)은 입력값이다 — 세무사 · 질문 모드가 조문 · 선례로 정한다.
// 계산하지 않는 것: 재산 평가(제60조~), 비과세 · 과세가액 불산입, 재해손실공제, 합산배제증여재산 · 증여의제, 가업승계 특례, 비거주자 증여자, 가산세, 물납 · 납부유예.
import { getAddenda } from "../corpus/addenda.ts";
import { loadCorpus, normalizeDate } from "../corpus/corpus.ts";
import { getArticle } from "../corpus/lookup.ts";
import { nextBusinessDay } from "../search/holidays.ts";
import { booleanInput, invalidBooleanFields, numberInput } from "./input.ts";
import { parseKoreanWon, parseRateTable, progressiveTax, type Bracket } from "./capitalGains.ts";

/** 증여자가 수증자에게 누구인가. other는 증여일 시행본의 친족 범위를 확인한 입력 */
export type GiftRelation = "spouse" | "ascendant" | "descendant" | "other" | "none";

export interface GiftInput {
  /** 증여일 = 기준일 */
  giftDate: string;
  /** 증여재산가액(평가는 끝난 값) */
  value: number;
  /** 수증자가 인수한 채무 중 인정되는 금액(부담부증여) */
  debt?: number;
  relation: GiftRelation;
  recipientMinor?: boolean;
  /** 수증자가 거주자인가(기본 true). 비거주자는 증여재산공제가 없다 */
  recipientResident?: boolean;
  /** 수증자가 증여자의 자녀가 아닌 직계비속(손자녀 등)인가 — 세대생략 할증 */
  generationSkip?: boolean;
  /** 증여일 전 10년 이내 같은 사람에게서 받은 증여재산가액 합계(합산 대상) */
  priorGiftsValue?: number;
  /** 종전 증여의 공제 대상 산출세액(신고세액공제 전, 재차증여 중복 제외) */
  priorGiftsTax?: number;
  /** 합산하는 종전 증여에 적용된 제53조 공제액. deductionUsed에 포함된 부분 */
  priorGiftsDeduction?: number;
  /** 제58조② 납부세액공제 한도의 분자: 가산하는 종전 증여재산의 과세표준(검수한 값) */
  priorGiftsTaxBase?: number;
  /** 10년 이내 이미 받은 증여재산공제(같은 호) */
  deductionUsed?: number;
  /** 혼인 · 출산 증여재산공제로 적용할 금액 */
  marriageBirthDeduction?: number;
  /** 감정평가 수수료 */
  appraisalFee?: number;
  /** 신고기한 안에 신고하는가(기본 true) — 신고세액공제 */
  filedOnTime?: boolean;
  /** 연부연납 희망 기간(년). 주면 회차표를 만든다 */
  installmentYears?: number;
}

export interface GiftStep {
  key: string;
  label: string;
  amount: number;
  formula: string;
  cite?: string;
}
export interface GiftCite {
  law: string;
  article: string;
  effectiveDate: string;
  cite: string;
  used: string;
}
export interface InstallmentRow {
  no: number;
  due: string;
  principal: number;
  /** 가산금(증여일 기준 가산율을 1년 내내 고정한다고 보고 어림한 값) */
  interest: number;
  total: number;
}
export interface GiftFound {
  status: "found";
  asOf: string;
  input: GiftInput;
  steps: GiftStep[];
  summary: {
    taxableValue: number;
    aggregated: number;
    deduction: number;
    marriageDeduction: number;
    taxBase: number;
    belowMinimum: boolean;
    tax: number;
    surcharge: number;
    priorTaxCredit: number;
    filingCredit: number;
    payable: number;
    /** 신고 · 납부 기한(토 · 일 · 공휴일이면 다음 날) */
    deadline: string;
    brackets: Bracket[];
  };
  installments?: { years: number; count: number; ratePerYear: number; rows: InstallmentRow[]; note: string };
  cites: GiftCite[];
  notes: string[];
}
export interface GiftMiss {
  status: "not_available";
  reason: "invalid_input" | "unsupported_period" | "unsupported_case" | "article_missing" | "table_unreadable" | "text_mismatch";
  message: string;
  /** invalid_input일 때 빠지거나 틀린 입력 칸 이름(이용 기록 집계용) */
  fields?: string[];
}
export type GiftResult = GiftFound | GiftMiss;

const SUPPORT_FROM = "2010-01-01";
const L = "상속세 및 증여세법";
const WON = /[\d,억천백만]+원/g;
const firstWon = (s: string): number | undefined => {
  const m = s.match(/[\d,억천백만]+원/);
  return m ? parseKoreanWon(m[0]) : undefined;
};
const won = (n: number) => Math.round(n).toLocaleString("ko-KR");
const dash = (yyyymmdd: string) => `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`;
const stripImg = (t: string) => t.replace(/<img[^>]*>/g, "").replace(/<\/img>/g, "");

export interface GiftDeductions {
  spouse: number;
  ascendant: number;
  ascendantMinor: number;
  descendant: number;
  other: number;
}

/**
 * 제53조의 호별 공제액. 호마다 "…으로부터 증여를 받은 경우: N원"에서 N을, "미성년자가 …" 단서에서 미성년 금액을 읽는다.
 * 호의 주어는 괄호 · 대괄호 안(배우자를 포함한다 …)을 뺀 글자로 가른다 — 2010년 판은 직계존속 · 직계비속이 한 호다.
 */
export function parseGiftDeductions(text: string): GiftDeductions | undefined {
  const out: Partial<GiftDeductions> = {};
  for (const item of stripImg(text).split(/\n(?=\d+\.\s)/).slice(1)) {
    const body = item.replace(/^\d+\.\s*/, "");
    const subj = body.split(/으?로부터/)[0].replace(/\[[^\]]*\]|\([^)]*\)/g, "");
    const main = firstWon(body);
    if (main === undefined) continue;
    const minorM = body.match(/미성년자[^.]*?([\d,억천백만]+원)/);
    const minor = minorM ? parseKoreanWon(minorM[1]) : undefined;
    if (/^\s*배우자/.test(subj)) out.spouse = main;
    else {
      let hit = false;
      if (subj.includes("직계존속")) {
        out.ascendant = main;
        out.ascendantMinor = minor ?? main;
        hit = true;
      }
      if (subj.includes("직계비속")) {
        out.descendant = main;
        hit = true;
      }
      if (!hit && /친족|혈족|인척/.test(subj)) out.other = main;
    }
  }
  const { spouse, ascendant, ascendantMinor, descendant, other } = out;
  if ([spouse, ascendant, ascendantMinor, descendant, other].some((v) => v === undefined)) return undefined;
  return { spouse: spouse!, ascendant: ascendant!, ascendantMinor: ascendantMinor!, descendant: descendant!, other: other! };
}

/** 증여일이 속하는 달의 말일부터 N개월 — 그 달의 말일 */
export function filingDeadline(giftDate: string, months: number): string {
  const [y, m] = giftDate.split("-").map(Number);
  const end = new Date(Date.UTC(y, m - 1 + months + 1, 0)); // (m-1+months) 월의 말일
  return end.toISOString().slice(0, 10);
}

const addMonthsEnd = (ymd: string, months: number): string => {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, d));
  if (dt.getUTCDate() !== d) return new Date(Date.UTC(y, m - 1 + months + 1, 0)).toISOString().slice(0, 10);
  return dt.toISOString().slice(0, 10);
};

type Art = { text: string; effectiveDate: string; cite: string };

/**
 * 기준일 시행본 원문에 표가 빠져 있을 때(법제처 자료의 표 그림 손실 — 상증법 제26조 2015.3.19. 시행본): 바로 앞 · 뒤 시행본의 같은 조문을 읽어
 * 둘 다 같은 표면 그것을 쓰고 그 사실을 적는다. 다르면 쓰지 않는다(가까운 판으로 대신 답하지 않는다 — CLAUDE.md 8).
 */
async function neighborRateTable(law: string, article: string, effectiveDate: string): Promise<{ brackets: Bracket[]; note: string } | undefined> {
  const c = loadCorpus();
  const id = c.byName.get(law.replaceAll(" ", ""));
  const versions = id ? (c.byId.get(id)?.versions ?? []) : [];
  const i = versions.findIndex((v) => dash(v.effectiveDate) === effectiveDate);
  if (i < 0) return undefined;
  const found: { date: string; brackets: Bracket[] }[] = [];
  for (const v of [versions[i - 1], versions[i + 1]]) {
    if (!v) continue;
    const r = await getArticle(law, article, dash(v.effectiveDate));
    if (r.status !== "found") continue;
    const t = parseRateTable(stripImg(r.focus?.text ?? r.text), dash(v.effectiveDate));
    if (t) found.push({ date: dash(r.version.effectiveDate), brackets: t.brackets });
  }
  if (!found.length || !found.every((f) => JSON.stringify(f.brackets) === JSON.stringify(found[0].brackets))) return undefined;
  return {
    brackets: found[0].brackets,
    note: `기준일 시행본(${effectiveDate})의 원문에는 세율표가 빠져 있어(법제처 자료의 표 그림 손실) 바로 앞 · 뒤 시행본(${found.map((f) => f.date).join(" · ")})의 같은 조문에서 표를 읽었다 — 표가 서로 같았다.`,
  };
}

export async function calcGiftTax(input: GiftInput): Promise<GiftResult> {
  const miss = (reason: GiftMiss["reason"], message: string): GiftMiss => ({ status: "not_available", reason, message });

  // ── 입력 검사 ──
  const badFlags = invalidBooleanFields(input, ["recipientMinor", "recipientResident", "generationSkip", "filedOnTime"]);
  if (badFlags.length) return miss("invalid_input", `참거짓 값이 잘못되었습니다: ${badFlags.join(" · ")}`);
  if ((input.marriageBirthDeduction ?? 0) > 0 && (input.relation !== "ascendant" || input.recipientResident === false)) return miss("invalid_input", "혼인·출산 증여재산공제는 거주자가 직계존속에게 증여받은 경우에만 적용합니다. 관계와 거주자 여부를 확인해 주세요.");
  const asOf = normalizeDate(input.giftDate ?? "");
  if (!asOf) return miss("invalid_input", `증여일 "${input.giftDate}"을 날짜로 읽지 못했습니다. YYYY-MM-DD로 적어 주세요.`);
  const nums: [string, number | undefined][] = [
    ["증여재산가액", input.value], ["인수 채무", input.debt], ["종전 증여재산가액", input.priorGiftsValue], ["종전 산출세액", input.priorGiftsTax],
    ["이미 받은 공제", input.deductionUsed], ["종전 증여에 적용된 공제", input.priorGiftsDeduction], ["종전 증여 과세표준", input.priorGiftsTaxBase], ["혼인 · 출산 공제", input.marriageBirthDeduction], ["감정평가 수수료", input.appraisalFee], ["연부연납 기간", input.installmentYears],
  ];
  for (const [label, v] of nums) if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) return miss("invalid_input", `${label}은 0 이상의 숫자여야 합니다(받은 값: ${String(v)}).`);
  if (typeof input.value !== "number") return miss("invalid_input", "증여재산가액이 없습니다.");
  const debt = input.debt ?? 0;
  if (debt > input.value) return miss("invalid_input", `인수 채무(${won(debt)})가 증여재산가액(${won(input.value)})보다 큽니다.`);
  if (!["spouse", "ascendant", "descendant", "other", "none"].includes(input.relation)) return miss("invalid_input", `관계 "${input.relation}"은 spouse · ascendant · descendant · other · none 중 하나여야 합니다.`);
  if (input.installmentYears !== undefined && !Number.isInteger(input.installmentYears)) return miss("invalid_input", "연부연납 기간은 정수(년)여야 합니다.");
  if (asOf < SUPPORT_FROM) return miss("unsupported_period", `${SUPPORT_FROM} 전 증여는 계산기가 지원하지 않습니다.`);

  // ── 조문 읽기 ──
  const cites: GiftCite[] = [];
  const art = async (law: string, article: string, used: string): Promise<Art | GiftMiss> => {
    const r = await getArticle(law, article, asOf);
    if (r.status !== "found") return miss("article_missing", `${law} ${article}(기준일 ${asOf})을 확인할 수 없습니다 — ${r.message}`);
    const effectiveDate = dash(r.version.effectiveDate);
    const cite = `${law} ${article}(${effectiveDate} 시행본)`;
    cites.push({ law, article, effectiveDate, cite, used });
    return { text: stripImg(r.focus?.text ?? r.text), effectiveDate, cite };
  };
  const isMiss = (x: unknown): x is GiftMiss => !!x && typeof x === "object" && (x as any).status === "not_available";
  const needWon = (a: Art, re: RegExp, what: string): number | GiftMiss => {
    const m = a.text.match(re);
    const v = m ? parseKoreanWon(m[1]) : undefined;
    return v === undefined ? miss("table_unreadable", `${a.cite}에서 ${what}을 읽지 못했습니다.`) : v;
  };

  const notes: string[] = [];
  const a26 = await art(L, "제26조", "세율표");
  if (isMiss(a26)) return a26;
  let rate = parseRateTable(a26.text, asOf);
  if (!rate) {
    const fb = await neighborRateTable(L, "제26조", a26.effectiveDate);
    if (!fb) return miss("table_unreadable", `${a26.cite}의 세율표를 읽지 못했습니다(원문에 표가 없고 앞뒤 시행본으로도 확인하지 못함).`);
    rate = { brackets: fb.brackets };
    notes.push(fb.note);
  }
  const a56 = await art(L, "제56조", "증여세 세율은 제26조의 세율");
  if (isMiss(a56)) return a56;
  const a53 = await art(L, "제53조", "증여재산공제(관계별 · 10년 합산 한도)");
  if (isMiss(a53)) return a53;
  const ded = parseGiftDeductions(a53.text);
  if (!ded) return miss("table_unreadable", `${a53.cite}의 호별 공제액을 읽지 못했습니다.`);
  const a55 = await art(L, "제55조", "과세표준 · 과세최저한");
  if (isMiss(a55)) return a55;
  const minBase = needWon(a55, /과세표준이\s*([\d,억천백만]+원)\s*미만/, "과세최저한");
  if (isMiss(minBase)) return minBase;
  const a47_2 = await art(L, "제47조제2항", "10년 내 동일인 증여재산 합산(기준 금액)");
  if (isMiss(a47_2)) return a47_2;
  const aggThreshold = needWon(a47_2, /([\d,억천백만]+원)\s*이상/, "합산 기준 금액");
  if (isMiss(aggThreshold)) return aggThreshold;
  // 기사용 공제는 결과를 가를 때만 요구한다(교훈 61): 타인(none) · 비거주자는 제53조 공제 자체가 없어 묻지 않는다
  if ((input.priorGiftsValue ?? 0) > 0 && input.deductionUsed === undefined && input.relation !== "none" && input.recipientResident !== false) return miss("invalid_input", "종전 증여가 있으면 10년 내 이미 받은 증여재산공제(deductionUsed)를 입력하세요. 없으면 0으로 확인해 주세요.");
  if ((input.priorGiftsValue ?? 0) >= aggThreshold) {
    if (input.generationSkip) return miss("unsupported_case", "세대생략 할증이 있는 재차증여는 종전 할증세액과 이번 증여분의 배분 검토가 필요하여 아직 합산 계산을 지원하지 않습니다.");
    if ([input.priorGiftsTax, input.priorGiftsDeduction, input.priorGiftsTaxBase].some((v) => v === undefined)) return miss("invalid_input", "합산할 종전 증여의 산출세액(priorGiftsTax), 제53조 공제액(priorGiftsDeduction), 납부세액공제 한도용 과세표준(priorGiftsTaxBase)이 필요합니다. 종전 신고 내역으로 확인해 주세요.");
    if (input.priorGiftsDeduction! > input.deductionUsed! || input.priorGiftsDeduction! > input.priorGiftsValue! || input.priorGiftsTaxBase! > input.priorGiftsValue!) return miss("invalid_input", "종전 증여의 공제액·과세표준이 증여가액을 넘거나, 합산 대상 공제가 전체 기사용 공제보다 큽니다.");
    if (input.priorGiftsTaxBase! + input.priorGiftsDeduction! > input.priorGiftsValue!) return miss("invalid_input", "종전 과세표준과 공제액의 합계가 종전 증여가액을 넘습니다. 신고 내역을 확인해 주세요.");
    if (input.priorGiftsTaxBase! + input.priorGiftsDeduction! < input.priorGiftsValue!) return miss("unsupported_case", "종전 증여에 제53조 공제 외의 공제·조정이 포함된 합산 계산은 아직 지원하지 않습니다. 종전 혼인·출산 공제, 수수료·과세표준 조정 내역을 별도로 검토해 주세요.");
  }
  const a69 = await art(L, "제69조제2항", "신고세액공제율");
  if (isMiss(a69)) return a69;
  const fcM = a69.text.match(/100분의\s*(\d+)/);
  if (!fcM) return miss("table_unreadable", `${a69.cite}에서 신고세액공제율을 읽지 못했습니다.`);
  let filingRate = Number(fcM[1]);
  let filingRateNote: string | undefined;
  // 부칙 특례(예: 2018년 증여분은 100분의 5) — 제69조를 고친 공포의 부칙에서 기준일이 든 기간의 대체 비율을 읽는다
  const add = await getAddenda(L, "제69조");
  if (add.status === "found") {
    for (const x of add.addenda) {
      const t = String((x as any).text ?? "");
      const period = t.match(/(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일부터\s*(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일까지/);
      const swap = t.match(/"100분의\s*(\d+)"[을를]\s*(?:각각\s*)?"100분의\s*(\d+)"/);
      if (!period || !swap || !t.includes("제69조")) continue;
      const from = `${period[1]}-${period[2].padStart(2, "0")}-${period[3].padStart(2, "0")}`;
      const to = `${period[4]}-${period[5].padStart(2, "0")}-${period[6].padStart(2, "0")}`;
      if (asOf >= from && asOf <= to && Number(swap[1]) === filingRate) {
        filingRate = Number(swap[2]);
        const where = `${L} 부칙 <제${(x as any).lawNumber}호, ${dash((x as any).promulgationDate)}> ${(x as any).provision}`;
        filingRateNote = `신고세액공제율은 본문의 100분의 ${swap[1]}이 아니라 부칙 특례(${where})에 따라 ${from}~${to} 증여분에 적용되는 100분의 ${swap[2]}를 썼다.`;
        cites.push({ law: L, article: `부칙 제${(x as any).lawNumber}호 ${(x as any).provision}`, effectiveDate: dash((x as any).promulgationDate), cite: where, used: "신고세액공제율 특례" });
        break;
      }
    }
  }
  const a68 = await art(L, "제68조제1항", "신고기한(증여일이 속하는 달의 말일부터 N개월)");
  if (isMiss(a68)) return a68;
  const monthsM = a68.text.match(/말일부터\s*(\d+)개월/);
  if (!monthsM) return miss("table_unreadable", `${a68.cite}에서 신고기한을 읽지 못했습니다.`);
  const months = Number(monthsM[1]);

  let a57: Art | undefined;
  let surchargeRates: number[] = [];
  let surchargeThreshold: number | undefined;
  if (input.generationSkip) {
    const a = await art(L, "제57조", "세대생략 할증(30% · 미성년 큰 금액 40%)");
    if (isMiss(a)) return a;
    a57 = a;
    surchargeRates = [...a.text.matchAll(/100분의\s*(\d+)/g)].map((m) => Number(m[1]));
    if (!surchargeRates.length) return miss("table_unreadable", `${a.cite}에서 할증률을 읽지 못했습니다.`);
    const th = a.text.match(/([\d,억천백만]+원)을\s*초과/);
    surchargeThreshold = th ? parseKoreanWon(th[1]) : undefined;
  }
  let a53_2: Art | undefined;
  let marriageLimit = 0;
  if ((input.marriageBirthDeduction ?? 0) > 0) {
    const r = await getArticle(L, "제53조의2", asOf);
    if (r.status !== "found") return miss("unsupported_case", `혼인 · 출산 증여재산공제(${L} 제53조의2)는 기준일 ${asOf}에 없습니다 — ${r.message}`);
    const a = await art(L, "제53조의2", "혼인 · 출산 증여재산공제 한도");
    if (isMiss(a)) return a;
    a53_2 = a;
    const lim = firstWon(a.text);
    if (lim === undefined) return miss("table_unreadable", `${a.cite}에서 공제 한도를 읽지 못했습니다.`);
    marriageLimit = lim;
  }
  let appraisalCap: number | undefined;
  let aFee: Art | undefined;
  if ((input.appraisalFee ?? 0) > 0) {
    const a = await art("상속세 및 증여세법 시행령", "제20조의3", "감정평가 수수료 공제 한도");
    if (isMiss(a)) return a;
    aFee = a;
    const m = a.text.match(/([\d,억천백만]+원)을\s*초과하는\s*경우에는/);
    appraisalCap = m ? parseKoreanWon(m[1]) : undefined;
  }
  const prior = input.priorGiftsValue ?? 0;
  const aggregate = prior >= aggThreshold;
  let a58: Art | undefined;
  if (aggregate) {
    const a = await art(L, "제58조", "기납부세액 공제와 한도");
    if (isMiss(a)) return a;
    a58 = a;
  }
  let a47_3: Art | undefined;
  if (debt > 0 && ["spouse", "ascendant", "descendant"].includes(input.relation)) {
    const a = await art(L, "제47조제3항", "배우자 · 직계존비속 간 부담부증여의 채무 인수 추정");
    if (isMiss(a)) return a;
    a47_3 = a;
  }

  // ── 계산 ──
  const steps: GiftStep[] = [];
  const push = (key: string, label: string, amount: number, formula: string, cite?: string) => steps.push({ key, label, amount, formula, cite });

  push("value", "증여재산가액", input.value, won(input.value));
  if (debt > 0) push("debt", "인수 채무(부담부증여)", debt, won(debt), a47_3?.cite);
  const taxableValue = input.value - debt;
  push("taxableValue", "증여세 과세가액", taxableValue, debt > 0 ? `${won(input.value)} − ${won(debt)}` : won(taxableValue));
  if (a47_3) notes.push("배우자 · 직계존비속 간 부담부증여의 채무는 인수되지 않은 것으로 추정되므로, 입력한 채무는 객관적으로 입증되는 금액이어야 한다(채무 부분은 증여자의 양도소득세 — 양도세 계산기).");
  let aggregated = taxableValue;
  if (prior > 0) {
    if (aggregate) {
      aggregated = taxableValue + prior;
      push("aggregated", "합산 과세가액(10년 내 동일인 증여 가산)", aggregated, `${won(taxableValue)} + 종전 ${won(prior)}`, a47_2.cite);
    } else {
      push("aggregated", "합산 과세가액", taxableValue, `종전 증여 ${won(prior)} < ${won(aggThreshold)} → 합산하지 않음`, a47_2.cite);
    }
  }

  // 증여재산공제
  const resident = input.recipientResident !== false;
  let limit = 0;
  let limitLabel = "";
  switch (input.relation) {
    case "spouse": limit = ded.spouse; limitLabel = "배우자"; break;
    case "ascendant": limit = input.recipientMinor ? ded.ascendantMinor : ded.ascendant; limitLabel = input.recipientMinor ? "직계존속(미성년 수증자)" : "직계존속"; break;
    case "descendant": limit = ded.descendant; limitLabel = "직계비속"; break;
    case "other": limit = ded.other; limitLabel = "그 밖의 친족"; break;
    default: limit = 0; limitLabel = "타인(공제 없음)";
  }
  let deduction = 0;
  if (!resident) push("deduction", "증여재산공제", 0, "수증자가 거주자가 아니므로 공제 없음", a53.cite);
  else if (input.relation === "none") push("deduction", "증여재산공제", 0, "친족이 아닌 사람으로부터의 증여 — 공제 없음", a53.cite);
  else {
    const used = input.deductionUsed ?? 0;
    const restored = aggregate ? (input.priorGiftsDeduction ?? 0) : 0;
    const available = Math.max(0, limit - used) + restored;
    deduction = Math.min(available, Math.max(0, aggregated));
    push("deduction", `증여재산공제(${limitLabel})`, deduction, `남은 공제 max(0, ${won(limit)} − 기사용 ${won(used)})${restored ? ` + 합산한 종전 증여의 공제 ${won(restored)}` : ""}${available > deduction ? ` → 과세가액 한도 ${won(deduction)}` : ""}`, a53.cite);
  }
  let marriage = 0;
  if (a53_2) {
    marriage = Math.min(input.marriageBirthDeduction ?? 0, marriageLimit, Math.max(0, aggregated - deduction));
    push("marriageDeduction", "혼인 · 출산 증여재산공제", marriage, `입력 ${won(input.marriageBirthDeduction ?? 0)} (한도 ${won(marriageLimit)}, 수증자 평생 합산)`, a53_2.cite);
  }
  let fee = 0;
  if (aFee) {
    fee = Math.min(input.appraisalFee ?? 0, appraisalCap ?? Infinity, Math.max(0, aggregated - deduction - marriage));
    push("appraisalFee", "감정평가 수수료 공제", fee, appraisalCap !== undefined ? `입력 ${won(input.appraisalFee ?? 0)} (한도 ${won(appraisalCap)})` : `입력 ${won(input.appraisalFee ?? 0)} (한도를 조문에서 읽지 못함)`, aFee.cite);
  }
  const taxBase = Math.max(0, aggregated - deduction - marriage - fee);
  const belowMinimum = taxBase < minBase;
  push("taxBase", "과세표준", taxBase, `${won(aggregated)} − ${won(deduction)}${marriage ? ` − ${won(marriage)}` : ""}${fee ? ` − ${won(fee)}` : ""}${belowMinimum ? ` (${won(minBase)} 미만 → 과세최저한, 세액 없음)` : ""}`, a55.cite);

  const tax = belowMinimum ? 0 : progressiveTax(taxBase, rate.brackets);
  push("tax", "증여세 산출세액", tax, belowMinimum ? "과세최저한" : `${won(taxBase)} × 세율표(10 · 20 · 30 · 40 · 50%)`, `${a56.cite} · ${a26.cite}`);

  let surcharge = 0;
  if (a57 && tax > 0) {
    const big = surchargeRates.length > 1 && input.recipientMinor && surchargeThreshold !== undefined && input.value > surchargeThreshold;
    const pct = big ? surchargeRates[1] : surchargeRates[0];
    surcharge = Math.floor((tax * pct) / 100);
    push("surcharge", "세대생략 할증", surcharge, `${won(tax)} × ${pct}%${big ? `(미성년 · 증여재산가액 ${won(surchargeThreshold!)} 초과)` : ""}`, a57.cite);
  }
  let priorCredit = 0;
  if (a58 && tax > 0) {
    const priorBase = input.priorGiftsTaxBase!;
    const cap = Math.floor((tax * priorBase) / taxBase);
    priorCredit = Math.min(input.priorGiftsTax ?? 0, cap, tax);
    push("priorTaxCredit", "기납부세액 공제(종전 증여의 산출세액)", priorCredit, `min(종전 산출세액 ${won(input.priorGiftsTax ?? 0)}, 한도 ${won(tax)} × 종전 과세표준 ${won(priorBase)} ÷ 합산 과세표준 ${won(taxBase)} = ${won(cap)})`, a58.cite);
    notes.push("종전 증여의 산출세액은 신고세액공제 전 금액이며, 여러 번 합산 신고한 산출세액을 중복해서 더하지 않은 공제 대상 금액이어야 합니다. 종전 과세표준은 제58조② 한도 계산에 쓸 검수된 값입니다.");
  }
  const afterCredits = Math.max(0, tax + surcharge - priorCredit);
  const filed = input.filedOnTime !== false;
  const filingCredit = filed ? Math.floor((afterCredits * filingRate) / 100) : 0;
  push("filingCredit", "신고세액공제", filingCredit, filed ? `(${won(tax)}${surcharge ? ` + ${won(surcharge)}` : ""}${priorCredit ? ` − ${won(priorCredit)}` : ""}) × ${filingRate}%` : "기한 내 신고가 아니므로 없음", a69.cite);
  if (filingRateNote) notes.push(filingRateNote);
  const payable = Math.max(0, afterCredits - filingCredit);
  push("payable", "납부할 증여세", payable, `${won(tax)}${surcharge ? ` + ${won(surcharge)}` : ""}${priorCredit ? ` − ${won(priorCredit)}` : ""} − ${won(filingCredit)}`);

  // 신고기한
  const statutory = filingDeadline(asOf, months);
  const nb = nextBusinessDay(statutory);
  push("deadline", "신고 · 납부 기한", 0, `증여일 ${asOf}이 속하는 달의 말일부터 ${months}개월 → ${statutory}${nb.date !== statutory ? ` (토 · 일 · 공휴일이라 ${nb.date})` : ""}`, a68.cite);
  if (nb.date !== statutory) notes.push(`기한 ${statutory}이 토 · 일 · 공휴일이어서 다음 영업일 ${nb.date}로 보았다(국세기본법 제5조).`);

  // 분납 · 연부연납
  let installments: GiftFound["installments"];
  if (payable > 0) {
    const a70 = await art(L, "제70조", "분할납부(납부세액 1천만원 초과 시 2개월)");
    if (!isMiss(a70)) {
      const m = a70.text.match(/납부할 금액이\s*([\d,억천백만]+원)을\s*초과/);
      const th = m ? parseKoreanWon(m[1]) : undefined;
      if (th !== undefined && payable > th) notes.push(`납부세액이 ${won(th)}원을 넘어 납부기한 뒤 2개월 안에 나눠 낼 수 있다(연부연납을 허가받으면 제외).`);
    }
    const a71 = await art(L, "제71조제1항", "연부연납 요건(납부세액 기준 · 담보)");
    if (isMiss(a71)) return a71;
    const annTh = needWon(a71, /([\d,억천백만]+원)을\s*초과/, "연부연납 기준 금액");
    if (isMiss(annTh)) return annTh;
    if (payable > annTh) {
      const a71_2 = await art(L, "제71조제2항", "연부연납 기간 · 회분 최소 금액");
      if (isMiss(a71_2)) return a71_2;
      const minInst = needWon(a71_2, /([\d,억천백만]+원)을\s*초과하도록/, "회분 최소 금액");
      if (isMiss(minInst)) return minInst;
      const segIdx = Math.max(a71_2.text.lastIndexOf("증여세의 경우"), a71_2.text.lastIndexOf("제1호 외의 경우"));
      const seg = segIdx >= 0 ? a71_2.text.slice(segIdx) : a71_2.text;
      const yearsList = [...seg.matchAll(/(\d+)년/g)].map((m) => Number(m[1]));
      const maxYears = yearsList.length ? Math.min(...yearsList) : undefined;
      if (maxYears === undefined) return miss("table_unreadable", `${a71_2.cite}에서 증여세 연부연납 기간을 읽지 못했습니다.`);
      notes.push(`납부세액이 ${won(annTh)}원을 넘어 담보를 제공하고 연부연납(최장 ${maxYears}년, 회분마다 ${won(minInst)}원 초과)을 신청할 수 있다.`);
      if ((input.installmentYears ?? 0) > 0) {
        const a72 = await art(L, "제72조", "연부연납 가산금(잔액 × 일수 × 가산율)");
        if (isMiss(a72)) return a72;
        const aD69 = await art("상속세 및 증여세법 시행령", "제69조", "가산율 = 국세기본법 시행령의 이자율(납부일 현재)");
        if (isMiss(aD69)) return aD69;
        const aR = await art("국세기본법 시행규칙", "제19조의3", "국세환급가산금 이자율(연 1천분의 N)");
        if (isMiss(aR)) return aR;
        const rm = aR.text.match(/연\s*1천분의\s*(\d+(?:\.\d+)?)/);
        if (!rm) return miss("table_unreadable", `${aR.cite}에서 이자율을 읽지 못했습니다.`);
        const ratePerYear = Number(rm[1]) / 10;
        let count = Math.min(input.installmentYears!, maxYears) + 1;
        while (count > 1 && Math.floor(payable / count) <= minInst) count--;
        if (count <= 1) notes.push(`회분이 ${won(minInst)}원을 넘어야 하므로 연부연납 회차표를 만들 수 없다.`);
        else {
          if (count - 1 < input.installmentYears!) notes.push(`회분이 ${won(minInst)}원을 넘어야 하므로 연부연납 기간을 ${count - 1}년(${count}회분)으로 줄였다.`);
          const base = Math.floor(payable / count);
          const rows: InstallmentRow[] = [];
          let paid = 0;
          for (let i = 0; i < count; i++) {
            const principal = i === count - 1 ? payable - paid : base;
            const remaining = payable - paid;
            const interest = i === 0 ? 0 : Math.floor((remaining * ratePerYear) / 100);
            rows.push({ no: i + 1, due: i === 0 ? nb.date : addMonthsEnd(nb.date, 12 * i), principal, interest, total: principal + interest });
            paid += principal;
          }
          installments = {
            years: count - 1,
            count,
            ratePerYear,
            rows,
            note: `가산금은 각 회분 납부일 현재의 이자율로 계산하므로(시행령), 증여일 기준 연 ${ratePerYear}%를 고정한 어림이다. 1회분은 신고기한에 내고 가산금이 없다.`,
          };
        }
      }
    }
  }

  notes.push(
    "증여재산가액 · 인정되는 채무 · 관계 · 세대생략 · 10년 내 종전 증여는 입력값이다 — 평가와 판단은 조문 · 선례로 한다.",
    "비과세 · 과세가액 불산입 · 재해손실공제 · 합산배제증여재산 · 증여의제 · 가업승계 특례 · 가산세 · 물납은 계산하지 않았다. 세액은 원 미만 절사.",
  );

  return {
    status: "found",
    asOf,
    input,
    steps,
    summary: { taxableValue, aggregated, deduction, marriageDeduction: marriage, taxBase, belowMinimum, tax, surcharge, priorTaxCredit: priorCredit, filingCredit, payable, deadline: nb.date, brackets: rate.brackets },
    ...(installments && { installments }),
    cites,
    notes,
  };
}

/** 질문 모드 도구 입력(snake_case · null 허용) → GiftInput */
export function giftInputFromTool(t: Record<string, any>): GiftInput {
  const n = numberInput;
  return {
    giftDate: String(t.gift_date ?? ""),
    value: n(t.value) as number,
    debt: n(t.debt),
    relation: t.relation,
    recipientMinor: booleanInput(t.recipient_minor),
    recipientResident: booleanInput(t.recipient_resident, true),
    generationSkip: booleanInput(t.generation_skip),
    priorGiftsValue: n(t.prior_gifts_value),
    priorGiftsTax: n(t.prior_gifts_tax),
    priorGiftsDeduction: n(t.prior_gifts_deduction),
    priorGiftsTaxBase: n(t.prior_gifts_tax_base),
    deductionUsed: n(t.deduction_used),
    marriageBirthDeduction: n(t.marriage_birth_deduction),
    appraisalFee: n(t.appraisal_fee),
    filedOnTime: booleanInput(t.filed_on_time, true),
    installmentYears: n(t.installment_years),
  };
}
