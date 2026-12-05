// 비교표 프리셋 — 공통 입력 한 벌(거래일 · 시가 · 취득 내역 · 판단 입력)을 받아 열(경우)마다 세 계산기의 입력으로 나눠 조립한다.
//
// 여기에는 숫자 · 세법 판단이 없다. 하는 일은 셋뿐이다: ① 필수 칸 · 숫자 · 날짜 · 선택지 검사(buildPreset), ② 같은 값을 계산기 입력 이름에 맞춰 옮겨 담기(build),
// ③ 계산기가 없는 세목(상속세 · 부담부증여의 양도 부분)과 비교 자체의 한계(자금출처 · 증여추정 · 저가 양수도 · 이월과세 · 보유세 · 가산세 · 감면)를 글로 남기기(limits).
// 판단 입력(1세대1주택 · 조정대상지역 · 주택 수 · 중과 · 인정 채무)은 입력자가 정한 값을 그대로 넘긴다 — 계산기와 같은 원칙(CLAUDE.md 1 · 8).
// 조건부 필수 칸(주택이면 전용면적, 조정대상지역 주택의 증여면 시가표준액)은 취득세 계산기의 입력 조건을 미리 알려 주는 것이지 세법 판단이 아니다.
import { normalizeDate } from "../corpus/corpus.ts";
import type { AcqInput } from "./acquisitionTax.ts";
import type { CgtInput } from "./capitalGains.ts";
import type { CompareFound, CompareInput, Part, Scenario } from "./compare.ts";
import type { GiftInput, GiftRelation } from "./giftTax.ts";
import { booleanInput } from "./input.ts";

export type PresetId = "gift-vs-sale" | "sell-then-cash-vs-gift-house" | "inherit-vs-gift";

export interface PresetField {
  key: string;
  label: string;
  type: "number" | "date" | "select" | "check";
  /** select: [값, 표시] */
  options?: [string, string][];
  required?: boolean;
  help?: string;
}

export type PresetMiss = { status: "not_available"; reason: "invalid_input"; message: string };
/** build의 결과 — 조립한 열과 프리셋 수준의 한계. 조건부 필수 칸이 빠졌으면 not_available(어떤 칸인지 적는다) */
export type PresetBuild = { scenarios: Scenario[]; limits: CompareFound["limits"] } | PresetMiss;

export interface Preset {
  id: PresetId;
  title: string;
  summary: string;
  /** 정비사업 사례 유형 카드 번호(data/case-types/redevelopment.json) */
  caseTypes: string[];
  shared: PresetField[];
  build(shared: Record<string, unknown>): PresetBuild;
}

// ── 공통 입력 읽기(buildPreset이 형을 맞춘 뒤의 값) ──
const num = (s: Record<string, unknown>, k: string): number | undefined => (typeof s[k] === "number" && Number.isFinite(s[k] as number) ? (s[k] as number) : undefined);
const str = (s: Record<string, unknown>, k: string): string | undefined => (typeof s[k] === "string" && s[k] !== "" ? (s[k] as string) : undefined);
const on = (s: Record<string, unknown>, k: string): boolean => booleanInput(s[k]) === true;
const knownFlag = (s: Record<string, unknown>, k: string): boolean | undefined => booleanInput(s[k]);
const won = (n: number) => Math.round(n).toLocaleString("ko-KR");
/** undefined 값 칸을 뺀 입력(계산기 · JSON · 비교에 깨끗이) */
const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
const invalid = (keys: string[]): PresetMiss => ({ status: "not_available", reason: "invalid_input", message: `필요한 칸이 비어 있습니다: ${keys.join(" · ")}` });
const limits = (texts: string[]): CompareFound["limits"] => texts.map((text) => ({ text, source: "preset" as const }));

