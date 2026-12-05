// 취득세 계산기 골든 테스트 — 구현보다 먼저. 기대값은 지방세법(취득일 시행본) · 농어촌특별세법 · 지방세특례제한법 원문에서 손으로 계산한 것.
// 자료 필요: 지방세법 · 시행령 · 지방세기본법 · 농어촌특별세법 · 시행령 · 지방세특례제한법 · 주택법(npm run fetch:laws).
//
// 세율(지방세법 제11조①, 2025년): 상속 2.8%(농지 2.3%) · 무상 3.5% · 원시 2.8% · 공유물 분할 2.3% · 유상 4%(농지 3%) · 주택 유상 6억 이하 1% · 6~9억 식 · 9억 초과 3%
// 중과(제13조의2): 법인 · 3주택 조정 · 4주택 = 4% + 2%×400% = 12% · 2주택 조정 · 3주택 비조정 = 4% + 2%×200% = 8% · 조정대상지역 시가표준액 3억 이상 주택 증여 = 12%
// 특례(제15조①): 1가구 1주택 상속 · 공유물 분할 = 세율 − 2%
// 지방교육세(제151조①1호): (세율 − 2%) × 20% · 주택 유상은 세율 × 50% × 20% · 제13조의2는 (4% − 2%) × 20% = 0.4%
// 농특세(농특세법 제5조①6호 · 제4조): 표준세율을 2%로 본 취득세액 × 10%(중과 가산은 유지) · 85㎡ 이하 주택 비과세 · 제15조① 특례는 0 · 감면세액의 20%
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  calcAcquisitionTax, parseDeadlineRule, parseEducationRule, parseFirstHomeRule, parseHeavyRule, parseRuralRow, parseStandardRates,
  type AcqFound, type AcqInput, type AcqResult,
} from "../src/calc/acquisitionTax.ts";

function found(r: AcqResult): AcqFound {
  assert.equal(r.status, "found", r.status === "not_available" ? `${r.reason}: ${r.message}` : "");
  return r as AcqFound;
}
const sum = (r: AcqFound) => [r.summary.acquisitionTax, r.summary.educationTax, r.summary.ruralTax, r.summary.total];
const D = "2025-11-01";
const house = (over: Partial<AcqInput> = {}): AcqInput => ({ acquisitionDate: D, cause: "purchase", property: "house", value: 500_000_000, standardValue: 300_000_000, exclusiveArea: 84.9, houseCount: 1, ...over });

