// 취득세 계산기(지방세법 · 농어촌특별세법 · 지방세특례제한법).
//
// 원칙(capitalGains.ts · giftTax.ts와 같다): 표준세율(제11조) · 중과기준세율(제6조) · 중과(제13조의2 · 시행령 제28조의2 · 제28조의5 · 제28조의6) · 특례(제15조①) ·
// 지방교육세(제151조) · 농어촌특별세(농특세법 제5조 · 제4조 · 시행령 제4조 · 주택법 제2조) · 신고기한(제20조 · 지방세기본법 제24조) · 생애최초 감면(지특법 제36조의3)을
// 취득일 시행본 원문에서 읽는다. 읽지 못하면 "확인할 수 없음". 판단(과세표준인 취득당시가액 · 시가표준액 · 1세대 주택 수 · 조정대상지역 여부 · 일시적 2주택 ·
// 인정되는 인수 채무 · 1세대 1주택자 여부)은 입력값이다 — 세무사 · 질문 모드가 조문 · 선례 · 지정 공고로 정한다.
// 계산하지 않는 것: 제13조 과밀억제권역 · 사치성 재산 중과, 조례 세율 조정(제14조), 제15조② 간주취득, 생애최초 외 감면, 가산세, 등록면허세, 10원 미만 단수 처리.
import { normalizeDate } from "../corpus/corpus.ts";
import { getArticle } from "../corpus/lookup.ts";
import { nextBusinessDay } from "../search/holidays.ts";
import { parseKoreanWon } from "./capitalGains.ts";
import { filingDeadline } from "./giftTax.ts";
import { booleanInput, invalidBooleanFields, numberInput } from "./input.ts";

/** 취득 원인: 유상(매매 · 교환 등) · 증여 등 무상 · 상속 · 원시(신축) · 공유물 분할 */
export type AcqCause = "purchase" | "gift" | "inheritance" | "original" | "partition";
/** 과세물건: 주택(건물 + 부속토지) · 토지(주택 외, 입주권 상태의 토지 지분 포함) · 건축물(주택 외) · 농지 */
export type AcqProperty = "house" | "land" | "building" | "farmland";
/** 중과 종류: none 없음 · corp 법인 · two 2주택 조정 · 3주택 비조정(8%) · three 3주택 조정 · 4주택(12%) · gift 조정대상지역 3억 이상 주택 증여(12%) · four 2020년 상반기 4주택(4%) */
export type AcqHeavy = "none" | "corp" | "two" | "three" | "gift" | "four";

export interface AcqInput {
  /** 취득일 = 기준일 */
  acquisitionDate: string;
  cause: AcqCause;
  property: AcqProperty;
  /** 과세표준 = 취득당시가액(유상 사실상취득가격 · 무상 시가인정액 · 상속 시가표준액) */
  value: number;
  /** 지분 취득: 세율 구간 판정용 전체 주택의 취득당시가액(제11조①8호 후단 환산값). 없으면 value */
  wholeHouseValue?: number;
  /** 시가표준액(주택). 증여 중과 3억 기준 · 유상 중과 예외 1억(2억) 기준. 지분 · 부속토지만이면 전체 주택의 것 */
  standardValue?: number;
  /** 전용면적 ㎡(주택) — 농특세 서민주택 비과세(85㎡ 이하) 판정 */
  exclusiveArea?: number;
  /** 부담부증여: 수증자가 인수한 채무 중 유상으로 인정되는 금액(제7조⑫, 배우자 · 직계존비속은 제7조⑪ 입증 뒤의 금액) */
  debt?: number;
  /** 부담부증여 유상 부분의 주택 세율 구간 판정 기준: debt 채무액(기본) · whole 전체 주택 가액 */
  onerousBracketBasis?: "debt" | "whole";
  /** 유상 주택: 이번 취득을 포함한 1세대 주택 수(조합원입주권 · 분양권 · 주택 과세 오피스텔 포함, 시행령 제28조의4) */
  houseCount?: number;
  /** 취득일 현재 조정대상지역인가(지정 공고로 확인한 값. 지정고시일 전 계약은 제13조의2④) */
  adjustedArea?: boolean;
  /** 일시적 2주택(시행령 제28조의5)인가 */
  temporaryTwo?: boolean;
  /** 취득자가 법인(법인으로 보는 단체 포함)인가 */
  corporate?: boolean;
  /** 증여: 1세대 1주택자의 주택을 배우자 · 직계존비속이 무상취득(시행령 제28조의6② 1호 — 중과 제외) */
  donorOneHouse?: boolean;
  /** 상속: 1가구 1주택(제15조①2호가 — 시행령 제29조) */
  inheritOneHouse?: boolean;
  /** 생애최초 주택 구입 감면 요건을 취득일 시행본으로 확인했는가 */
  firstHome?: boolean;
  firstHomeType?: "apartment" | "nonapartment" | "urban" | "multifamily" | "other";
  /** 다가구: 건축물대장에 호수별 전용면적이 구분 기재됐는가 */
  unitRegistered?: boolean;
  /** 취득일 현재 인구감소지역 지정 여부(공식 지정 확인) */
  depopulationArea?: boolean;
  /** 선택: 관할 지자체 등에서 확인한 감면 후 지방교육세 — 주면 제151조①1호 본문 산식 값을 덮어쓴다. 취득세가 전액 면제되는 사례(산출세액 ≤ 공제 한도)만 필수(면제를 감면율 100%로 볼지 원문만으로 정하지 못함) */
  firstHomeEducationTax?: number;
  /** 수도권인가(중과 예외 시가표준액 기준이 수도권 · 그 밖으로 갈릴 때) */
  metropolitan?: boolean;
  /** 저가주택 중과 제외에서 배제되는 정비구역·사업시행구역 소재 여부 */
  redevelopmentArea?: boolean;
  /** 수도권 밖의 도시지역이 아닌 읍·면(국민주택규모 100㎡ 특례) */
  ruralSmallHouseArea?: boolean;
}

export interface AcqStep {
  key: string;
  label: string;
  amount: number;
  formula: string;
  cite?: string;
}
export interface AcqCite {
  law: string;
  article: string;
  effectiveDate: string;
  cite: string;
  used: string;
}
export interface AcqPart {
  /** 유상 부분 · 무상 부분(부담부증여) 또는 전체 */
  label: string;
  base: number;
  /** 취득세율(%) */
  rate: number;
  heavy: AcqHeavy;
  acquisitionTax: number;
  educationTax: number;
  ruralTax: number;
}
export interface AcqFound {
  status: "found";
  asOf: string;
  input: AcqInput;
  steps: AcqStep[];
  summary: {
    base: number;
    /** 취득세율(%) — 부담부증여처럼 부분이 둘이면 첫 부분(유상)의 세율 */
    rate: number;
    heavy: AcqHeavy;
    acquisitionTax: number;
    /** 감면(생애최초) — acquisitionTax는 감면 뒤 금액 */
    reduction: number;
    educationTax: number;
    ruralTax: number;
    total: number;
    /** 신고 · 납부 기한(토 · 일 · 공휴일이면 다음 날) */
    deadline: string;
    parts?: AcqPart[];
  };
  cites: AcqCite[];
  notes: string[];
}
export interface AcqMiss {
  status: "not_available";
  reason: "invalid_input" | "unsupported_period" | "unsupported_case" | "article_missing" | "table_unreadable" | "text_mismatch";
  message: string;
  /** invalid_input일 때 빠지거나 틀린 입력 칸 이름(이용 기록이 "어떤 판단 입력이 가장 자주 빠지나"를 센다) */
  fields?: string[];
}
export type AcqResult = AcqFound | AcqMiss;

const SUPPORT_FROM = "2011-01-01"; // 취득세 · 등록세 통합(2010.3.31. 전부개정) 시행
const HOUSE_FROM = "2014-01-01"; // 제11조①8호 주택 유상 세율 신설. 2011~2013년은 지특법 제40조의2 감면이 세율을 대신해 지원하지 않는다
const L = "지방세법";
const LD = "지방세법 시행령";
const won = (n: number) => Math.round(n).toLocaleString("ko-KR");
const dash = (yyyymmdd: string) => `${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}`;
const WON_RE = "[\\d,억천백만]+원";
const perMille = (s: string | undefined) => (s === undefined ? undefined : Number(s) / 10);
const pct = (n: string | undefined) => (n === undefined ? undefined : Number(n));

// ── 조문 읽기 ──