/** 주택이면 전용면적, 조정대상지역 주택의 증여면 시가표준액 — 취득세 계산기가 invalid_input으로 돌려보낼 칸을 미리 알린다 */
function houseNeeds(house: boolean, adjusted: boolean | undefined, exclusiveArea: number | undefined, standardValue: number | undefined, giftColumn: boolean): PresetMiss | undefined {
  const keys: string[] = [];
  if (house && adjusted === undefined) keys.push("adjustedArea(조정대상지역 여부 — 해당 없음도 직접 선택)");
  if (house && exclusiveArea === undefined) keys.push("exclusiveArea(전용면적 ㎡ — 주택이면 필수, 취득세 계산기 입력)");
  if (house && adjusted && giftColumn && standardValue === undefined) keys.push("standardValue(시가표준액 — 조정대상지역 주택의 증여면 필수, 취득세 계산기 입력)");
  return keys.length ? invalid(keys) : undefined;
}

// ── 칸 정의(프리셋이 같이 쓴다) ──
const F = {
  asOf: (label: string, help?: string): PresetField => ({ key: "asOf", label, type: "date", required: true, ...(help && { help }) }),
  asset: { key: "asset", label: "자산", type: "select", options: [["house", "주택"], ["land", "토지"]], required: true } as PresetField,
  value: (label: string): PresetField => ({ key: "value", label, type: "number", required: true, help: "원 단위. 평가는 끝난 값으로 본다(계산기는 평가하지 않는다)" }),
  acquisitionDate: { key: "acquisitionDate", label: "부모(양도자)의 취득일", type: "date", required: true } as PresetField,
  acquisitionPrice: { key: "acquisitionPrice", label: "부모(양도자)의 실지 취득가액", type: "number", required: true } as PresetField,
  expenses: { key: "expenses", label: "필요경비(자본적지출 + 양도비)", type: "number" } as PresetField,
  exclusiveArea: { key: "exclusiveArea", label: "전용면적(㎡)", type: "number", help: "주택이면 필수 — 취득세 계산기의 농어촌특별세 비과세 판정에 쓴다" } as PresetField,
  standardValue: { key: "standardValue", label: "시가표준액(주택)", type: "number", help: "조정대상지역 주택의 증여면 필수 — 취득세 중과 기준. 유상 중과 예외 판정에도 쓴다" } as PresetField,
  adjustedArea: { key: "adjustedArea", label: "조정대상지역(기준일 현재)", type: "select", options: [["", "미확인"], ["true", "해당"], ["false", "해당 없음"]], help: "취득일에 적용되는 지정 공고와 계약 경과규정을 확인해 선택" } as PresetField,
  redevelopmentArea: { key: "redevelopmentArea", label: "정비구역·사업시행구역 소재", type: "select", options: [["", "미확인"], ["true", "해당"], ["false", "해당 없음"]], help: "저가주택 취득세 중과 제외를 적용할 때 필요" } as PresetField,
  ruralSmallHouseArea: { key: "ruralSmallHouseArea", label: "수도권 밖 도시지역이 아닌 읍·면", type: "select", options: [["", "미확인"], ["true", "해당"], ["false", "해당 없음"]], help: "85㎡ 초과 100㎡ 이하 주택의 농특세 비과세 판단" } as PresetField,
  doneeHouseCount: { key: "doneeHouseCount", label: "취득 뒤 자녀(취득자) 1세대 주택 수", type: "number", required: true, help: "이번 취득을 포함한 수(조합원입주권 · 분양권 · 주택 과세 오피스텔 포함)" } as PresetField,
  relation: { key: "relation", label: "증여자 → 수증자 관계", type: "select", options: [["ascendant", "직계존속(부모 → 자녀)"], ["descendant", "직계비속"], ["spouse", "배우자"], ["other", "그 밖의 친족"], ["none", "타인"]], help: "비우면 ascendant" } as PresetField,
  transferorOneHouse: { key: "transferorOneHouse", label: "증여자가 1세대 1주택자(취득세)", type: "check", help: "배우자·직계존비속 증여의 취득세 중과 제외 판단. 양도세 비과세와 별도" } as PresetField,
  transferorCgtExempt: { key: "transferorCgtExempt", label: "양도 주택의 1세대 1주택 비과세 요건 충족(양도세)", type: "check", help: "보유·거주기간 등 양도소득세 비과세 요건을 확인한 경우에만 선택" } as PresetField,
  residenceYears: { key: "residenceYears", label: "부모의 거주기간(년)", type: "number", help: "1세대1주택 장기보유특별공제 표 2용" } as PresetField,
  cgtHeavy: { key: "cgtHeavy", label: "양도세 다주택 중과", type: "select", options: [["none", "없음"], ["two", "1세대 2주택"], ["three", "1세대 3주택 이상"]], help: "비우면 none — 유예 · 제외 판단은 입력자" } as PresetField,
  debt: { key: "debt", label: "인수 채무(부담부증여)", type: "number", help: "0보다 크면 부담부증여 열이 생긴다 — 인정되는 채무액을 넣는다" } as PresetField,
  priorGiftsValue: { key: "priorGiftsValue", label: "10년 내 같은 증여자에게서 받은 증여재산가액", type: "number", help: "있으면 그 산출세액 · 이미 받은 공제도 함께 넣는다(합산 · 기납부세액 공제)" } as PresetField,
  priorGiftsTax: { key: "priorGiftsTax", label: "종전 증여의 공제 대상 산출세액(중복 제외)", type: "number", help: "신고세액공제 전 세액. 재차증여 신고서의 산출세액을 단순 합산하지 않음" } as PresetField,
  priorGiftsDeduction: { key: "priorGiftsDeduction", label: "합산할 종전 증여에 적용된 증여재산공제", type: "number", help: "이미 받은 공제 중 이번 합산에 포함되는 금액. 합산 대상이면 0도 입력" } as PresetField,
  priorGiftsTaxBase: { key: "priorGiftsTaxBase", label: "납부세액공제 한도 계산용 종전 과세표준", type: "number", help: "상증세법 제58조 한도 산식에 넣을 금액. 합산 대상이면 0도 입력" } as PresetField,
  deductionUsed: { key: "deductionUsed", label: "10년 내 이미 받은 증여재산공제", type: "number", help: "종전 증여가 있을 때 필수(없으면 0)" } as PresetField,
  recipientMinor: { key: "recipientMinor", label: "수증자가 미성년자", type: "check" } as PresetField,
  inheritOneHouse: { key: "inheritOneHouse", label: "1가구 1주택 상속(취득세 특례)", type: "check", help: "판단은 입력자" } as PresetField,
  inheritBase: { key: "inheritBase", label: "상속 취득세 과세표준(시가표준액)", type: "number", required: true, help: "상속 취득의 과세표준은 시가표준액(취득세 계산기 입력 설명) — 입력자가 확인한 값" } as PresetField,
};