describe("조문 읽기(자료 없이)", () => {
  test("표준세율 — 2025년 모양(주택 유상 6~9억은 계산식)", () => {
    const t = `제11조(부동산 취득의 세율)
① 부동산에 대한 취득세는 … 표준세율을 적용하여 계산한 금액을 그 세액으로 한다.
1. 상속으로 인한 취득
가. 농지: 1천분의 23
나. 농지 외의 것: 1천분의 28
2. 제1호 외의 무상취득: 1천분의 35. 다만, 대통령령으로 정하는 비영리사업자의 취득은 1천분의 28로 한다.
3. 원시취득: 1천분의 28
4. 삭제<2014.1.1>
5. 공유물의 분할 또는 … 지분이전으로 인한 취득(등기부등본상 본인 지분을 초과하는 부분의 경우에는 제외한다): 1천분의 23
6. 합유물 및 총유물의 분할로 인한 취득: 1천분의 23
7. 그 밖의 원인으로 인한 취득
가. 농지: 1천분의 30
나. 농지 외의 것: 1천분의 40
8. 제7호나목에도 불구하고 유상거래를 원인으로 주택[…]을 취득하는 경우에는 다음 각 목의 구분에 따른 세율을 적용한다. 이 경우 지분으로 취득한 주택의 취득당시가액(…)은 다음 계산식에 따라 산출한 전체 주택의 취득당시가액으로 한다.<img src="x" alt="img1" >┌──┐│전체 주택의 = 취득 지분의 × 전체 주택의 │└──┘</img>
가. 취득당시가액이 6억원 이하인 주택: 1천분의 10
나. 취득당시가액이 6억원을 초과하고 9억원 이하인 주택: 다음 계산식에 따라 산출한 세율. 이 경우 소수점이하 다섯째자리에서 반올림하여 소수점 넷째자리까지 계산한다.
  <img src="y" alt="img2" >
┌─────────────────────────┐
│(   해당 주택의   ×  2       -   3   ) ×  1     │
│    취득당시가액    ─────            ────│
│                      3억원                 100   │
└─────────────────────────┘
</img>
다. 취득당시가액이 9억원을 초과하는 주택: 1천분의 30
② 제1항제1호ㆍ제2호ㆍ제7호 및 제8호의 부동산이 공유물일 때에는 그 취득지분의 가액을 과세표준으로 하여 각각의 세율을 적용한다.`;
    const r = parseStandardRates(t);
    assert.ok(r);
    assert.deepEqual([r!.inheritFarm, r!.inheritOther, r!.gift, r!.original, r!.partition, r!.otherFarm, r!.otherOther], [2.3, 2.8, 3.5, 2.8, 2.3, 3, 4]);
    assert.equal(r!.house?.kind, "sliding");
    if (r!.house?.kind === "sliding") {
      assert.deepEqual(
        [r!.house.low, r!.house.high, r!.house.lowRate, r!.house.highRate, r!.house.mul, r!.house.divisor, r!.house.minus, r!.house.scale, r!.house.decimals],
        [600_000_000, 900_000_000, 1, 3, 2, 300_000_000, 3, 100, 4],
      );
    }
    assert.equal(r!.fourHouse, false);
  });
  test("표준세율 — 2014~2019년 모양(주택 유상 1 · 2 · 3% 구간)", () => {
    const t = `제11조(부동산 취득의 세율)
① …
1. 상속으로 인한 취득
가. 농지: 1천분의 23
나. 농지 외의 것: 1천분의 28
2. 제1호 외의 무상취득: 1천분의 35. 다만, 대통령령으로 정하는 비영리사업자의 취득은 1천분의 28로 한다.
3. 원시취득: 1천분의 28
5. 공유물의 분할 … : 1천분의 23
6. 합유물 및 총유물의 분할로 인한 취득: 1천분의 23
7. 그 밖의 원인으로 인한 취득
가. 농지: 1천분의 30
나. 농지 외의 것: 1천분의 40
8. 제7호나목에도 불구하고 유상거래를 원인으로 제10조에 따른 취득 당시의 가액이 6억원 이하인 주택을 취득하는 경우에는 1천분의 10의 세율을, 6억원 초과 9억원 이하의 주택을 취득하는 경우에는 1천분의 20의 세율을, 9억원 초과 주택을 취득하는 경우에는 1천분의 30의 세율을 각각 적용한다.
④ 다음 각 호의 어느 하나에 해당하는 경우에는 제1항제8호를 적용하지 아니한다.
1. 주택을 신축 또는 증축한 이후 … 부속토지를 취득하는 경우
2. 대통령령으로 정하는 1세대 4주택 이상에 해당하는 주택을 취득하는 경우`;
    const r = parseStandardRates(t);
    assert.equal(r?.house?.kind, "brackets");
    if (r?.house?.kind === "brackets") assert.deepEqual(r.house.brackets, [{ upTo: 600_000_000, rate: 1 }, { upTo: 900_000_000, rate: 2 }, { upTo: Infinity, rate: 3 }]);
    assert.equal(r!.fourHouse, true);
  });
  test("표준세율 — 2011~2013년 모양(줄바꿈 없음 · 주택 유상 호가 없음) → house 없음", () => {
    const t = `제11조(부동산 취득의 세율) ① … 1. 상속으로 인한 취득가. 농지: 1천분의 23나. 농지 외의 것: 1천분의 282. 제1호 외의 무상취득: 1천분의 35. 다만, 대통령령으로 정하는 비영리사업자의 취득은 1천분의 28로 한다.3. 원시취득: 1천분의 284. 「신탁법」에 따른 … : 1천분의 30. 다만, … 1천분의 25로 한다.5. 공유물의 분할 또는 … 지분이전으로 인한 취득(등기부등본상 본인 지분을 초과하는 부분의 경우에는 제외한다): 1천분의 236. 합유물 및 총유물의 분할로 인한 취득: 1천분의 237. 그 밖의 원인으로 인한 취득가. 농지: 1천분의 30나. 농지 외의 것: 1천분의 40`;
    const r = parseStandardRates(t);
    assert.ok(r);
    assert.equal(r!.house, undefined);
    assert.deepEqual([r!.inheritFarm, r!.inheritOther, r!.gift, r!.original, r!.partition, r!.otherFarm, r!.otherOther], [2.3, 2.8, 3.5, 2.8, 2.3, 3, 4]);
  });
  test("중과 — 제13조의2의 중과기준세율 배수와 호", () => {
    const t = `제13조의2(법인의 주택 취득 등 중과)
① 주택(…)을 유상거래를 원인으로 취득하는 경우로서 다음 각 호의 어느 하나에 해당하는 경우에는 제11조제1항제8호에도 불구하고 다음 각 호에 따른 세율을 적용한다.
1. 법인(…)이 주택을 취득하는 경우: 제11조제1항제7호나목의 세율을 표준세율로 하여 해당 세율에 중과기준세율의 100분의 400을 합한 세율
2. 1세대 2주택(대통령령으로 정하는 일시적 2주택은 제외한다)에 해당하는 주택으로서 … 조정대상지역(…)에 있는 주택을 취득하는 경우 또는 1세대 3주택에 해당하는 주택으로서 조정대상지역 외의 지역에 있는 주택을 취득하는 경우: 제11조제1항제7호나목의 세율을 표준세율로 하여 해당 세율에 중과기준세율의 100분의 200을 합한 세율
3. 1세대 3주택 이상에 해당하는 주택으로서 조정대상지역에 있는 주택을 취득하는 경우 또는 1세대 4주택 이상에 해당하는 주택으로서 조정대상지역 외의 지역에 있는 주택을 취득하는 경우: 제11조제1항제7호나목의 세율을 표준세율로 하여 해당 세율에 중과기준세율의 100분의 400을 합한 세율
② 조정대상지역에 있는 주택으로서 대통령령으로 정하는 일정가액 이상의 주택을 제11조제1항제2호에 따른 무상취득(…)을 원인으로 취득하는 경우에는 제11조제1항제2호에도 불구하고 같은 항 제7호나목의 세율을 표준세율로 하여 해당 세율에 중과기준세율의 100분의 400을 합한 세율을 적용한다. 다만, 1세대 1주택자가 소유한 주택을 배우자 또는 직계존비속이 무상취득하는 등 대통령령으로 정하는 경우는 제외한다.`;
    assert.deepEqual(parseHeavyRule(t), { corp: 400, two: 200, three: 400, gift: 400 });
  });
  test("지방교육세 — 제151조①1호(뺄 세율 · 비율 · 주택 50% · 제13조의2 나목)", () => {
    const t = `제151조(과세표준과 세율)
① 지방교육세는 다음 각 호에 따라 산출한 금액을 그 세액으로 한다.
1. 취득물건(제15조제2항에 해당하는 경우는 제외한다)에 대하여 … 제11조제1항제1호부터 제7호까지와 제12조의 세율(…)에서 1천분의 20을 뺀 세율을 적용하여 산출한 금액(제11조제1항제8호의 경우에는 해당 세율에 100분의 50을 곱한 세율을 적용하여 산출한 금액)의 100분의 20. 다만, 다음 각 목의 어느 하나에 해당하는 경우에는 해당 목에서 정하는 금액으로 한다.
가. 제13조제2항ㆍ제3항ㆍ제6항 또는 제7항에 해당하는 경우: 이 호 각 목 외의 부분 본문의 계산방법으로 산출한 지방교육세액의 100분의 300. 다만, 법인이 제11조제1항제8호에 따른 주택을 취득하는 경우에는 나목을 적용한다.
나. 제13조의2에 해당하는 경우: 제11조제1항제7호나목의 세율에서 중과기준세율을 뺀 세율을 적용하여 산출한 금액의 100분의 20
다. 「지방세특례제한법」, …
2. 이 법 및 지방세감면법령에 따라 납부하여야 할 등록에 대한 등록면허세액의 100분의 20`;
    assert.deepEqual(parseEducationRule(t), { minus: 2, ratio: 20, houseHalf: 50, heavyRatio: 20 });
    assert.deepEqual(parseEducationRule(t.replace(/나\. 제13조의2.*\n/, "")), { minus: 2, ratio: 20, houseHalf: 50, heavyRatio: undefined });
    // 2014년 판의 오타 "100의 50"
    assert.equal(parseEducationRule(t.replace("100분의 50을 곱한", "100의 50을 곱한"))?.houseHalf, 50);
  });
  test("농특세 — 제5조① 표(그림 속 글자)에서 6호 세율 10% · 1호 감면분 20% · '100분의 2로' — 2025년 · 2012년 줄 배치 모두", () => {
    const t25 = `제5조(과세표준과 세율)
①농어촌특별세는 다음 각 호의 과세표준에 대한 세율을 곱하여 계산한 금액을 그 세액으로 한다. <img src="x" alt="i">┌──┬───┬───┐│호별│과세표준 │세율 │├──┼───┼───┤│1   │「조세특례제한법」ㆍ「관세법」ㆍ「지방세법」 및  │100분의 20││    │「지방세특례제한법」에 따라 감면을 받는  │  ││    │소득세ㆍ법인세ㆍ관세ㆍ취득세 또는 등록에 대한 등록면허세의  │  ││    │감면세액(제2호의 경우는 제외한다)  │  ││2   │「조세특례제한법」에 따라 감면받은 이자소득ㆍ배당소득에 대한  │100분의 10││6   │「지방세법」 제11조 및 제12조의 표준세율을 100분의 2로  │100분의 10││    │적용하여 「지방세법」, 「지방세특례제한법」 및  │  ││    │「조세특례제한법」에 따라 산출한 취득세액  │  ││7   │「지방세법」에 따라 납부하여야 할 레저세액  │100분의 20│└──┴───┴───┘</img>
② …`;
    assert.deepEqual(parseRuralRow(t25), { standardAs: 2, acqRatio: 10, reductionRatio: 20 });
    const t12 = `제5조(과세표준과 세율)
①농어촌특별세는 … <img src="x" alt="i">┌──┬───┬────┐│호별│과세표준  │세율  │├──┼───┼────┤│1   │「조세특례제한법」ㆍ「관세법」ㆍ「지방세법」  │ 100분의 20 ││    │및 「지방세특례제한법」에 따라 감면을 받는    │            ││    │소득세ㆍ법인세ㆍ관세ㆍ취득세 또는 등록에      │            ││    │대한 등록면허세의 감면세액(제2호의 경우는     │            ││    │제외한다)                                     │            ││5   │「자본시장과 금융투자업에 관한 법률」         │ 1만분의 15 ││6   │「지방세법」 제11조 및 제12조의 표준세율을    │ 100분의 10 ││    │100분의 2로 적용하여 「지방세법」,            │            ││    │「지방세특례제한법」 및 「조세특례제한법」에  │            ││    │따라 산출한 취득세액                          │            ││7   │「지방세법」에 따라 납부하여야 할 레저세액    │ 100분의 20 │└──┴───┴────┘</img>`;
    assert.deepEqual(parseRuralRow(t12), { standardAs: 2, acqRatio: 10, reductionRatio: 20 });
  });
  test("신고기한 — 2024년 이후(무상 3개월) · 2015년(60일) · 상속 6개월", () => {
    const t24 = `제20조(신고 및 납부) ① 취득세 과세물건을 취득한 자는 그 취득한 날(…)부터 60일[무상취득(상속은 제외한다) 또는 증여자의 채무를 인수하는 부담부 증여로 인한 취득의 경우는 취득일이 속하는 달의 말일부터 3개월, 상속으로 인한 경우는 상속개시일이 속하는 달의 말일부터, 실종으로 인한 경우는 실종선고일이 속하는 달의 말일부터 각각 6개월(외국에 주소를 둔 상속인이 있는 경우에는 각각 9개월)] 이내에 …`;
    assert.deepEqual(parseDeadlineRule(t24), { days: 60, giftMonths: 3, inheritMonths: 6, inheritFromMonthEnd: true });
    const t15 = `제20조(신고 및 납부) ① 취득세 과세물건을 취득한 자는 그 취득한 날(…)부터 60일[상속으로 인한 경우는 상속개시일이 속하는 달의 말일부터, 실종으로 인한 경우는 실종선고일이 속하는 달의 말일부터 각각 6개월(납세자가 외국에 주소를 둔 경우에는 각각 9개월)] 이내에 …`;
    assert.deepEqual(parseDeadlineRule(t15), { days: 60, giftMonths: undefined, inheritMonths: 6, inheritFromMonthEnd: true });
    // 2011년 판: 상속개시일부터(말일 기준 아님)
    const t11 = `제20조(신고 및 납부) ① 취득세 과세물건을 취득한 자는 그 취득한 날부터 60일[상속으로 인한 경우는 상속개시일부터, 실종으로 인한 경우는 실종선고일부터 각각 6개월(납세자가 외국에 주소를 둔 경우에는 각각 9개월)] 이내에 …`;
    assert.deepEqual(parseDeadlineRule(t11), { days: 60, giftMonths: undefined, inheritMonths: 6, inheritFromMonthEnd: false });
  });
  test("생애최초 — 가액 한도 · 일반 주택 공제액 · 기한", () => {
    const t = `제36조의3(생애최초 주택 구입에 대한 취득세 감면)
① 주택 취득일 현재 본인 및 배우자(…)가 주택(…)을 소유한 사실이 없는 경우로서 「지방세법」 제10조의3에 따른 취득 당시의 가액(이하 이 조에서 "취득당시가액"이라 한다)이 12억원 이하인 주택을 유상거래(부담부증여는 제외한다)로 취득하는 경우에는 다음 각 호의 구분에 따라 2025년 12월 31일까지 지방세를 감면(이 경우 「지방세법」 제13조의2의 세율을 적용하지 아니한다)한다. 다만, 취득자가 미성년자인 경우는 제외한다.
1. 다음 각 목의 어느 하나에 해당하는 주택에 대해서는 「지방세법」 제11조제1항제8호의 세율을 적용하여 산출한 취득세액(이하 이 조 및 제36조의5에서 "산출세액"이라 한다)이 300만원 이하인 경우에는 취득세를 면제하고, 산출세액이 300만원을 초과하는 경우에는 산출세액에서 300만원을 공제한다.
가. 전용면적이 60제곱미터 이하이고 …
2. 제1호 외의 주택에 대해서는 산출세액이 200만원 이하인 경우에는 취득세를 면제하고, 산출세액이 200만원을 초과하는 경우에는 산출세액에서 200만원을 공제한다.`;
    assert.deepEqual(parseFirstHomeRule(t), { limitValue: 1_200_000_000, credit: 2_000_000, until: "2025-12-31" });
  });
});