export interface HouseBrackets { kind: "brackets"; brackets: { upTo: number; rate: number }[] }
export interface HouseSliding {
  kind: "sliding";
  low: number;
  high: number;
  lowRate: number;
  highRate: number;
  /** (가액 × mul ÷ divisor − minus) × 1/scale, 소수점 decimals자리까지 */
  mul: number;
  divisor: number;
  minus: number;
  scale: number;
  decimals: number;
}
export interface StandardRates {
  inheritFarm: number;
  inheritOther: number;
  gift: number;
  original: number;
  partition: number;
  otherFarm: number;
  otherOther: number;
  house?: HouseBrackets | HouseSliding;
  /** 제11조④에 "1세대 4주택 이상 → 제8호 미적용"(2020.1.1.~8.11.)이 있는가 */
  fourHouse: boolean;
}

const ORD: Record<string, number> = { 첫: 1, 둘: 2, 셋: 3, 넷: 4, 다섯: 5, 여섯: 6 };

/** 제11조① 호별 표준세율(%). 2011년 판은 줄바꿈 없이 이어져 "1천분의 282."처럼 보이므로 세율은 두 자리로 읽는다. */
export function parseStandardRates(text: string): StandardRates | undefined {
  const t = text;
  const inh = t.match(/상속으로 인한 취득\s*가\.\s*농지:\s*1천분의\s*(\d\d)\s*나\.\s*농지 외의 것:\s*1천분의\s*(\d\d)/);
  const gift = t.match(/무상취득:\s*1천분의\s*(\d\d)/);
  const orig = t.match(/원시취득:\s*1천분의\s*(\d\d)/);
  const part = t.match(/공유물의 분할[^:]*:\s*1천분의\s*(\d\d)/);
  const other = t.match(/그 밖의 원인으로 인한 취득\s*가\.\s*농지:\s*1천분의\s*(\d\d)\s*나\.\s*농지 외의 것:\s*1천분의\s*(\d\d)/);
  if (!inh || !gift || !orig || !part || !other) return undefined;
  const out: StandardRates = {
    inheritFarm: Number(inh[1]) / 10, inheritOther: Number(inh[2]) / 10, gift: Number(gift[1]) / 10, original: Number(orig[1]) / 10,
    partition: Number(part[1]) / 10, otherFarm: Number(other[1]) / 10, otherOther: Number(other[2]) / 10,
    fourHouse: /1세대 4주택 이상에 해당하는 주택을 취득하는 경우/.test(t),
  };
  const i8 = t.search(/8\.\s*제7호나목에도 불구하고/);
  if (i8 < 0) return out;
  const seg = t.slice(i8).split(/\n②/)[0];
  // 2015~2019년 판은 "주택[「주택법」 … 이하 이 조에서 같다]" 정의 대괄호가 끼어 있다(대괄호 안에 다른 대괄호는 없다)
  const br = seg.match(new RegExp(`가액이\\s*(${WON_RE})\\s*이하인 주택(?:\\[[^\\]]*\\])?을 취득하는 경우에는\\s*1천분의\\s*(\\d\\d)의 세율을,\\s*(${WON_RE})\\s*초과\\s*(${WON_RE})\\s*이하의 주택을 취득하는 경우에는\\s*1천분의\\s*(\\d\\d)의 세율을,\\s*(${WON_RE})\\s*초과 주택을 취득하는 경우에는\\s*1천분의\\s*(\\d\\d)`));
  if (br) {
    const a = parseKoreanWon(br[1]);
    const b = parseKoreanWon(br[4]);
    if (a === undefined || b === undefined) return out;
    out.house = { kind: "brackets", brackets: [{ upTo: a, rate: Number(br[2]) / 10 }, { upTo: b, rate: Number(br[5]) / 10 }, { upTo: Infinity, rate: Number(br[7]) / 10 }] };
    return out;
  }
  const ga = seg.match(new RegExp(`가\\.\\s*취득당시가액이\\s*(${WON_RE})\\s*이하인 주택:\\s*1천분의\\s*(\\d\\d)`));
  const na = seg.match(new RegExp(`나\\.\\s*취득당시가액이\\s*(${WON_RE})을\\s*초과하고\\s*(${WON_RE})\\s*이하인 주택:\\s*다음 계산식`));
  const da = seg.match(new RegExp(`다\\.\\s*취득당시가액이\\s*(${WON_RE})을\\s*초과하는 주택:\\s*1천분의\\s*(\\d\\d)`));
  if (!ga || !na || !da) return out;
  const iNa = seg.indexOf(na[0]);
  const iDa = seg.indexOf(da[0]);
  const naSeg = seg.slice(iNa, iDa);
  const dec = naSeg.match(/소수점\s*(?:이하\s*)?[가-힣]+째자리에서 반올림하여 소수점\s*([가-힣]+)째자리까지/);
  const iBox = naSeg.indexOf("┌");
  if (iBox < 0) return out;
  const box = naSeg.slice(iBox); // 계산식 상자(그림 속 글자)만 — 나목 머리글의 "6억원 · 9억원"을 식의 분모로 읽지 않게
  const mul = box.match(/×\s*(\d+)/);
  const minus = box.match(/[-−]\s*(\d+)/);
  const div = box.match(new RegExp(`(${WON_RE})`));
  const nums = [...box.matchAll(/(\d+)(?![\d억천백만원])/g)].map((m) => Number(m[1]));
  const scale = nums.length ? nums[nums.length - 1] : undefined;
  const low = parseKoreanWon(ga[1]);
  const high = parseKoreanWon(na[2]);
  const divisor = div ? parseKoreanWon(div[1]) : undefined;
  const decimals = dec ? ORD[dec[1]] : undefined;
  if (!mul || !minus || low === undefined || high === undefined || divisor === undefined || scale === undefined || decimals === undefined) return out;
  out.house = { kind: "sliding", low, high, lowRate: Number(ga[2]) / 10, highRate: Number(da[2]) / 10, mul: Number(mul[1]), divisor, minus: Number(minus[1]), scale, decimals };
  return out;
}

export interface HeavyRule { corp: number; two: number; three: number; gift: number }
/** 제13조의2 — 호마다 "중과기준세율의 100분의 N"(N = 200 · 400) */
export function parseHeavyRule(text: string): HeavyRule | undefined {
  const items = text.split(/\n(?=\d+\.\s)/);
  const pick = (re: RegExp) => items.find((x) => re.test(x.split("\n")[0]))?.match(/중과기준세율의 100분의\s*(\d+)/)?.[1];
  const corp = pick(/^1\.\s*법인/);
  const two = pick(/^2\.\s*1세대 2주택/);
  const three = pick(/^3\.\s*1세대 3주택 이상/);
  const gift = text.match(/②[\s\S]*?무상취득[\s\S]*?중과기준세율의 100분의\s*(\d+)/)?.[1];
  if (!corp || !two || !three || !gift) return undefined;
  return { corp: Number(corp), two: Number(two), three: Number(three), gift: Number(gift) };
}

export interface EducationRule { minus: number; ratio: number; houseHalf: number | undefined; heavyRatio: number | undefined }
/** 제151조①1호 — "1천분의 20을 뺀 세율" · "100분의 50을 곱한"(주택 유상, 2014년부터) · "의 100분의 20." · 나목(제13조의2, 2020.8.12.부터). 2011년 판은 줄바꿈이 없다 */
export function parseEducationRule(text: string): EducationRule | undefined {
  const i = text.search(/1\.\s*취득물건/);
  if (i < 0) return undefined;
  let seg = text.slice(i);
  const j = seg.indexOf("2. 이 법");
  if (j > 0) seg = seg.slice(0, j);
  const minus = perMille(seg.match(/에서\s*1천분의\s*(\d+)을 뺀 세율/)?.[1]);
  const houseHalf = pct(seg.match(/100(?:분)?의\s*(\d+)을 곱한 세율/)?.[1]);
  const ratio = pct(seg.match(/의\s*100분의\s*(\d+)\.\s*다만/)?.[1]);
  const heavyRatio = pct(seg.match(/제13조의2에 해당하는 경우:[^\n]*?100분의\s*(\d+)/)?.[1]);
  if (minus === undefined || ratio === undefined) return undefined;
  return { minus, ratio, houseHalf, heavyRatio };
}