/** 무상취득 과세표준이 시가인정액이 된 날(지방세법 제10조의2 시행). 그 전은 신고가액(시가표준액 하한) — 프리셋은 시가표준액을 쓰고 가정에 적는다 */
const GIFT_BASE_MARKET_FROM = "2023-01-01";
/** 취득세 계산기의 donorOneHouse는 "1세대 1주택자의 주택을 배우자 · 직계존비속이 무상취득"이라는 두 조건을 합친 입력 — 수증자 관계가 그 밖이면 넘기지 않는다 */
const CLOSE_KIN: GiftRelation[] = ["spouse", "ascendant", "descendant"];

/** 증여 열을 만들기 전에 필요한 입력(종전 증여가 있으면 산출세액 · 이미 받은 공제, 2023년 전 증여면 시가표준액) */
function giftNeeds(s: Record<string, unknown>): PresetMiss | undefined {
  const miss = (message: string): PresetMiss => ({ status: "not_available", reason: "invalid_input", message });
  if ((num(s, "priorGiftsValue") ?? 0) > 0 && num(s, "deductionUsed") === undefined) {
    return miss("종전 증여가 있으면 10년 내 이미 받은 증여재산공제(deductionUsed, 없으면 0)를 입력해 주세요. 합산 대상의 산출세액·공제액·과세표준도 증여세 계산기에서 확인합니다.");
  }
  if ((str(s, "asOf") ?? "") < GIFT_BASE_MARKET_FROM && num(s, "standardValue") === undefined) {
    return miss(`${GIFT_BASE_MARKET_FROM} 전 증여의 취득세 과세표준은 시가인정액이 아니라 신고가액(시가표준액 하한)입니다 — 시가표준액(standardValue)이 필요합니다.`);
  }
  return undefined;
}