describe("취득세 계산(2025-11-01 취득)", () => {
  test("A1 주택 유상 5억 · 1세대 1주택 · 85㎡ 이하 → 1% · 지방교육세 0.1% · 농특세 0 · 60일 기한", async () => {
    const r = found(await calcAcquisitionTax(house()));
    assert.equal(r.summary.rate, 1);
    assert.deepEqual(sum(r), [5_000_000, 500_000, 0, 5_500_000]);
    assert.equal(r.summary.deadline, "2025-12-31");
    assert.ok(r.cites.some((c) => c.law === "지방세법" && c.article === "제11조"));
    assert.ok(r.cites.some((c) => c.law === "지방세법" && c.article === "제151조"));
    assert.ok(r.cites.some((c) => c.law === "농어촌특별세법" && c.article === "제4조"));
    assert.ok(r.cites.some((c) => c.law === "지방세법" && c.article === "제20조"));
    assert.ok(r.cites.every((c) => /\d{4}-\d{2}-\d{2} 시행본\)$/.test(c.cite)), "모든 인용에 시행본 날짜");
  });
  test("A2 주택 유상 7.5억 · 85㎡ 초과 → 식 (7.5×2/3 − 3)/100 = 2% · 농특세 0.2%", async () => {
    const r = found(await calcAcquisitionTax(house({ value: 750_000_000, exclusiveArea: 101 })));
    assert.equal(r.summary.rate, 2);
    assert.deepEqual(sum(r), [15_000_000, 1_500_000, 1_500_000, 18_000_000]);
  });
  test("A2b 주택 유상 8.2억 → 세율 0.024666… → 소수점 넷째자리 0.0247 = 2.47% · 세액 원 미만 절사", async () => {
    const r = found(await calcAcquisitionTax(house({ value: 820_000_000, exclusiveArea: 101 })));
    assert.equal(r.summary.rate, 2.47);
    assert.equal(r.summary.acquisitionTax, 20_254_000);
    assert.equal(r.summary.educationTax, 2_025_400);
    assert.equal(r.summary.ruralTax, 1_640_000);
  });
  test("A3 주택 유상 10억 · 1세대 2주택 · 조정대상지역 → 8% · 지방교육세 0.4% · 농특세 0.6%(85㎡ 초과) / 0(이하)", async () => {
    const r = found(await calcAcquisitionTax(house({ value: 1_000_000_000, exclusiveArea: 101, houseCount: 2, adjustedArea: true })));
    assert.equal(r.summary.rate, 8);
    assert.equal(r.summary.heavy, "two");
    assert.deepEqual(sum(r), [80_000_000, 4_000_000, 6_000_000, 90_000_000]);
    assert.ok(r.cites.some((c) => c.article === "제13조의2"));
    const s = found(await calcAcquisitionTax(house({ value: 1_000_000_000, exclusiveArea: 84, houseCount: 2, adjustedArea: true })));
    assert.deepEqual(sum(s), [80_000_000, 4_000_000, 0, 84_000_000]);
  });
  test("A4 3주택 조정 · 4주택 비조정 · 법인 → 12% · 농특세 1.0%", async () => {
    for (const over of [{ houseCount: 3, adjustedArea: true }, { houseCount: 4, adjustedArea: false }, { corporate: true }]) {
      const r = found(await calcAcquisitionTax(house({ value: 1_000_000_000, exclusiveArea: 101, ...over })));
      assert.equal(r.summary.rate, 12, JSON.stringify(over));
      assert.deepEqual(sum(r), [120_000_000, 4_000_000, 10_000_000, 134_000_000]);
    }
  });
  test("A5 2주택 조정이라도 일시적 2주택 → 표준세율(10억은 3%) · 3주택 비조정 → 8%", async () => {
    const r = found(await calcAcquisitionTax(house({ value: 1_000_000_000, exclusiveArea: 101, houseCount: 2, adjustedArea: true, temporaryTwo: true })));
    assert.equal(r.summary.rate, 3);
    assert.deepEqual(sum(r), [30_000_000, 3_000_000, 2_000_000, 35_000_000]);
    assert.ok(r.cites.some((c) => c.law === "지방세법 시행령" && c.article === "제28조의5"));
    const s = found(await calcAcquisitionTax(house({ value: 1_000_000_000, exclusiveArea: 101, houseCount: 3, adjustedArea: false })));
    assert.equal(s.summary.rate, 8);
  });
  test("A6 2주택 조정이라도 시가표준액 1억 이하(수도권) → 중과 제외(시행령 제28조의2)", async () => {
    const r = found(await calcAcquisitionTax(house({ value: 150_000_000, exclusiveArea: 59, houseCount: 2, adjustedArea: true, standardValue: 90_000_000, metropolitan: true, redevelopmentArea: false })));
    assert.equal(r.summary.rate, 1);
    assert.ok(r.cites.some((c) => c.law === "지방세법 시행령" && c.article === "제28조의2"));
  });
  test("A7 주택 증여 · 조정대상지역 · 시가표준액 4억 → 12% · 1세대 1주택자의 증여(배우자 · 직계존비속) → 3.5% · 3억 미만 → 3.5% · 비조정 → 3.5%", async () => {
    const base: AcqInput = { acquisitionDate: D, cause: "gift", property: "house", value: 600_000_000, standardValue: 400_000_000, exclusiveArea: 101, adjustedArea: true };
    const r = found(await calcAcquisitionTax(base));
    assert.equal(r.summary.rate, 12);
    assert.equal(r.summary.heavy, "gift");
    assert.deepEqual(sum(r), [72_000_000, 2_400_000, 6_000_000, 80_400_000]);
    assert.ok(r.cites.some((c) => c.law === "지방세법 시행령" && c.article === "제28조의6"));
    const s = found(await calcAcquisitionTax({ ...base, donorOneHouse: true }));
    assert.equal(s.summary.rate, 3.5);
    assert.deepEqual(sum(s), [21_000_000, 1_800_000, 1_200_000, 24_000_000]);
    const t = found(await calcAcquisitionTax({ ...base, standardValue: 250_000_000 }));
    assert.equal(t.summary.rate, 3.5);
    const u = found(await calcAcquisitionTax({ ...base, adjustedArea: false, standardValue: undefined }));
    assert.equal(u.summary.rate, 3.5);
  });
  test("A8 토지 증여 3억(입주권 토지 지분) → 3.5% + 0.3% + 0.2% = 4.0% · 토지 유상 → 4% + 0.4% + 0.2% = 4.6% · 농지 유상 3%", async () => {
    const g = found(await calcAcquisitionTax({ acquisitionDate: D, cause: "gift", property: "land", value: 300_000_000 }));
    assert.deepEqual(sum(g), [10_500_000, 900_000, 600_000, 12_000_000]);
    const p = found(await calcAcquisitionTax({ acquisitionDate: D, cause: "purchase", property: "land", value: 300_000_000 }));
    assert.deepEqual(sum(p), [12_000_000, 1_200_000, 600_000, 13_800_000]);
    const f = found(await calcAcquisitionTax({ acquisitionDate: D, cause: "purchase", property: "farmland", value: 300_000_000 }));
    assert.deepEqual(sum(f), [9_000_000, 600_000, 600_000, 10_200_000]);
  });
  test("A9 상속 주택 5억 → 2.8% · 지방교육세 0.16% · 농특세 0.2% · 기한 말일부터 6개월 / 1가구 1주택 → 0.8%(제15조①) · 농특세 0", async () => {
    const r = found(await calcAcquisitionTax({ acquisitionDate: D, cause: "inheritance", property: "house", value: 500_000_000, exclusiveArea: 101 }));
    assert.equal(r.summary.rate, 2.8);
    assert.deepEqual(sum(r), [14_000_000, 800_000, 1_000_000, 15_800_000]);
    assert.equal(r.summary.deadline, "2026-06-01"); // 2026-05-31이 일요일
    const s = found(await calcAcquisitionTax({ acquisitionDate: D, cause: "inheritance", property: "house", value: 500_000_000, exclusiveArea: 101, inheritOneHouse: true }));
    assert.equal(s.summary.rate, 0.8);
    assert.deepEqual(sum(s), [4_000_000, 800_000, 0, 4_800_000]);
    assert.ok(s.cites.some((c) => c.article === "제15조"));
  });
  test("A10 공유물 분할(토지) 1억 → 0.3% + 0.06% + 0 · 원시취득(건물) 2억 → 2.8% + 0.16% + 0.2%", async () => {
    const p = found(await calcAcquisitionTax({ acquisitionDate: D, cause: "partition", property: "land", value: 100_000_000 }));
    assert.deepEqual(sum(p), [300_000, 60_000, 0, 360_000]);
    const o = found(await calcAcquisitionTax({ acquisitionDate: D, cause: "original", property: "building", value: 200_000_000 }));
    assert.deepEqual(sum(o), [5_600_000, 320_000, 400_000, 6_320_000]);
  });
  test("A11 생애최초 일반 200만원 공제 → 취득세 100만 · 지방교육세 3억 × 1% × 50% × 20% = 30만(제151조①1호 본문 — 정액 공제는 다목의 감면율이 아님) · 농특세 0(84㎡) / 101㎡는 60만 + 감면세액 200만 × 20%", async () => {
    const r = found(await calcAcquisitionTax(house({ acquisitionDate: "2025-06-01", value: 300_000_000, exclusiveArea: 84, firstHome: true })));
    assert.equal(r.summary.reduction, 2_000_000);
    assert.deepEqual(sum(r), [1_000_000, 300_000, 0, 1_300_000]);
    assert.ok(r.cites.some((c) => c.law === "지방세특례제한법" && c.article === "제36조의3"));
    assert.ok(r.notes.some((n) => n.includes("정액 공제") && n.includes("다목")), "교육세를 본문 산식으로 계산한 근거 노트");
    const s = found(await calcAcquisitionTax(house({ acquisitionDate: "2025-06-01", value: 300_000_000, exclusiveArea: 101, firstHome: true })));
    assert.deepEqual(sum(s), [1_000_000, 300_000, 1_000_000, 2_300_000]);
    const t = await calcAcquisitionTax(house({ acquisitionDate: "2025-06-01", value: 1_300_000_000, exclusiveArea: 101, firstHome: true }));
    assert.equal(t.status, "not_available", "가액요건과 감면 선택의 충돌을 알려야 함");
  });
  test("A11b 생애최초 — 지자체 확인값은 선택 덮어쓰기 · 전액 면제 사례만 확인값 필수 · 산식 값 초과는 거부", async () => {
    const o = found(await calcAcquisitionTax(house({ acquisitionDate: "2025-06-01", value: 300_000_000, exclusiveArea: 84, firstHome: true, firstHomeEducationTax: 0 })));
    assert.deepEqual(sum(o), [1_000_000, 0, 0, 1_000_000]);
    assert.ok(o.notes.some((n) => n.includes("덮어썼다")));
    const x = await calcAcquisitionTax(house({ acquisitionDate: "2025-06-01", value: 150_000_000, exclusiveArea: 84, firstHome: true })); // 산출세액 150만 ≤ 200만 → 취득세 면제
    assert.equal(x.status, "not_available");
    assert.deepEqual((x as any).fields, ["firstHomeEducationTax"]);
    const y = found(await calcAcquisitionTax(house({ acquisitionDate: "2025-06-01", value: 150_000_000, exclusiveArea: 84, firstHome: true, firstHomeEducationTax: 0 })));
    assert.deepEqual(sum(y), [0, 0, 0, 0]);
    assert.equal(y.summary.reduction, 1_500_000);
    const z = await calcAcquisitionTax(house({ acquisitionDate: "2025-06-01", value: 300_000_000, exclusiveArea: 84, firstHome: true, firstHomeEducationTax: 300_001 }));
    assert.equal(z.status, "not_available");
  });
  test("A11c 생애최초 + 제13조의3 주택 수 2(주택분 과세 오피스텔 · 분양권 보유) → 제13조의2 미적용(지특법 제36조의3① 괄호) · 조정대상지역 여부 불필요 → 1%", async () => {
    const r = found(await calcAcquisitionTax(house({ acquisitionDate: "2025-06-01", value: 300_000_000, standardValue: 200_000_000, exclusiveArea: 84, houseCount: 2, firstHome: true })));
    assert.equal(r.summary.heavy, "none");
    assert.equal(r.summary.rate, 1);
    assert.deepEqual(sum(r), [1_000_000, 300_000, 0, 1_300_000]);
    assert.ok(r.steps.find((s) => s.key === "allRate")!.formula.includes("제13조의2의 세율을 적용하지 아니한다"));
    assert.ok(r.notes.some((n) => n.includes("주택을 소유한 사실이 없는 경우")), "무주택 판정은 입력자 확인 노트");
    const s = found(await calcAcquisitionTax(house({ acquisitionDate: "2025-06-01", value: 300_000_000, exclusiveArea: 84, houseCount: 3, adjustedArea: true, firstHome: true })));
    assert.equal(s.summary.rate, 1);
    const t = await calcAcquisitionTax(house({ acquisitionDate: "2025-06-01", value: 300_000_000, standardValue: 200_000_000, exclusiveArea: 84, houseCount: 2 }));
    assert.equal(t.status, "not_available", "감면 없이 2주택이면 조정대상지역 여부가 결과를 가른다");
    assert.deepEqual((t as any).fields, ["adjustedArea"]);
  });
  test("A13 주택 증여 — 조정대상지역 여부는 결과를 가를 때만: 시가표준액 3억 미만 · 1세대 1주택자 예외는 묻지 않음, 3억 이상 · 미입력은 요구", async () => {
    const base: AcqInput = { acquisitionDate: D, cause: "gift", property: "house", value: 300_000_000, exclusiveArea: 84 };
    const r = found(await calcAcquisitionTax({ ...base, standardValue: 200_000_000 }));
    assert.equal(r.summary.rate, 3.5);
    assert.deepEqual(sum(r), [10_500_000, 900_000, 0, 11_400_000]);
    assert.ok(r.notes.some((n) => n.includes("조정대상지역 여부를 입력하지 않았으나")));
    const s = found(await calcAcquisitionTax({ ...base, donorOneHouse: true }));
    assert.equal(s.summary.rate, 3.5);
    for (const o of [{ standardValue: 400_000_000 }, {}]) {
      const t = await calcAcquisitionTax({ ...base, ...o });
      assert.equal(t.status, "not_available", JSON.stringify(o));
      assert.deepEqual((t as any).fields, ["adjustedArea"]);
    }
  });
  test("A12 부담부증여 주택(시가인정액 6억 · 채무 2억 · 조정 · 시가표준액 4억 · 수증자 2주택) → 유상 2억 8% + 무상 4억 12% · 무상취득 기한", async () => {
    const r = found(await calcAcquisitionTax({ acquisitionDate: D, cause: "gift", property: "house", value: 600_000_000, debt: 200_000_000, standardValue: 400_000_000, exclusiveArea: 101, adjustedArea: true, houseCount: 2 }));
    assert.deepEqual(sum(r), [64_000_000, 2_400_000, 5_200_000, 71_600_000]);
    assert.equal(r.summary.parts?.length, 2);
    assert.deepEqual(r.summary.parts!.map((p) => [p.base, p.rate]), [[200_000_000, 8], [400_000_000, 12]]);
    assert.ok(r.cites.some((c) => c.law === "지방세법" && c.article === "제7조"));
    assert.ok(r.summary.deadline >= "2026-02-28", "말일부터 3개월(2026-02-28, 토요일이면 다음 영업일)");
    const s = found(await calcAcquisitionTax({ acquisitionDate: D, cause: "gift", property: "house", value: 600_000_000, debt: 200_000_000, standardValue: 400_000_000, exclusiveArea: 101, adjustedArea: true, houseCount: 1 }));
    assert.deepEqual(s.summary.parts!.map((p) => [p.base, p.rate]), [[200_000_000, 1], [400_000_000, 12]]);
  });
});