export interface RuralRow { standardAs: number; acqRatio: number; reductionRatio: number }
/** 농특세법 제5조① 표(그림 속 글자) — 6호 "표준세율을 100분의 2로 … 취득세액 | 100분의 10", 1호 감면세액 | 100분의 20 */
export function parseRuralRow(text: string): RuralRow | undefined {
  const box = text.match(/┌[\s\S]*?┘/)?.[0];
  if (!box) return undefined;
  const rows = box.split(/(?=│\d+\s*│)/);
  const row = (n: number) => rows.find((r) => new RegExp(`^│${n}\\s*│`).test(r));
  const r6 = row(6);
  const r1 = row(1);
  if (!r6 || !r1 || !/취득세액/.test(r6) || !/감면세액/.test(r1)) return undefined;
  const standardAs = pct(r6.match(/100분의\s*(\d+)로/)?.[1]);
  const acqRatio = pct(r6.match(/100분의\s*(\d+)\s*│/)?.[1]);
  const reductionRatio = pct(r1.match(/100분의\s*(\d+)\s*│/)?.[1]);
  if (standardAs === undefined || acqRatio === undefined || reductionRatio === undefined) return undefined;
  return { standardAs, acqRatio, reductionRatio };
}

export interface DeadlineRule { days: number; giftMonths: number | undefined; inheritMonths: number; inheritFromMonthEnd: boolean }
/** 제20조① — "취득한 날부터 60일[무상취득 … 말일부터 3개월(2023년부터), 상속 … 상속개시일(이 속하는 달의 말일 — 2012년부터)부터 각각 6개월]" */
export function parseDeadlineRule(text: string): DeadlineRule | undefined {
  const days = text.match(/부터\s*(\d+)일\s*\[/)?.[1];
  const inherit = text.match(/상속으로 인한 경우는 상속개시일(이 속하는 달의 말일)?부터[^\]]*?각각\s*(\d+)개월/);
  const gift = text.match(/무상취득\(상속은 제외한다\)[^\]]*?말일부터\s*(\d+)개월/)?.[1];
  if (!days || !inherit) return undefined;
  return { days: Number(days), giftMonths: gift ? Number(gift) : undefined, inheritMonths: Number(inherit[2]), inheritFromMonthEnd: !!inherit[1] };
}

export interface FirstHomeRule { limitValue: number; credit: number; until: string; smallCredit?: number; smallArea?: number; smallValue?: number; metroValue?: number; depopulation?: boolean }
/** 지특법 제36조의3 — 취득당시가액 한도 · 제2호(일반 주택) 공제액 · "YYYY년 M월 D일까지" */
export function parseFirstHomeRule(text: string): FirstHomeRule | undefined {
  const lim = text.match(new RegExp(`"취득당시가액"이라 한다\\)이\\s*(${WON_RE})\\s*이하인 주택`));
  const until = text.match(/(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일까지 지방세를 감면/);
  const credit = text.match(new RegExp(`2\\.\\s*제1호 외의 주택에 대해서는 산출세액이\\s*(${WON_RE})\\s*이하인 경우에는 취득세를 면제하고`));
  const limitValue = lim ? parseKoreanWon(lim[1]) : undefined;
  const creditV = credit ? parseKoreanWon(credit[1]) : undefined;
  if (limitValue === undefined || creditV === undefined || !until) return undefined;
  const special = text.split("②")[0];
  const sc = special.match(new RegExp(`산출세액[^\\n]*?이\\s*(${WON_RE})\\s*이하인 경우에는 취득세를 면제하고`));
  const small = special.match(new RegExp(`전용면적이\\s*(\\d+)제곱미터 이하이고 취득당시가액이\\s*(${WON_RE})\\(수도권은\\s*(${WON_RE})으로 한다\\)`));
  return { limitValue, credit: creditV, until: `${until[1]}-${until[2].padStart(2, "0")}-${until[3].padStart(2, "0")}`,
    ...(sc && small && { smallCredit: parseKoreanWon(sc[1]), smallArea: Number(small[1]), smallValue: parseKoreanWon(small[2]), metroValue: parseKoreanWon(small[3]) }),
    ...(/라\.\s*인구감소지역에 소재하는 주택/.test(special) && { depopulation: true }) };
}

// ── 계산 ──

/** base × rate(%) × numer ÷ denom, 원 미만 절사 — 정수 연산(BigInt)으로 부동소수 오차 없이 */
function amount(base: number, ratePct: number, numer = 1, denom = 1): number {
  const rate4 = BigInt(Math.round(ratePct * 10000));
  return Number((BigInt(Math.round(base)) * rate4 * BigInt(numer)) / (1_000_000n * BigInt(denom)));
}
const addDays = (ymd: string, days: number): string => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};
const round4 = (n: number) => Math.round(n * 10000) / 10000;
/** 어느 날부터 N개월(민법 제157조 · 제160조: 초일 불산입 → 기산일 응당일의 전날 = 같은 날짜, 그 달에 없으면 말일) */
const addMonths = (ymd: string, months: number): string => {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, d));
  if (dt.getUTCDate() !== d) return new Date(Date.UTC(y, m - 1 + months + 1, 0)).toISOString().slice(0, 10);
  return dt.toISOString().slice(0, 10);
};

type Art = { text: string; effectiveDate: string; cite: string };