/** 증여 열(증여세 + 증여 취득세) — 세 프리셋이 같이 쓴다. giftNeeds를 먼저 통과한 입력만 받는다 */
function giftColumn(s: Record<string, unknown>, asset: "house" | "land", value: number, id = "gift", label = "증여"): Scenario {
  const asOf = str(s, "asOf")!;
  const relation = (str(s, "relation") ?? "ascendant") as GiftRelation;
  const closeKin = CLOSE_KIN.includes(relation);
  const donorOne = on(s, "transferorOneHouse");
  const pre2023 = asOf < GIFT_BASE_MARKET_FROM;
  const standardValue = num(s, "standardValue");
  const acqValue = pre2023 ? standardValue! : value;
  const giftIn: GiftInput = clean({
    giftDate: asOf, value, relation, recipientMinor: on(s, "recipientMinor") || undefined,
    priorGiftsValue: num(s, "priorGiftsValue"), priorGiftsTax: num(s, "priorGiftsTax"), deductionUsed: num(s, "deductionUsed"),
    priorGiftsDeduction: num(s, "priorGiftsDeduction"), priorGiftsTaxBase: num(s, "priorGiftsTaxBase"),
  });
  const acqIn: AcqInput = clean({
    acquisitionDate: asOf, cause: "gift", property: asset, value: acqValue,
    exclusiveArea: num(s, "exclusiveArea"), standardValue, adjustedArea: knownFlag(s, "adjustedArea"), redevelopmentArea: knownFlag(s, "redevelopmentArea"), donorOneHouse: donorOne && closeKin ? true : undefined,
    ruralSmallHouseArea: knownFlag(s, "ruralSmallHouseArea"),
  });
  return {
    id, label,
    parts: [{ calc: "gift", payer: "donee", input: giftIn }, { calc: "acq", payer: "donee", input: acqIn }],
    assumptions: [
      pre2023
        ? `증여재산가액 = 입력한 시가 ${won(value)}원 · 취득세 과세표준 = 시가표준액 ${won(acqValue)}원(${GIFT_BASE_MARKET_FROM} 전 무상취득은 신고가액 — 시가표준액으로 둔다)`
        : `증여재산가액 · 취득세 과세표준(시가인정액) = 입력한 시가 ${won(value)}원`,
      "수증자는 거주자 · 기한 내 신고(증여세 계산기 기본값)",
      `증여자 1세대 1주택자 ${donorOne ? (closeKin ? "해당(수증자가 배우자 · 직계존비속 → 조정대상지역 증여 중과 제외 대상)" : "해당이나 수증자가 배우자 · 직계존비속이 아니어서 중과 제외를 적용하지 않음") : "해당 없음"} · 조정대상지역 ${on(s, "adjustedArea") ? "해당" : "해당 없음"}(입력)`,
    ],
  };
}

const COMMON_LIMITS = ["보유세(재산세 · 종합부동산세) · 가산세 · 감면은 반영하지 않았다.", "재산 평가(시가 · 시가인정액 · 시가표준액)는 입력값이다 — 계산기는 평가하지 않는다."];