describe("다른 기준일", () => {
  test("2019-06-01 주택 유상 8억 → 2%(구간) · 지방교육세 0.2% · 농특세 0.2%", async () => {
    const r = found(await calcAcquisitionTax(house({ acquisitionDate: "2019-06-01", value: 800_000_000, exclusiveArea: 101 })));
    assert.equal(r.summary.rate, 2);
    assert.deepEqual(sum(r), [16_000_000, 1_600_000, 1_600_000, 19_200_000]);
  });
  test("2020-07-01(제13조의2 신설 전) 2주택 조정 → 중과 없음 1% · 4주택 → 제11조④의 4%", async () => {
    const r = found(await calcAcquisitionTax(house({ acquisitionDate: "2020-07-01", houseCount: 2, adjustedArea: true })));
    assert.equal(r.summary.rate, 1);
    assert.ok(r.notes.some((n) => n.includes("제13조의2")));
    const s = found(await calcAcquisitionTax(house({ acquisitionDate: "2020-07-01", houseCount: 4, exclusiveArea: 101 })));
    assert.equal(s.summary.rate, 4);
    assert.deepEqual(sum(s), [20_000_000, 2_000_000, 1_000_000, 23_000_000]);
  });
  test("증여 신고기한 — 2024-07-01 · 2023-06-01(2023.1.1.부터 무상취득은 말일부터 3개월) · 2022-06-01 취득은 60일(07-31 일요일 → 08-01)", async () => {
    const r = found(await calcAcquisitionTax({ acquisitionDate: "2024-07-01", cause: "gift", property: "land", value: 100_000_000 }));
    assert.equal(r.summary.deadline, "2024-10-31");
    const s = found(await calcAcquisitionTax({ acquisitionDate: "2023-06-01", cause: "gift", property: "land", value: 100_000_000 }));
    assert.ok(s.summary.deadline >= "2023-10-02", `2023-09-30(토) 다음 영업일이어야 한다: ${s.summary.deadline}`); // 2023-10-02 임시공휴일은 공휴일 표에 없을 수 있다
    const t = found(await calcAcquisitionTax({ acquisitionDate: "2022-06-01", cause: "gift", property: "land", value: 100_000_000 }));
    assert.equal(t.summary.deadline, "2022-08-01");
    assert.ok(t.notes.some((n) => n.includes("2022-07-31")));
  });
});