export async function calcAcquisitionTax(input: AcqInput): Promise<AcqResult> {
  const miss = (reason: AcqMiss["reason"], message: string, fields?: string[]): AcqMiss => ({ status: "not_available", reason, message, ...(fields && { fields }) });

  // ── 입력 검사 ──
  const badFlags = invalidBooleanFields(input, ["adjustedArea", "temporaryTwo", "corporate", "donorOneHouse", "inheritOneHouse", "firstHome", "metropolitan", "redevelopmentArea", "ruralSmallHouseArea", "unitRegistered", "depopulationArea"]);
  if (badFlags.length) return miss("invalid_input", `참거짓 값이 잘못되었습니다: ${badFlags.join(" · ")}`, badFlags);
  const asOf = normalizeDate(input.acquisitionDate ?? "");
  if (!asOf) return miss("invalid_input", `취득일 "${input.acquisitionDate}"을 날짜로 읽지 못했습니다. YYYY-MM-DD로 적어 주세요.`, ["acquisitionDate"]);
  if (!["purchase", "gift", "inheritance", "original", "partition"].includes(input.cause)) return miss("invalid_input", `취득 원인 "${input.cause}"은 purchase(유상) · gift(증여 등 무상) · inheritance(상속) · original(원시취득) · partition(공유물 분할) 중 하나여야 합니다.`, ["cause"]);
  if (!["house", "land", "building", "farmland"].includes(input.property)) return miss("invalid_input", `과세물건 "${input.property}"은 house(주택) · land(토지) · building(건축물) · farmland(농지) 중 하나여야 합니다.`, ["property"]);
  const nums: [string, string, number | undefined][] = [
    ["취득당시가액", "value", input.value], ["전체 주택 가액", "wholeHouseValue", input.wholeHouseValue], ["시가표준액", "standardValue", input.standardValue], ["전용면적", "exclusiveArea", input.exclusiveArea], ["인수 채무", "debt", input.debt], ["주택 수", "houseCount", input.houseCount],
    ["확인한 지방교육세", "firstHomeEducationTax", input.firstHomeEducationTax],
  ];
  for (const [label, key, v] of nums) if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) return miss("invalid_input", `${label}은 0 이상의 숫자여야 합니다(받은 값: ${String(v)}).`, [key]);
  if (typeof input.value !== "number") return miss("invalid_input", "취득당시가액(과세표준)이 없습니다.", ["value"]);
  const debt = input.cause === "gift" ? (input.debt ?? 0) : 0;
  if (debt > input.value) return miss("invalid_input", `인수 채무(${won(debt)})가 취득당시가액(${won(input.value)})보다 큽니다(시행령 제14조의4①: 채무부담액은 시가인정액이 한도).`, ["debt"]);
  const isHouse = input.property === "house";
  const onerousHouse = isHouse && (input.cause === "purchase" || debt > 0);
  if (isHouse && input.exclusiveArea === undefined) return miss("invalid_input", "주택은 전용면적(㎡)이 필요합니다 — 85㎡ 이하 서민주택이면 농어촌특별세가 비과세입니다.", ["exclusiveArea"]);
  if (onerousHouse && !input.corporate && (input.houseCount === undefined || !Number.isInteger(input.houseCount) || input.houseCount < 1)) {
    return miss("invalid_input", "주택을 유상으로 취득(부담부증여의 채무 부분 포함)하면 이번 취득을 포함한 1세대 주택 수(조합원입주권 · 분양권 · 주택 과세 오피스텔 포함)가 필요합니다 — 중과 여부를 가릅니다.", ["houseCount"]);
  }
  if (isHouse && input.cause === "gift" && input.adjustedArea && input.standardValue === undefined) return miss("invalid_input", "조정대상지역 주택의 증여는 시가표준액이 필요합니다 — 3억원 이상이면 중과(12%)를 가립니다(지분 · 부속토지만이면 전체 주택의 시가표준액).", ["standardValue"]);
  // 조정대상지역 여부는 결과를 가를 때만 요구한다(교훈 61): 유상 2 · 3주택, 증여는 중과 가능성이 남아 있을 때. 생애최초(제13조의2 미적용)와 증여의 1세대 1주택자 예외 ·
  // 시가표준액 3억 미만은 조문을 읽은 뒤에 가리므로 여기서는 묻지 않고 뒤에서 다시 본다.
  const adjustedUnknown = isHouse && asOf >= "2020-08-12" && input.adjustedArea === undefined;
  const adjustedMiss = () => miss("invalid_input", "취득일 현재 조정대상지역 여부(adjustedArea)를 확인해 주세요. 미확인은 비조정지역으로 계산하지 않습니다.", ["adjustedArea"]);
  if (adjustedUnknown && onerousHouse && !input.corporate && !input.firstHome && [2, 3].includes(input.houseCount!)) return adjustedMiss();
  if (adjustedUnknown && input.cause === "gift" && !input.donorOneHouse && input.standardValue === undefined) return adjustedMiss();
  if (input.wholeHouseValue !== undefined && input.wholeHouseValue < input.value) return miss("invalid_input", "전체 주택 가액은 취득 지분의 가액보다 작을 수 없습니다.", ["wholeHouseValue", "value"]);
  if (input.firstHomeType !== undefined && !["apartment", "nonapartment", "urban", "multifamily", "other"].includes(input.firstHomeType)) return miss("invalid_input", "생애최초 주택 유형을 확인해 주세요.", ["firstHomeType"]);
  if (input.onerousBracketBasis !== undefined && !["debt", "whole"].includes(input.onerousBracketBasis)) return miss("invalid_input", `onerousBracketBasis는 debt 또는 whole이어야 합니다(받은 값: ${String(input.onerousBracketBasis)}).`, ["onerousBracketBasis"]);
  if (asOf < SUPPORT_FROM) return miss("unsupported_period", `${SUPPORT_FROM} 전 취득(취득세 · 등록세 통합 전)은 계산기가 지원하지 않습니다.`);
  if (onerousHouse && asOf < HOUSE_FROM) return miss("unsupported_period", `${HOUSE_FROM} 전 주택 유상취득은 지방세특례제한법 제40조의2의 감면이 세율을 대신하던 때라 계산기가 지원하지 않습니다.`);

  // ── 조문 읽기 ──
  const cites: AcqCite[] = [];
  const notes: string[] = [];
  const art = async (law: string, article: string, used: string): Promise<Art | AcqMiss> => {
    const r = await getArticle(law, article, asOf);
    if (r.status !== "found") return miss("article_missing", `${law} ${article}(기준일 ${asOf})을 확인할 수 없습니다 — ${r.message}`);
    const effectiveDate = dash(r.version.effectiveDate);
    const cite = `${law} ${article}(${effectiveDate} 시행본)`;
    if (!cites.some((c) => c.law === law && c.article === article)) cites.push({ law, article, effectiveDate, cite, used });
    return { text: r.focus?.text ?? r.text, effectiveDate, cite };
  };
  const optional = async (law: string, article: string, used: string): Promise<Art | undefined> => {
    const r = await getArticle(law, article, asOf);
    if (r.status !== "found") return undefined;
    return art(law, article, used) as Promise<Art>;
  };
  const isMiss = (x: unknown): x is AcqMiss => !!x && typeof x === "object" && (x as any).status === "not_available";

  const a11 = await art(L, "제11조", "부동산 취득의 표준세율");
  if (isMiss(a11)) return a11;
  const rates = parseStandardRates(a11.text);
  if (!rates) return miss("table_unreadable", `${a11.cite}에서 호별 표준세율을 읽지 못했습니다.`);
  if (onerousHouse && !rates.house) return miss("table_unreadable", `${a11.cite}에 주택 유상거래 세율(제8호)이 없거나 읽지 못했습니다.`);
  // 중과기준세율: 2016년부터 제6조 19호 정의, 2011~2015년은 제13조①의 "1천분의 20(이하 "중과기준세율"이라 한다)"
  let heavyBase: number | undefined;
  const a6 = await optional(L, "제6조", "중과기준세율(1천분의 20)");
  const hbM = a6?.text.match(/"중과기준세율"이란[^.]*?1천분의\s*(\d+)/);
  if (hbM) heavyBase = Number(hbM[1]) / 10;
  else {
    if (a6) cites.splice(cites.findIndex((c) => c.law === L && c.article === "제6조"), 1);
    const a13 = await art(L, "제13조", "중과기준세율(1천분의 20)의 정의");
    if (isMiss(a13)) return a13;
    const m = a13.text.match(/1천분의\s*(\d+)\(이하\s*"중과기준세율"이라 한다\)/);
    if (!m) return miss("table_unreadable", `${L} 제6조 · 제13조(기준일 ${asOf})에서 중과기준세율의 정의를 읽지 못했습니다.`);
    heavyBase = Number(m[1]) / 10;
  }
  const a151 = await art(L, "제151조", "지방교육세(취득세 과세표준 × (세율 − 2%) × 20%, 주택 유상은 세율 × 50% × 20%)");
  if (isMiss(a151)) return a151;
  const edu = parseEducationRule(a151.text);
  if (!edu) return miss("table_unreadable", `${a151.cite}에서 지방교육세 계산 방법을 읽지 못했습니다.`);
  const aR5 = await art("농어촌특별세법", "제5조", "농어촌특별세(표준세율을 2%로 본 취득세액 × 10%, 감면세액 × 20%)");
  if (isMiss(aR5)) return aR5;
  const rural = parseRuralRow(aR5.text);
  if (!rural) return miss("table_unreadable", `${aR5.cite}의 세율 표(6호 · 1호)를 읽지 못했습니다.`);
  const a20 = await art(L, "제20조", "신고 · 납부 기한");
  if (isMiss(a20)) return a20;
  const dl = parseDeadlineRule(a20.text);
  if (!dl) return miss("table_unreadable", `${a20.cite}에서 신고기한을 읽지 못했습니다.`);

  // 주택: 서민주택(국민주택 규모) 기준
  let smallHouse = false;
  if (isHouse) {
    const aR4 = await art("농어촌특별세법", "제4조", "비과세 — 서민주택에 대한 취득세 · 감면(9호 · 11호), 제15조① 특례(8호 · 10의4호)");
    if (isMiss(aR4)) return aR4;
    if (!/서민주택/.test(aR4.text)) return miss("text_mismatch", `${aR4.cite}에 서민주택 비과세 조항이 없습니다.`);
    const aRD4 = await art("농어촌특별세법 시행령", "제4조", "서민주택 = 국민주택 규모 이하 주거용 건물과 부수 토지");
    if (isMiss(aRD4)) return aRD4;
    if (!/국민주택\s*규모/.test(aRD4.text)) return miss("text_mismatch", `${aRD4.cite}에서 서민주택의 정의(국민주택 규모)를 찾지 못했습니다.`);
    const aH2 = await art("주택법", "제2조", "국민주택규모(1세대당 85㎡ 이하)");
    if (isMiss(aH2)) return aH2;
    const sq = aH2.text.match(/1세대당\s*(?:주거전용면적이\s*)?(\d+)제곱미터 이하인 주택/);
    if (!sq) return miss("table_unreadable", `${aH2.cite}에서 국민주택규모 면적을 읽지 못했습니다.`);
    const ruralSq = aH2.text.match(/읍 또는 면 지역은[^)]*?주거전용면적이\s*(\d+)제곱미터 이하/);
    if (input.ruralSmallHouseArea && input.metropolitan) return miss("invalid_input", "수도권 소재와 수도권 밖 읍·면 특례 선택이 서로 맞지 않습니다.", ["metropolitan", "ruralSmallHouseArea"]);
    if (input.ruralSmallHouseArea && !ruralSq) return miss("table_unreadable", `${aH2.cite}에서 읍·면 지역 면적 기준을 읽지 못했습니다.`);
    if (ruralSq && input.exclusiveArea! > Number(sq[1]) && input.exclusiveArea! <= Number(ruralSq[1]) && !input.metropolitan && input.ruralSmallHouseArea === undefined) return miss("invalid_input", "농어촌특별세 계산을 위해 수도권 밖 도시지역이 아닌 읍·면 소재 여부를 확인해 주세요.", ["ruralSmallHouseArea"]);
    const areaLimit = input.ruralSmallHouseArea ? Number(ruralSq![1]) : Number(sq[1]);
    smallHouse = input.exclusiveArea! <= areaLimit;
    if (input.ruralSmallHouseArea) notes.push(`수도권 밖 도시지역이 아닌 읍·면으로 입력하여 국민주택규모 ${areaLimit}㎡ 기준을 적용했습니다(${aH2.cite}).`);
  } else {
    const aR4 = await art("농어촌특별세법", "제4조", "비과세 — 제15조① 특례 취득(8호 · 10의4호)");
    if (isMiss(aR4)) return aR4;
  }

  // 중과 · 특례 · 감면 규정(필요할 때만)
  let heavyRule: HeavyRule | undefined;
  let a13_2: Art | undefined;
  let giftThreshold: number | undefined;
  let a28_6: Art | undefined;
  if (isHouse && (onerousHouse || input.cause === "gift")) {
    a13_2 = await optional(L, "제13조의2", "주택 취득 중과(법인 · 다주택 · 조정대상지역 증여)");
    if (a13_2) {
      heavyRule = parseHeavyRule(a13_2.text);
      if (!heavyRule) return miss("table_unreadable", `${a13_2.cite}에서 중과 세율(중과기준세율의 배수)을 읽지 못했습니다.`);
      if (input.cause === "gift" && input.adjustedArea !== false) {
        const a = await art(LD, "제28조의6", "증여 중과의 가액 기준(시가표준액 3억원 이상)과 제외(1세대 1주택자 → 배우자 · 직계존비속)");
        if (isMiss(a)) return a;
        a28_6 = a;
        const th = a.text.match(new RegExp(`시가표준액(?:\\([^)]*\\))?이\\s*(${WON_RE})\\s*이상인 주택`));
        giftThreshold = th ? parseKoreanWon(th[1]) : undefined;
        if (giftThreshold === undefined) return miss("table_unreadable", `${a.cite}에서 증여 중과 가액 기준을 읽지 못했습니다.`);
        // 조정대상지역 미확인: 1세대 1주택자 예외나 시가표준액 미만이면 조정 여부와 무관하게 중과가 없다 — 그때만 묻지 않는다
        if (input.adjustedArea === undefined && !input.donorOneHouse && input.standardValue! >= giftThreshold) return adjustedMiss();
      }
    } else if (input.corporate || (input.houseCount ?? 1) >= 2 || (input.cause === "gift" && input.adjustedArea)) {
      notes.push(`기준일 ${asOf}의 지방세법에는 제13조의2(법인 · 다주택 · 조정대상지역 증여 중과, 2020.8.12. 시행)가 없어 중과를 적용하지 않았다.`);
    }
  }
  let a15: Art | undefined;
  if ((input.cause === "inheritance" && input.inheritOneHouse) || input.cause === "partition") {
    const a = await art(L, "제15조", "세율의 특례(표준세율 − 중과기준세율): 1가구 1주택 상속 · 공유물 분할");
    if (isMiss(a)) return a;
    a15 = a;
    const want = input.cause === "partition" ? /공유물[ㆍ·]합유물의 분할|공유물의 분할/ : /1가구 1주택의 취득/;
    if (!want.test(a.text)) return miss("text_mismatch", `${a.cite}에 ${input.cause === "partition" ? "공유물 분할" : "1가구 1주택 상속"} 특례가 없습니다.`);
  }
  let a7: Art | undefined;
  if (debt > 0) {
    const a = await art(L, "제7조", "부담부증여: 채무액 상당 부분은 유상취득(⑫), 배우자 · 직계존비속은 대가 지급 입증이 있어야(⑪)");
    if (isMiss(a)) return a;
    a7 = a;
    const a10_2 = await optional(L, "제10조의2", "부담부증여의 과세표준 — 채무부담액은 유상, 잔액은 무상(⑥)");
    const a14_4 = await optional(LD, "제14조의4", "채무부담액의 범위(시가인정액 한도 · 입증 자료)");
    if (!a10_2 || !a14_4) notes.push("기준일 시행본에는 부담부증여의 과세표준 구분 조항(제10조의2⑥ · 시행령 제14조의4, 2023.1.1. 시행)이 없다 — 유상 · 무상 부분의 과세표준은 제7조⑫에 따라 채무액과 잔액으로 나눴다.");
  }
  let firstHome: FirstHomeRule | undefined;
  let aFH: Art | undefined;
  let fhNoHeavy = false; // 지특법 제36조의3① 괄호 — 생애최초 감면 대상은 제13조의2 세율 미적용
  if (input.firstHome) {
    if (input.cause !== "purchase" || !isHouse || input.corporate) return miss("unsupported_case", "생애최초 감면은 개인이 주택을 유상거래(부담부증여 제외)로 취득할 때만 계산합니다.");
    const a = await getArticle("지방세특례제한법", "제36조의3", asOf);
    if (a.status !== "found") return miss("unsupported_case", `생애최초 주택 구입 감면(지방세특례제한법 제36조의3)은 기준일 ${asOf}에 없습니다 — ${a.message}`);
    const b = await art("지방세특례제한법", "제36조의3", "생애최초 주택 구입: 기준일의 일반·소형주택·인구감소지역 감면 한도와 요건");
    if (isMiss(b)) return b;
    aFH = b;
    firstHome = parseFirstHomeRule(b.text);
    if (!firstHome) return miss("table_unreadable", `${b.cite}에서 감면 한도 · 공제액 · 기한을 읽지 못했습니다(기준일 시행본의 감면 구조가 달라 계산기가 지원하지 않는 모양일 수 있습니다).`);
    if (asOf > firstHome.until || (input.wholeHouseValue ?? input.value) > firstHome.limitValue) return miss("invalid_input", "생애최초 감면의 취득가액 또는 적용기간 요건을 충족하지 않습니다. 감면 선택을 해제하거나 입력을 확인해 주세요.", ["firstHome", "value"]);
    // 제36조의3②는 공동취득의 "해당 주택에 대한 총 감면액" 한도(200만 · 300만)만 정하고 지분별 배분 방법은 적지 않는다 — 원문에 없는 배분을 만들지 않고 보류한다
    if (input.wholeHouseValue !== undefined && input.wholeHouseValue > input.value) return miss("unsupported_case", `공동취득 생애최초 감면은 ${b.cite} 제2항이 주택 전체의 총 감면액 한도만 정하고 공유자별 배분 방법은 정하지 않아 계산을 보류합니다. 지분마다 공제 한도 전액을 중복 적용하지 않도록 공유자 전원의 감면 요건과 배분을 확인한 뒤 주택 전체 기준으로 계산하세요.`, ["wholeHouseValue"]);
    // 제1항 본문 괄호: "이 경우 「지방세법」 제13조의2의 세율을 적용하지 아니한다" — 기준일 시행본에 이 글자가 있을 때만 중과를 건너뛴다
    fhNoHeavy = /제13조의2의 세율을 적용하지 아니한다/.test(b.text);
    if (!fhNoHeavy && adjustedUnknown && !input.corporate && [2, 3].includes(input.houseCount!)) return adjustedMiss();
    if ((input.houseCount ?? 1) >= 2) notes.push(`입력한 1세대 주택 수 ${input.houseCount}은 제13조의3(오피스텔 · 분양권 · 입주권 포함) 기준이고, 생애최초 감면의 "주택을 소유한 사실이 없는 경우"(${b.cite} 제1항 · 제3항, 제11조①8호의 주택 기준)는 입력자가 확인한 것으로 보았다 — 종전에 주택을 소유한 적이 있으면 감면 대상이 아니다.`);
    if (firstHome.depopulation && input.depopulationArea === undefined) return miss("invalid_input", "생애최초 감면 한도를 정하려면 취득일 현재 인구감소지역 지정 여부를 확인해 주세요.", ["depopulationArea"]);
    let special = firstHome.depopulation && input.depopulationArea;
    if (!special && firstHome.smallCredit && input.exclusiveArea! <= firstHome.smallArea! && input.value <= firstHome.metroValue!) {
      if (!input.firstHomeType) return miss("invalid_input", "소형주택 감면 해당 여부를 확인하려면 주택 유형을 선택해 주세요.", ["firstHomeType"]);
      if (["nonapartment", "urban", "multifamily"].includes(input.firstHomeType)) {
        if (input.value > firstHome.smallValue! && input.metropolitan === undefined) return miss("invalid_input", "소형주택 감면의 가액 한도를 정하려면 수도권 여부를 확인해 주세요.", ["metropolitan"]);
        if (input.firstHomeType === "multifamily" && input.unitRegistered === undefined) return miss("invalid_input", "다가구주택은 건축물대장의 호수별 전용면적 구분 기재 여부를 확인해 주세요.", ["unitRegistered"]);
        special = input.value <= (input.metropolitan ? firstHome.metroValue! : firstHome.smallValue!) && (input.firstHomeType !== "multifamily" || input.unitRegistered === true);
      }
    }
    if (special) {
      if (!firstHome.smallCredit) return miss("table_unreadable", "특례 감면 한도를 시행본에서 읽지 못했습니다.");
      firstHome.credit = firstHome.smallCredit;
    }
    notes.push(/대한민국 국민으로 한정/.test(b.text) ? "생애최초 감면은 본인의 대한민국 국적·거주 목적·본인과 배우자의 주택 소유 이력·성년 여부를 확인한 입력입니다. 2026년 시행본은 종전 3개월 내 전입·추가주택 취득 제한 대신 취득일부터 3년 내 매각·증여·임대 등 추징 요건을 확인해야 합니다. 임대차 승계 및 배우자 지분 이전 예외는 원문을 확인하세요." : "생애최초 감면의 무주택·성년 요건과 3개월 내 상시거주·추가주택 취득 제한, 3년 상시거주 등 추징 요건 및 예외는 취득일 시행본으로 확인해야 합니다.");
  }

  // ── 부분 나누기(부담부증여는 유상 · 무상 둘) ──
  type PartIn = { label: string; base: number; onerous: boolean };
  const parts: PartIn[] = debt > 0
    ? [{ label: "유상 부분(인수 채무)", base: debt, onerous: true }, { label: "무상 부분(시가인정액 − 채무)", base: input.value - debt, onerous: false }]
    : [{ label: "전체", base: input.value, onerous: input.cause === "purchase" }];

  const steps: AcqStep[] = [];
  const push = (key: string, label: string, amt: number, formula: string, cite?: string) => steps.push({ key, label, amount: amt, formula, cite });
  push("base", "과세표준(취득당시가액)", input.value, won(input.value));
  if (debt > 0) push("debt", "인수 채무(유상 부분)", debt, `${won(debt)} — 나머지 ${won(input.value - debt)}은 무상 부분`, a7!.cite);

  const outParts: AcqPart[] = [];
  let totalReduction = 0;
  for (const p of parts) {
    const k = parts.length > 1 ? (p.onerous ? "onerous" : "gratuitous") : "all";
    const lab = parts.length > 1 ? `${p.label} ` : "";
    let rate = 0;
    let heavy: AcqHeavy = "none";
    let special = false; // 제15조① 특례(표준세율 − 중과기준세율)
    let baseRate = 0; // 제11조의 표준세율(지방교육세 계산용)
    let houseStd = false; // 제11조①8호 주택 유상 세율을 적용했는가
    let rateCite = a11.cite;
    let how = "";

    if (p.onerous) {
      if (input.property === "farmland") { rate = baseRate = rates.otherFarm; how = `농지 유상 1천분의 ${rates.otherFarm * 10}`; }
      else if (!isHouse) { rate = baseRate = rates.otherOther; how = `농지 외 유상 1천분의 ${rates.otherOther * 10}`; }
      else {
        const basis = parts.length > 1 ? (input.onerousBracketBasis === "whole" ? input.value : p.base) : (input.wholeHouseValue ?? p.base);
        const h = rates.house!;
        let std: number;
        if (h.kind === "brackets") {
          std = h.brackets.find((b) => basis <= b.upTo)!.rate;
          how = `주택 유상 ${won(basis)} → 구간 세율 ${std}%`;
        } else if (basis <= h.low) { std = h.lowRate; how = `주택 유상 ${won(basis)} ≤ ${won(h.low)} → ${std}%`; }
        else if (basis > h.high) { std = h.highRate; how = `주택 유상 ${won(basis)} > ${won(h.high)} → ${std}%`; }
        else {
          const frac = ((basis * h.mul) / h.divisor - h.minus) / h.scale;
          const rounded = Math.round(frac * 10 ** h.decimals) / 10 ** h.decimals;
          std = round4(rounded * 100);
          how = `주택 유상 ${won(basis)} → (${won(basis)} × ${h.mul} ÷ ${won(h.divisor)} − ${h.minus}) × 1/${h.scale} = ${frac.toFixed(6)} → 소수점 ${h.decimals}자리 ${rounded} = ${std}%`;
        }
        if (parts.length > 1) notes.push(`부담부증여 유상 부분의 주택 세율 구간은 ${input.onerousBracketBasis === "whole" ? "전체 주택 가액" : "채무액(유상 과세표준)"} 기준으로 보았다(선례는 채무 부분에 제11조①8호 세율을 적용 — 조심 2018지0015 · 2022지1082).`);
        // 중과(제13조의2①)
        const cnt = input.houseCount ?? 1;
        if (heavyRule && fhNoHeavy) {
          if (cnt >= 2) how += ` (생애최초 감면 대상 — 제13조의2의 세율을 적용하지 아니한다, ${aFH!.cite} 제1항)`;
        } else if (heavyRule) {
          let exempt: string | undefined;
          const mayBeHeavy = input.corporate || cnt >= 3 || (cnt === 2 && input.adjustedArea && !input.temporaryTwo);
          if (mayBeHeavy && input.standardValue === undefined) return miss("invalid_input", "다주택·법인의 주택 유상취득은 저가주택 중과 예외를 확인할 시가표준액이 필요합니다.", ["standardValue"]);
          if (mayBeHeavy && input.standardValue !== undefined) {
            const a = await art(LD, "제28조의2", "주택 유상거래 중과 예외(시가표준액 1억원 이하 — 2025.7.31.부터 수도권 1억 · 그 밖 2억)");
            if (isMiss(a)) return a;
            const item1 = a.text.split(/\n(?=\d+\.\s)/).find((x) => /^1\.\s/.test(x)) ?? "";
            const metro = item1.match(new RegExp(`수도권[^:\\n]*에 소재하는 경우:[^\\n]*?시가표준액[^\\n]*?이\\s*(${WON_RE})\\s*이하`));
            const nonMetro = item1.match(new RegExp(`수도권 외의 지역에 소재하는 경우:[^\\n]*?시가표준액이\\s*(${WON_RE})\\s*이하`));
            const single = item1.match(new RegExp(`시가표준액(?:\\([^)]*\\))?이\\s*(${WON_RE})\\s*이하인 주택`));
            let th: number | undefined;
            if (metro && nonMetro) {
              const m = parseKoreanWon(metro[1])!;
              const n = parseKoreanWon(nonMetro[1])!;
              if (input.standardValue <= Math.min(m, n)) th = Math.min(m, n);
              else if (input.standardValue > Math.max(m, n)) th = Math.max(m, n);
              else if (input.metropolitan === undefined) return miss("invalid_input", `시가표준액 ${won(input.standardValue)}은 중과 예외 기준이 수도권(${won(m)}) · 그 밖(${won(n)})으로 갈리는 구간입니다 — 수도권 여부(metropolitan)를 주세요.`, ["metropolitan"]);
              else th = input.metropolitan ? m : n;
            } else if (single) th = parseKoreanWon(single[1]);
            if (th === undefined) return miss("table_unreadable", `${a.cite}에서 중과 예외 시가표준액 기준을 읽지 못했습니다.`);
            if (input.standardValue <= th) {
              if (input.redevelopmentArea === undefined) return miss("invalid_input", "저가주택 중과 제외를 판단하려면 정비구역·사업시행구역 소재 여부(redevelopmentArea)를 확인해야 합니다.", ["redevelopmentArea"]);
              if (!input.redevelopmentArea) exempt = `시가표준액 ${won(input.standardValue)} ≤ ${won(th)} · 정비구역/사업시행구역 아님 → 중과 대상 아님(${a.cite})`;
            }
          }
          if (exempt) { how += ` (${exempt})`; }
          else if (input.corporate) { heavy = "corp"; rate = rates.otherOther + (heavyBase * heavyRule.corp) / 100; how += ` → 법인 취득: ${rates.otherOther}% + ${heavyBase}% × ${heavyRule.corp}% = ${rate}%`; rateCite = a13_2!.cite; }
          else if (cnt === 2 && input.adjustedArea && input.temporaryTwo) {
            const a = await art(LD, "제28조의5", "기준일 시행본의 일시적 2주택 요건을 충족하면 중과 제외");
            if (isMiss(a)) return a;
            how += ` (일시적 2주택 → 중과 제외, ${a.cite} — 기간 안에 처분하지 않으면 추징)`;
          } else {
            const mult = input.adjustedArea ? (cnt === 2 ? heavyRule.two : cnt >= 3 ? heavyRule.three : 0) : cnt === 3 ? heavyRule.two : cnt >= 4 ? heavyRule.three : 0;
            if (mult) {
              heavy = mult === heavyRule.three ? "three" : "two";
              rate = rates.otherOther + (heavyBase * mult) / 100;
              how += ` → 1세대 ${cnt}주택 · ${input.adjustedArea ? "조정대상지역" : "조정대상지역 외"}: ${rates.otherOther}% + ${heavyBase}% × ${mult}% = ${rate}%`;
              rateCite = a13_2!.cite;
              if (cnt >= 2 && input.standardValue === undefined) notes.push("시가표준액을 주면 1억원(2억원) 이하 주택의 중과 예외(시행령 제28조의2 1호)를 가린다.");
            }
          }
        } else if (!heavyRule && rates.fourHouse && cnt >= 4 && !input.corporate) {
          heavy = "four";
          rate = rates.otherOther;
          how += ` → 1세대 4주택 이상: 제8호를 적용하지 않음(제11조④) → ${rate}%`;
        }
        if (heavy === "none") { rate = std; houseStd = true; }
        baseRate = heavy === "none" ? std : rates.otherOther;
      }
    } else if (input.cause === "gift" || (debt > 0 && !p.onerous)) {
      rate = baseRate = rates.gift;
      how = `무상취득 1천분의 ${rates.gift * 10}`;
      if (isHouse && input.adjustedArea !== false && heavyRule && giftThreshold !== undefined) {
        const area = input.adjustedArea ? "조정대상지역이지만" : "조정대상지역 여부와 무관하게";
        if (input.donorOneHouse) how += ` (${area} 1세대 1주택자의 주택을 배우자 · 직계존비속이 무상취득 → 중과 제외, ${a28_6!.cite})`;
        else if (input.standardValue! >= giftThreshold) {
          heavy = "gift";
          rate = rates.otherOther + (heavyBase * heavyRule.gift) / 100;
          how += ` → 조정대상지역 · 시가표준액 ${won(input.standardValue!)} ≥ ${won(giftThreshold)}: ${rates.otherOther}% + ${heavyBase}% × ${heavyRule.gift}% = ${rate}%`;
          rateCite = `${a13_2!.cite} · ${a28_6!.cite}`;
          baseRate = rates.otherOther;
        } else how += ` (${area} 시가표준액 ${won(input.standardValue!)} < ${won(giftThreshold)} → 중과 아님, ${a28_6!.cite})`;
        if (input.adjustedArea === undefined) notes.push("조정대상지역 여부를 입력하지 않았으나 중과(제13조의2②)는 조정대상지역 · 시가표준액 3억 이상 · 1세대 1주택자 예외 아님이 모두 맞아야 하므로, 다른 요건에서 이미 중과 대상이 아니어서 묻지 않았다.");
      }
    } else if (input.cause === "inheritance") {
      baseRate = input.property === "farmland" ? rates.inheritFarm : rates.inheritOther;
      rate = baseRate;
      how = `상속 1천분의 ${baseRate * 10}`;
      if (input.inheritOneHouse && isHouse) { special = true; rate = round4(baseRate - heavyBase); how += ` − 중과기준세율 ${heavyBase}%(1가구 1주택 상속 특례) = ${rate}%`; rateCite = `${a11.cite} · ${a15!.cite}`; }
      else if (input.inheritOneHouse) notes.push("1가구 1주택 상속 특례는 주택에만 적용했다(토지 · 건물 · 농지는 표준세율).");
    } else if (input.cause === "original") {
      rate = baseRate = rates.original;
      how = `원시취득 1천분의 ${rates.original * 10}`;
    } else {
      baseRate = rates.partition;
      special = true;
      rate = round4(rates.partition - heavyBase);
      how = `공유물 분할 1천분의 ${rates.partition * 10} − 중과기준세율 ${heavyBase}%(특례) = ${rate}%(본인 지분을 초과하는 부분은 제외 — 초과분은 유상 · 무상 취득으로 따로)`;
      rateCite = `${a11.cite} · ${a15!.cite}`;
    }

    push(`${k}Rate`, `${lab}취득세율`, 0, `${how}`, rateCite);
    let acq = amount(p.base, rate);
    push(`${k}Tax`, `${lab}취득세 산출세액`, acq, `${won(p.base)} × ${rate}%`, rateCite);

    // 생애최초 감면(유상 전체일 때만)
    let reduction = 0;
    if (firstHome && aFH && parts.length === 1) {
      if (asOf > firstHome.until) notes.push(`생애최초 감면은 ${firstHome.until}까지 취득분에 적용된다(${aFH.cite}) — 기준일 ${asOf}은 그 뒤여서 감면하지 않았다.`);
      else if (p.base > firstHome.limitValue) notes.push(`생애최초 감면은 취득당시가액 ${won(firstHome.limitValue)}(12억원) 이하 주택만이다(${aFH.cite}) — ${won(p.base)}은 넘어 감면하지 않았다.`);
      else {
        reduction = Math.min(firstHome.credit, acq);
        acq -= reduction;
        totalReduction += reduction;
        push("reduction", "생애최초 감면(산출세액에서 공제)", reduction, `min(${won(firstHome.credit)}, 산출세액) — 입력 조건과 기준일 시행본의 감면 한도`, aFH.cite);
      }
    }

    // 지방교육세
    let eduTax: number;
    let eduHow: string;
    if (heavy !== "none" && heavy !== "four") {
      if (edu.heavyRatio === undefined) return miss("table_unreadable", `${a151.cite}에 제13조의2 적용 주택의 지방교육세(나목)가 없습니다.`);
      const r = round4(rates.otherOther - heavyBase);
      eduTax = amount(p.base, r, edu.heavyRatio, 100);
      eduHow = `${won(p.base)} × (${rates.otherOther}% − ${heavyBase}%) × ${edu.heavyRatio}%(제13조의2 적용 주택)`;
    } else if (houseStd) {
      if (edu.houseHalf === undefined) return miss("table_unreadable", `${a151.cite}에 주택 유상거래 세율에 곱할 비율(100분의 50)이 없습니다.`);
      eduTax = amount(p.base, rate, edu.houseHalf * edu.ratio, 10000);
      eduHow = `${won(p.base)} × ${rate}% × ${edu.houseHalf}% × ${edu.ratio}%(주택 유상)`;
    } else {
      const r = round4(baseRate - edu.minus);
      eduTax = amount(p.base, r, edu.ratio, 100);
      eduHow = `${won(p.base)} × (${baseRate}% − ${edu.minus}%) × ${edu.ratio}%${special ? "(특례 전 표준세율 기준)" : ""}`;
    }
    if (firstHome && aFH && reduction > 0) {
      // 제151조①1호: 본문(가·나목 외) = 과세표준 × (제11조①8호 세율 × 50%) × 20%. 예외 다목은 ① 감면율을 정하는 경우 ② 감면율 + 제13조②·③ 미적용 ③ 다른 취득세율을 정하는 경우뿐이다.
      // 제36조의3①의 "산출세액에서 200만원(300만원)을 공제"는 감면율도 다른 세율도 아니므로 본문 산식 그대로다(교육세 감면 없음).
      // "산출세액이 한도 이하이면 취득세를 면제"하는 사례는 면제를 감면율 100%(다목 1)로 볼 여지가 있어 원문만으로 정하지 못한다 — 확인값을 요구한다.
      const exempted = acq === 0;
      const formulaTax = eduTax;
      if (input.firstHomeEducationTax !== undefined) {
        const confirmed = input.firstHomeEducationTax;
        if (!Number.isSafeInteger(confirmed) || confirmed > formulaTax) return miss("invalid_input", `확인한 지방교육세는 0원부터 감면 전 산출액 ${won(formulaTax)} 사이의 정수여야 합니다. 별도 가산세·조례 특례는 지원하지 않습니다.`, ["firstHomeEducationTax"]);
        notes.push(`지방교육세 ${won(confirmed)}은 관할 지자체 등에서 확인했다고 입력한 금액으로 계산기의 산식 값(${won(formulaTax)}, ${a151.cite} 제1항제1호 본문)을 덮어썼다. 계산기가 감면 해석을 확정한 값이 아니다.`);
        eduTax = confirmed; eduHow = `관할 확인 후 입력한 지방교육세(산식 값 ${won(formulaTax)} 대신)`;
      } else if (exempted && formulaTax > 0) {
        return miss("invalid_input", `생애최초 감면으로 취득세가 전액 면제되는 사례(산출세액 ≤ ${won(firstHome.credit)})의 지방교육세는 ${a151.cite} 제1항제1호 다목의 "감면율을 정하는 경우"(면제 = 100%)로 볼지, 본문 산식(${won(eduTax)})대로 볼지 원문만으로 정하지 못했습니다. 관할 지자체 등에서 확인한 감면 후 지방교육세(firstHomeEducationTax)를 입력해 주세요. 미확인 상태에서 임의로 0원이나 감면 전 세액을 넣지 마세요.`, ["firstHomeEducationTax"]);
      } else {
        notes.push(`생애최초 감면은 산출세액에서 ${won(firstHome.credit)}을 공제하는 정액 공제라 ${a151.cite} 제1항제1호 다목(감면율을 정하는 경우 · 다른 취득세율을 정하는 경우)에 해당하지 않아, 지방교육세는 같은 호 본문 산식(과세표준 × 세율 × 50% × 20%)대로 ${won(eduTax)}으로 계산했다(교육세 감면 없음 — 문언 해석이며 직접 행정해석은 미확보). 관할 지자체가 다른 금액으로 확인하면 firstHomeEducationTax로 입력해 덮어쓸 수 있다.`);
        eduHow += " — 생애최초 정액 공제는 제151조①1호 다목(감면율) 대상이 아니어서 본문 그대로";
      }
    }
    push(`${k}Edu`, `${lab}지방교육세`, eduTax, eduHow, a151.cite);

    // 농어촌특별세
    let ruralTax = 0;
    let ruralHow: string;
    const ruralBase = round4((special ? rural.standardAs - heavyBase : rural.standardAs) + (heavy !== "none" && heavy !== "four" ? rate - rates.otherOther : 0));
    if (isHouse && smallHouse) ruralHow = `전용면적 ${input.exclusiveArea}㎡ ≤ 국민주택규모 → 서민주택 비과세`;
    else if (ruralBase <= 0) ruralHow = `표준세율을 ${rural.standardAs}%로 보되 특례(− ${heavyBase}%)로 0 → 비과세(농특세법 제4조 8호 · 10의4호)`;
    else {
      ruralTax = amount(p.base, ruralBase, rural.acqRatio, 100);
      ruralHow = `${won(p.base)} × ${ruralBase}%(표준세율을 ${rural.standardAs}%로${heavy !== "none" && heavy !== "four" ? ` + 중과 가산 ${round4(rate - rates.otherOther)}%` : ""}) × ${rural.acqRatio}%`;
    }
    if (reduction > 0 && !(isHouse && smallHouse)) {
      const extra = amount(reduction, rural.reductionRatio);
      ruralTax += extra;
      ruralHow += ` + 감면세액 ${won(reduction)} × ${rural.reductionRatio}%`;
    }
    push(`${k}Rural`, `${lab}농어촌특별세`, ruralTax, ruralHow, aR5.cite);

    outParts.push({ label: p.label, base: p.base, rate, heavy, acquisitionTax: acq, educationTax: eduTax, ruralTax });
  }

  const acquisitionTax = outParts.reduce((s, p) => s + p.acquisitionTax, 0);
  const educationTax = outParts.reduce((s, p) => s + p.educationTax, 0);
  const ruralTax = outParts.reduce((s, p) => s + p.ruralTax, 0);
  const total = acquisitionTax + educationTax + ruralTax;
  push("total", "합계(취득세 + 지방교육세 + 농어촌특별세)", total, `${won(acquisitionTax)} + ${won(educationTax)} + ${won(ruralTax)}`);

  // 신고 · 납부 기한
  let statutory: string;
  let dlHow: string;
  if (input.cause === "inheritance" && dl.inheritFromMonthEnd) { statutory = filingDeadline(asOf, dl.inheritMonths); dlHow = `상속개시일 ${asOf}이 속하는 달의 말일부터 ${dl.inheritMonths}개월`; }
  else if (input.cause === "inheritance") { statutory = addMonths(asOf, dl.inheritMonths); dlHow = `상속개시일 ${asOf}부터 ${dl.inheritMonths}개월(초일 불산입 · 응당일 전날)`; }
  else if (input.cause === "gift" && dl.giftMonths) { statutory = filingDeadline(asOf, dl.giftMonths); dlHow = `무상취득 — 취득일 ${asOf}이 속하는 달의 말일부터 ${dl.giftMonths}개월`; }
  else { statutory = addDays(asOf, dl.days); dlHow = `취득일 ${asOf}부터 ${dl.days}일`; }
  const nb = nextBusinessDay(statutory);
  if (nb.date !== statutory) {
    const a24 = await optional("지방세기본법", "제24조", "기한이 토 · 일 · 공휴일 · 대체공휴일 · 근로자의 날이면 그다음 날");
    notes.push(`기한 ${statutory}이 토 · 일 · 공휴일이어서 다음 날 ${nb.date}로 보았다${a24 ? `(${a24.cite})` : "(지방세기본법 제24조 — 기준일 시행본을 확인하지 못함)"}.`);
  }
  push("deadline", "신고 · 납부 기한", 0, `${dlHow} → ${statutory}${nb.date !== statutory ? ` (${nb.date})` : ""}`, a20.cite);

  if (isHouse && onerousHouse && !input.corporate) notes.push("1세대 주택 수는 입력값이다 — 조합원입주권 · 분양권 · 주택 과세 오피스텔을 세고(제13조의3 · 시행령 제28조의4), 시가표준액 1억 이하 · 상속 5년 등 제외 주택을 뺀 수를 넣는다. 조정대상지역 여부는 취득일 공고(국토교통부 지정 공고)로 확인한다.");
  if (debt > 0 && isHouse) notes.push("배우자 · 직계존비속으로부터의 부담부증여는 채무 인수의 대가 지급 사실(소득 · 재산)이 증명되어야 유상 부분이 인정된다(제7조⑪ · 대법원 2024두67238) — 입력한 채무는 인정되는 금액이어야 한다.");
  if (isHouse && input.cause === "original") notes.push("정비사업 준공 시 조합원이 취득하는 건물분은 원시취득(2.8%)으로 보았다 — 과세표준 범위(청산금 · 추가분담금)는 선례로 확인한다.");
  notes.push(
    "과세표준(취득당시가액) · 시가표준액 · 주택 수 · 조정대상지역 · 일시적 2주택 · 인정 채무 · 1세대 1주택자 여부는 입력값이다 — 판단은 조문 · 선례 · 공고로 한다.",
    "제13조의 과밀억제권역 · 사치성 재산(고급주택) 중과, 조례 세율 조정(제14조), 제15조② 간주취득, 생애최초 외 감면, 가산세, 등록면허세는 계산하지 않았다. 세액은 원 미만 절사(지방세의 10원 미만 단수 처리는 하지 않음).",
  );

  const first = outParts[0];
  return {
    status: "found",
    asOf,
    input,
    steps,
    summary: {
      base: input.value,
      rate: first.rate,
      heavy: outParts.find((p) => p.heavy !== "none")?.heavy ?? "none",
      acquisitionTax,
      reduction: totalReduction,
      educationTax,
      ruralTax,
      total,
      deadline: nb.date,
      ...(outParts.length > 1 && { parts: outParts }),
    },
    cites,
    notes,
  };
}