const giftVsSale: Preset = {
  id: "gift-vs-sale",
  title: "자녀에게 넘기기 — 증여 · 매매 · 부담부증여",
  summary: "같은 주택 · 토지를 자녀에게 증여로 넘길 때(증여세 + 취득세), 매매로 넘길 때(부모 양도세 + 자녀 취득세), 채무를 끼워 넘길 때(증여세 + 취득세, 양도 부분은 계산기 없음)의 세액을 같은 기준일 시행본으로 나란히 본다.",
  caseTypes: ["R08", "R10"],
  shared: [
    F.asOf("거래일(증여일 = 양도일 = 취득일)"), F.asset, F.value("시가(= 증여재산가액 = 매매가)"), F.acquisitionDate, F.acquisitionPrice, F.expenses,
    F.exclusiveArea, F.ruralSmallHouseArea, F.standardValue, F.adjustedArea, F.redevelopmentArea, F.doneeHouseCount, F.relation, F.transferorOneHouse, F.transferorCgtExempt, F.residenceYears, F.cgtHeavy, F.debt, F.priorGiftsValue, F.priorGiftsTax, F.priorGiftsDeduction, F.priorGiftsTaxBase, F.deductionUsed, F.recipientMinor,
  ],
  build(s) {
    const asOf = str(s, "asOf")!;
    const asset = str(s, "asset") as "house" | "land";
    const value = num(s, "value")!;
    const doneeHouseCount = num(s, "doneeHouseCount")!;
    const need = houseNeeds(asset === "house", knownFlag(s, "adjustedArea"), num(s, "exclusiveArea"), num(s, "standardValue"), true) ?? giftNeeds(s);
    if (need) return need;
    // 양도세의 oneHouse는 "그 양도 자산이 1세대1주택 비과세 대상"이라는 뜻 — 토지에는 넘기지 않는다(1세대 1주택자가 토지를 팔아도 비과세가 아니다)
    const oneHouse = asset === "house" && on(s, "transferorCgtExempt") ? true : undefined;
    const heavy = (str(s, "cgtHeavy") ?? "none") as NonNullable<CgtInput["heavy"]>;
    const debt = num(s, "debt") ?? 0;

    const gift = giftColumn(s, asset, value);
    const cgtIn: CgtInput = clean({
      asset, transferDate: asOf, acquisitionDate: str(s, "acquisitionDate")!, transferPrice: value, acquisitionPrice: num(s, "acquisitionPrice")!,
      expenses: num(s, "expenses"), residenceYears: num(s, "residenceYears"), oneHouse, heavy,
    });
    const acqBuy: AcqInput = clean({
      acquisitionDate: asOf, cause: "purchase", property: asset, value,
      exclusiveArea: num(s, "exclusiveArea"), standardValue: num(s, "standardValue"), adjustedArea: knownFlag(s, "adjustedArea"), redevelopmentArea: knownFlag(s, "redevelopmentArea"), houseCount: doneeHouseCount,
      ruralSmallHouseArea: knownFlag(s, "ruralSmallHouseArea"),
    });
    const heavyLabel = heavy === "none" ? "없음" : heavy === "two" ? "1세대 2주택" : "1세대 3주택 이상";
    const sale: Scenario = {
      id: "sale", label: "매매",
      parts: [{ calc: "cgt", payer: "transferor", input: cgtIn }, { calc: "acq", payer: "acquirer", input: acqBuy }],
      assumptions: [
        `매매가 · 취득세 과세표준 = 입력한 시가 ${won(value)}원 — 대가가 실제로 오간 것으로 둔다`,
        `양도자 1세대 1주택 비과세 ${asset === "house" ? (oneHouse ? "대상" : "대상 아님") : "대상 아님(토지)"} · 다주택 중과 ${heavyLabel} · 취득 뒤 자녀 1세대 ${doneeHouseCount}주택(입력)`,
      ],
    };
    const scenarios: Scenario[] = [gift, sale];
    if (debt > 0) {
      const giftPart = gift.parts[0] as Extract<Part, { calc: "gift" }>;
      const acqPart = gift.parts[1] as Extract<Part, { calc: "acq" }>;
      scenarios.push({
        id: "onerous-gift", label: "부담부증여",
        parts: [
          { calc: "gift", payer: "donee", input: { ...giftPart.input, debt } },
          { calc: "acq", payer: "donee", input: { ...acqPart.input, debt, houseCount: doneeHouseCount } },
          { calc: "none", payer: "transferor", tax: "cgt_onerous_gift", note: "부담부증여의 양도 부분(채무액)은 취득가액 · 필요경비 안분(소득세법 시행령 제159조)이 계산기에 없어 계산하지 않는다 — 열 합계 없음" },
        ],
        assumptions: [
          `증여재산가액 ${won(value)}원 중 인수 채무 ${won(debt)}원은 유상(양도) 부분, 나머지 ${won(value - debt)}원은 무상 부분 — 입력한 채무를 인정되는 금액으로 본다`,
          `취득세 유상 부분의 1세대 주택 수 ${doneeHouseCount}(입력)`,
        ],
      });
    }
    return {
      scenarios,
      limits: limits([
        "매매대금 · 채무 상환의 자금출처는 보지 않았다.",
        "직계존비속 간 양도의 증여추정(상속세 및 증여세법 제44조)과 그 반증은 판단하지 않았다 — 매매 열은 대가가 실제로 오간 것으로 둔다.",
        "저가 양수도(시가와 대가의 차이에 따른 증여 · 부당행위계산)는 계산하지 않았다 — 매매가 = 시가로 둔다.",
        "이월과세(소득세법 제97조의2 — 수증자가 뒷날 양도할 때 증여자의 취득가액을 쓰는 것)는 계산하지 않았다.",
        ...COMMON_LIMITS,
      ]),
    };
  },
};