describe("지원하지 않는 사안 — 예외 없이 not_available", () => {
  test("2011년 전 · 2014년 전 주택 유상(지특법 감면기) · 잘못된 입력 · 주택인데 전용면적 · 주택 수 없음", async () => {
    const a = await calcAcquisitionTax({ acquisitionDate: "2010-06-01", cause: "purchase", property: "land", value: 1 });
    assert.equal(a.status, "not_available");
    assert.equal((a as any).reason, "unsupported_period");
    const b = await calcAcquisitionTax(house({ acquisitionDate: "2012-06-01" }));
    assert.equal(b.status, "not_available");
    assert.equal((b as any).reason, "unsupported_period");
    const c = await calcAcquisitionTax({ acquisitionDate: D, cause: "purchase", property: "land", value: -1 });
    assert.equal((c as any).reason, "invalid_input");
    const d = await calcAcquisitionTax({ acquisitionDate: D, cause: "swap" as any, property: "land", value: 1 });
    assert.equal((d as any).reason, "invalid_input");
    const e = await calcAcquisitionTax({ acquisitionDate: D, cause: "purchase", property: "house", value: 500_000_000, houseCount: 1 });
    assert.equal((e as any).reason, "invalid_input");
    assert.match((e as any).message, /전용면적/);
    const f = await calcAcquisitionTax({ acquisitionDate: D, cause: "purchase", property: "house", value: 500_000_000, exclusiveArea: 84 });
    assert.equal((f as any).reason, "invalid_input");
    assert.match((f as any).message, /주택 수/);
    const g = await calcAcquisitionTax({ acquisitionDate: D, cause: "gift", property: "house", value: 500_000_000, exclusiveArea: 84, adjustedArea: true });
    assert.equal((g as any).reason, "invalid_input");
    assert.match((g as any).message, /시가표준액/);
  });
  test("2011년 토지 유상은 지원(2011-06-01 → 4% · 60일 → 07-31 일요일 → 08-01) · 2011년 상속은 상속개시일부터 6개월(12-01)", async () => {
    const r = found(await calcAcquisitionTax({ acquisitionDate: "2011-06-01", cause: "purchase", property: "land", value: 100_000_000 }));
    assert.equal(r.summary.rate, 4);
    assert.deepEqual(sum(r), [4_000_000, 400_000, 200_000, 4_600_000]);
    assert.equal(r.summary.deadline, "2011-08-01");
    const s = found(await calcAcquisitionTax({ acquisitionDate: "2011-06-01", cause: "inheritance", property: "land", value: 100_000_000 }));
    assert.equal(s.summary.rate, 2.8);
    assert.equal(s.summary.deadline, "2011-12-01");
  });
});