/** 질문 모드 도구 입력(snake_case · null 허용) → AcqInput */
export function acqInputFromTool(t: Record<string, any>): AcqInput {
  const n = numberInput;
  const b = booleanInput;
  return {
    acquisitionDate: String(t.acquisition_date ?? ""),
    cause: t.cause,
    property: t.property,
    value: n(t.value) as number,
    wholeHouseValue: n(t.whole_house_value),
    standardValue: n(t.standard_value),
    exclusiveArea: n(t.exclusive_area),
    debt: n(t.debt),
    onerousBracketBasis: t.onerous_bracket_basis ?? undefined,
    houseCount: n(t.house_count),
    adjustedArea: b(t.adjusted_area),
    temporaryTwo: b(t.temporary_two),
    corporate: b(t.corporate),
    donorOneHouse: b(t.donor_one_house),
    inheritOneHouse: b(t.inherit_one_house),
    firstHome: b(t.first_home),
    firstHomeType: t.first_home_type ?? undefined,
    unitRegistered: b(t.unit_registered),
    depopulationArea: b(t.depopulation_area),
    firstHomeEducationTax: n(t.first_home_education_tax),
    metropolitan: b(t.metropolitan),
    redevelopmentArea: b(t.redevelopment_area),
    ruralSmallHouseArea: b(t.rural_small_house_area),
  };
}