const sellThenCashVsGiftHouse: Preset = {
  id: "sell-then-cash-vs-gift-house",
  title: "팔고 현금 증여 · 주택 증여",
  summary: "부모가 주택을 팔아(양도세) 남은 돈을 자녀에게 현금으로 줄 때(증여세)와, 주택을 그대로 증여할 때(증여세 + 취득세)의 세액을 같은 기준일 시행본으로 나란히 본다. 현금 증여액은 양도가액에서 양도세 합계를 뺀 값을 앞 칸에서 이어받는다.",
  caseTypes: ["R09"],
  shared: [
    F.asOf("거래일(양도일 = 증여일)"), F.value("시가(= 매매가 = 증여재산가액)"), F.acquisitionDate, F.acquisitionPrice, F.expenses,
    { ...F.exclusiveArea, required: true }, F.ruralSmallHouseArea, F.standardValue, F.adjustedArea, F.relation, F.transferorOneHouse, F.transferorCgtExempt, F.residenceYears, F.cgtHeavy, F.priorGiftsValue, F.priorGiftsTax, F.priorGiftsDeduction, F.priorGiftsTaxBase, F.deductionUsed, F.recipientMinor,
  ],
  build(s) {
    const asOf = str(s, "asOf")!;
    const value = num(s, "value")!;
    const need = houseNeeds(true, knownFlag(s, "adjustedArea"), num(s, "exclusiveArea"), num(s, "standardValue"), true) ?? giftNeeds(s);
    if (need) return need;
    const oneHouse = on(s, "transferorCgtExempt");
    const heavy = (str(s, "cgtHeavy") ?? "none") as NonNullable<CgtInput["heavy"]>;
    const cgtIn: CgtInput = clean({
      asset: "house", transferDate: asOf, acquisitionDate: str(s, "acquisitionDate")!, transferPrice: value, acquisitionPrice: num(s, "acquisitionPrice")!,
      expenses: num(s, "expenses"), residenceYears: num(s, "residenceYears"), oneHouse, heavy,
    });
    const house = giftColumn(s, "house", value, "gift-house", "주택 증여");
    const giftPart = house.parts[0] as Extract<Part, { calc: "gift" }>;
    const cash: Scenario = {
      id: "sell-then-cash", label: "팔고 현금 증여",
      parts: [
        { calc: "cgt", payer: "transferor", input: cgtIn },
        // value 0은 자리만 — 앞 part(양도세)의 순수익(양도가액 − 세액 합계)을 이어받는다
        { calc: "gift", payer: "donee", input: { ...giftPart.input, value: 0 }, from: { part: 0, take: "netProceeds", into: "value" } },
      ],
      assumptions: [
        `양도가액 = 입력한 시가 ${won(value)}원 · 양도자 1세대 1주택 ${oneHouse ? "해당" : "해당 없음"}(입력)`,
        "현금 증여액 = 양도가액 − 양도소득세 합계(지방소득세 포함) — 앞 칸에서 이어받는다. 입력한 필요경비는 양도세 계산에만 쓰고 현금에서 빼지 않았다",
      ],
    };
    return {
      scenarios: [cash, house],
      limits: limits([
        "수증자가 뒷날 양도할 때의 이월과세(소득세법 제97조의2) · 취득가액은 계산하지 않았다.",
        "현금 증여액 = 양도가액 − 양도소득세(지방소득세 포함)로 두었다 — 필요경비 · 중개수수료 · 채무 상환 등 다른 지출은 현금에서 빼지 않았다(필요경비는 양도세 계산에만 반영).",
        ...COMMON_LIMITS,
      ]),
    };
  },
};

const inheritVsGift: Preset = {
  id: "inherit-vs-gift",
  title: "상속 · 생전 증여",
  summary: "같은 재산을 상속으로 받을 때(취득세 — 상속세 계산기는 없음)와 생전에 증여받을 때(증여세 + 취득세)의 취득 단계 세액을 같은 기준일 시행본으로 나란히 본다. 상속 열의 합계는 상속세가 빠져 비어 있다.",
  caseTypes: ["R03", "R07"],
  shared: [
    F.asOf("기준일(상속개시일 = 증여일로 두고 견준다)"), F.asset, F.value("시가(= 증여재산가액)"), F.inheritBase, F.exclusiveArea, F.ruralSmallHouseArea, F.standardValue, F.adjustedArea,
    F.relation, F.inheritOneHouse, F.transferorOneHouse, F.priorGiftsValue, F.priorGiftsTax, F.priorGiftsDeduction, F.priorGiftsTaxBase, F.deductionUsed, F.recipientMinor,
  ],
  build(s) {
    const asOf = str(s, "asOf")!;
    const asset = str(s, "asset") as "house" | "land";
    const value = num(s, "value")!;
    const inheritBase = num(s, "inheritBase")!;
    const need = houseNeeds(asset === "house", knownFlag(s, "adjustedArea"), num(s, "exclusiveArea"), num(s, "standardValue"), true) ?? giftNeeds(s);
    if (need) return need;
    const inheritOneHouse = on(s, "inheritOneHouse");
    const acqIn: AcqInput = clean({ acquisitionDate: asOf, cause: "inheritance", property: asset, value: inheritBase, exclusiveArea: num(s, "exclusiveArea"), ruralSmallHouseArea: knownFlag(s, "ruralSmallHouseArea"), inheritOneHouse: inheritOneHouse || undefined });
    const inherit: Scenario = {
      id: "inherit", label: "상속",
      parts: [
        { calc: "acq", payer: "heir", input: acqIn },
        { calc: "none", payer: "heir", tax: "inheritance", note: "상속세 계산기 없음 — 상속공제 · 세율 · 신고세액공제는 계산하지 않는다" },
      ],
      assumptions: [
        `상속 취득세 과세표준 = 입력한 ${won(inheritBase)}원(시가표준액은 입력자가 확인)`,
        `1가구 1주택 상속 특례 ${inheritOneHouse ? "적용" : "적용 안 함"}(입력)`,
      ],
    };
    return {
      scenarios: [inherit, giftColumn(s, asset, value, "gift", "생전 증여")],
      limits: limits([
        "상속세 계산기가 없어 상속 열의 합계는 비어 있다 — 취득세만 보인다.",
        "상속과 증여를 같은 날(기준일)로 두고 견준다 — 실제 상속개시일의 시행본 · 평가액은 다를 수 있다.",
        ...COMMON_LIMITS,
      ]),
    };
  },
};

export const PRESETS: Preset[] = [giftVsSale, sellThenCashVsGiftHouse, inheritVsGift];

/**
 * 프리셋 id와 공통 입력(화면 · API에서 온 날것) → CompareInput. 필수 칸이 비었거나 숫자 · 날짜 · 선택지가 틀리면 not_available(invalid_input)로 어떤 칸인지 적는다.
 * 숫자는 "600,000,000" 같은 문자열도 받고, check는 true · "true" · 1 · "on"을 켠 것으로 본다. 모르는 칸은 무시한다. 세법 판단은 하지 않는다.
 */
export function buildPreset(id: string, shared: Record<string, unknown>): CompareInput | PresetMiss {
  const preset = PRESETS.find((p) => p.id === id);
  if (!preset) return { status: "not_available", reason: "invalid_input", message: `모르는 프리셋 "${id}" — ${PRESETS.map((p) => p.id).join(" · ")} 중 하나여야 합니다.` };
  const typed: Record<string, string | number | boolean | null> = {};
  const missing: string[] = [];
  const bad: string[] = [];
  const src = shared && typeof shared === "object" ? shared : {};
  for (const f of preset.shared) {
    const raw = src[f.key];
    if (raw === undefined || raw === null || raw === "") {
      if (f.required) missing.push(`${f.key}(${f.label})`);
      continue;
    }
    switch (f.type) {
      case "number": {
        const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.replace(/[,\s]/g, "")) : NaN;
        if (!Number.isFinite(n) || n < 0) bad.push(`${f.key}(${f.label}): 0 이상의 숫자여야 합니다(받은 값: ${String(raw)})`);
        else typed[f.key] = n;
        break;
      }
      case "date": {
        const d = normalizeDate(String(raw));
        if (!d) bad.push(`${f.key}(${f.label}): 날짜(YYYY-MM-DD)로 읽지 못했습니다(받은 값: ${String(raw)})`);
        else typed[f.key] = d;
        break;
      }
      case "select": {
        const v = String(raw);
        if (!f.options?.some(([k]) => k === v)) bad.push(`${f.key}(${f.label}): ${(f.options ?? []).map(([k]) => k).join(" · ")} 중 하나여야 합니다(받은 값: ${v})`);
        else typed[f.key] = v;
        break;
      }
      case "check": {
        const value = booleanInput(raw === 1 ? true : raw === 0 ? false : raw);
        if (typeof value !== "boolean") bad.push(`${f.key}(${f.label}): 참 또는 거짓으로 입력해 주세요`);
        else typed[f.key] = value;
        break;
      }
    }
  }
  if (missing.length || bad.length) {
    const parts = [missing.length ? `필요한 칸이 비어 있습니다: ${missing.join(" · ")}` : "", bad.length ? `잘못된 칸: ${bad.join(" / ")}` : ""].filter(Boolean);
    return { status: "not_available", reason: "invalid_input", message: parts.join(" — ") };
  }
  const b = preset.build(typed);
  if ("status" in b) return b;
  return { title: preset.title, presetId: preset.id, shared: typed, baseline: b.scenarios[0]?.id, scenarios: b.scenarios };
}
