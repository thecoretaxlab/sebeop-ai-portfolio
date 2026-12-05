// 양도소득세 계산기 골든 테스트 — 구현보다 먼저 쓴다(CLAUDE.md 작업 방식). 기대값은 조문(기준일 시행본)에서 손으로 계산한 것이다.
// 원칙: 세율표 · 공제표 · 기본공제 · 고가주택 기준은 코드가 양도일 시행본 원문에서 읽는다(기억 · 상수가 아니라). 읽지 못하면 "확인할 수 없음".
// 자료 필요: 소득세법 · 시행령 · 지방세법(npm run fetch:laws). 표 해석 단위 테스트는 자료 없이 돈다.
//
// 손계산 근거(2024-07-01 양도 기준, 소득세법 제55조제1항 2023.1.1. 시행 세율표):
//   1,400만 이하 6% · 5,000만 15%(누진공제 126만) · 8,800만 24%(576만) · 1.5억 35%(1,544만) · 3억 38%(1,994만) · 5억 40%(2,594만) · 10억 42%(3,594만) · 초과 45%(6,594만)
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  calcCapitalGains,
  parseDeductionTables,
  parseKoreanWon,
  parseRateTable,
  progressiveTax,
  yearsBetween,
  type CgtFound,
  type CgtResult,
} from "../src/calc/capitalGains.ts";

function found(r: CgtResult): CgtFound {
  assert.equal(r.status, "found", r.status === "not_available" ? `${r.reason}: ${r.message}` : "");
  return r as CgtFound;
}
const step = (r: CgtFound, key: string) => {
  const s = r.steps.find((x) => x.key === key);
  assert.ok(s, `단계 ${key}가 없다: ${r.steps.map((x) => x.key).join(", ")}`);
  return s!;
};

describe("표 해석(자료 없이)", () => {
  test("한글 금액 → 원", () => {
    assert.equal(parseKoreanWon("1,400만원"), 14_000_000);
    assert.equal(parseKoreanWon("1천200만원"), 12_000_000);
    assert.equal(parseKoreanWon("1억5천만원"), 150_000_000);
    assert.equal(parseKoreanWon("8천800만원"), 88_000_000);
    assert.equal(parseKoreanWon("3억원"), 300_000_000);
    assert.equal(parseKoreanWon("10억원"), 1_000_000_000);
    assert.equal(parseKoreanWon("12억원"), 1_200_000_000);
    assert.equal(parseKoreanWon("250만원"), 2_500_000);
    assert.equal(parseKoreanWon("84만원"), 840_000);
    assert.equal(parseKoreanWon("만원"), undefined);
  });

  test("세율표(선으로 그린 표) → 구간. 두 줄로 그린 행('초과' 줄 + '이하' 줄)을 한 행으로 읽고, 마지막 행은 '초과'(열린 구간)", () => {
    const box =
      "①세율 <개정 2022.12.31>┌───┬────┐│종합소득 │세 율 ││과세표준 │ │├───┼────┤│1,400만원 이하 │과세표준의 6퍼센트 │├───┼────┤│1,400만원 초과 │84만원 + (1,400만원을 초과하는 금액의 15퍼센트) ││5,000만원 이하 │ │├───┼────┤│5,000만원 초과 │624만원 + (5,000만원을 초과하는 금액의 24퍼센트) │└───┴────┘";
    assert.deepEqual(parseRateTable(box, "2024-07-01")?.brackets, [
      { upTo: 14_000_000, rate: 6 },
      { upTo: 50_000_000, rate: 15 },
      { upTo: Infinity, rate: 24 },
    ]);
    const old = box.replace("과세표준의 6퍼센트", "과세표준의 100분의 6").replace("15퍼센트", "100분의 15").replace("24퍼센트", "100분의 24");
    assert.deepEqual(parseRateTable(old, "2024-07-01")?.brackets.map((b) => b.rate), [6, 15, 24], "100분의 N 표기");
    const unclosed = box.replace("│5,000만원 초과 │624만원 + (5,000만원을 초과하는 금액의 24퍼센트) │", "");
    assert.equal(parseRateTable(unclosed, "2024-07-01"), undefined, "마지막 행이 '초과'가 아니면 해석하지 않는다");
    assert.equal(parseRateTable("표가 없는 글", "2024-07-01"), undefined);
  });

  test("세율표 — 기간이 다른 표가 둘이면 기준일이 든 표를 고른다(2010년 시행본 모양)", () => {
    const t1 = "┌─┬─┐│과세표준│세율│├─┼─┤│1천200만원 이하 │과세표준의 100분의 6│├─┼─┤│1천200만원 초과 │72만원＋(1천200만원을 초과하는 금액의 100분의 35)│└─┴─┘";
    const t2 = "┌─┬─┐│과세표준│세율│├─┼─┤│1천200만원 이하 │과세표준의 100분의 6│├─┼─┤│1천200만원 초과 │72만원＋(1천200만원을 초과하는 금액의 100분의 33)│└─┴─┘";
    const text = `① 세율은 다음과 같다.\n1. 2010년 1월 1일부터 2011년 12월 31일까지의 기간에 발생하는 소득${t1}\n2. 2012년 1월 1일 이후 발생하는 소득${t2}`;
    assert.deepEqual(parseRateTable(text, "2010-06-01")?.brackets, [{ upTo: 12_000_000, rate: 6 }, { upTo: Infinity, rate: 35 }]);
    assert.deepEqual(parseRateTable(text, "2012-06-01")?.brackets, [{ upTo: 12_000_000, rate: 6 }, { upTo: Infinity, rate: 33 }]);
    assert.equal(parseRateTable(text, "2009-06-01"), undefined, "어느 기간에도 들지 않으면 고르지 않는다");
  });

  test("장기보유특별공제 표 1 · 표 2(보유 · 거주 네 칸, 거주 2년 행이 안쪽 줄로 끼어 있음)", () => {
    const text =
      "② …표 1┌──┬──┐│보유기간│공제율│├──┼──┤│3년 이상 4년 미만 │100분의 6 │├──┼──┤│4년 이상 5년 미만 │100분의 8 │├──┼──┤│15년 이상 │100분의 30│└──┴──┘" +
      "표 2┌──┬──┬──┬──┐│보유기간 │공제율 │거주기간 │공제율 │├──┼──┼──┼──┤│3년 이상 4년 미만 │100분의 12│2년 이상 3년 미만 │100분의 8 ││ │ │(보유기간 3년 이상에 │ ││ │ │한정함) │ ││ │ ├──┼──┤│ │ │3년 이상 4년 미만 │100분의 12│├──┼──┼──┼──┤│4년 이상 5년 미만 │100분의 16│4년 이상 5년 미만 │100분의 16│├──┼──┼──┼──┤│10년 이상 │100분의 40│10년 이상 │100분의 40│└──┴──┴──┴──┘";
    const d = parseDeductionTables(text);
    assert.deepEqual(d?.table1, [{ minYears: 3, rate: 6 }, { minYears: 4, rate: 8 }, { minYears: 15, rate: 30 }]);
    assert.deepEqual(d?.table2?.hold, [{ minYears: 3, rate: 12 }, { minYears: 4, rate: 16 }, { minYears: 10, rate: 40 }]);
    assert.deepEqual(d?.table2?.reside, [{ minYears: 2, rate: 8 }, { minYears: 3, rate: 12 }, { minYears: 4, rate: 16 }, { minYears: 10, rate: 40 }]);
  });

  test("보유기간은 취득일부터 양도일까지 만으로(같은 날짜면 그 해를 채운 것)", () => {
    assert.equal(yearsBetween("2020-03-05", "2023-03-05"), 3);
    assert.equal(yearsBetween("2020-03-05", "2023-03-04"), 2);
    assert.equal(yearsBetween("2023-06-10", "2024-03-01"), 0);
    assert.equal(yearsBetween("2012-01-10", "2019-05-01"), 7);
  });

  test("누진세율 계산 — 2023년 표로 3억9,110만원 → 1억3,050만원, 중과 20%p를 더하면 구간마다 더해진다", () => {
    const b = [
      { upTo: 14_000_000, rate: 6 }, { upTo: 50_000_000, rate: 15 }, { upTo: 88_000_000, rate: 24 }, { upTo: 150_000_000, rate: 35 },
      { upTo: 300_000_000, rate: 38 }, { upTo: 500_000_000, rate: 40 }, { upTo: 1_000_000_000, rate: 42 }, { upTo: Infinity, rate: 45 },
    ];
    assert.equal(progressiveTax(391_100_000, b), 130_500_000);
    assert.equal(progressiveTax(100_000_000, b, 20), 39_560_000);
    assert.equal(progressiveTax(0, b), 0);
  });
});

describe("양도소득세 계산(2024-07-01 양도 · 조문에서 읽은 표)", () => {
  test("T1 주택 일반 · 9년 보유 · 실지거래가액 — 세율표 · 표 1을 2023.1.1. 시행본에서 읽는다", async () => {
    const r = found(await calcCapitalGains({ asset: "house", transferDate: "2024-07-01", acquisitionDate: "2015-03-10", transferPrice: 1_000_000_000, acquisitionPrice: 500_000_000, expenses: 20_000_000 }));
    assert.equal(r.asOf, "2024-07-01");
    assert.equal(step(r, "gain").amount, 480_000_000);
    assert.equal(step(r, "ltDeduction").amount, 86_400_000); // 9년 → 표 1 18%
    assert.equal(step(r, "income").amount, 393_600_000);
    assert.equal(step(r, "basicDeduction").amount, 2_500_000);
    assert.equal(step(r, "taxBase").amount, 391_100_000);
    assert.equal(step(r, "tax").amount, 130_500_000);
    assert.equal(step(r, "localTax").amount, 13_050_000);
    assert.equal(r.summary.total, 143_550_000);
    assert.equal(r.summary.holdingYears, 9);
    // 시행본 표기는 조회 기준일이 아니라 그 조문을 담은 시행본의 시행일(lessons 50) — 2024-07-01에는 그날 시행된 소득세법 시행본이 있다
    const cite55 = r.cites.find((c) => c.law === "소득세법" && c.article === "제55조제1항");
    assert.equal(cite55?.effectiveDate, "2024-07-01");
    assert.equal(cite55?.cite, "소득세법 제55조제1항(2024-07-01 시행본)");
    const cite55b = found(await calcCapitalGains({ asset: "land", transferDate: "2024-05-01", acquisitionDate: "2015-03-10", transferPrice: 10, acquisitionPrice: 1 })).cites.find((c) => c.article === "제55조제1항");
    assert.ok(cite55b && cite55b.effectiveDate < "2024-05-01", "기준일에 시행된 판이 없으면 그 전 시행본의 시행일");
    assert.ok(r.cites.some((c) => c.article === "제95조제2항"));
    assert.ok(r.cites.some((c) => c.law === "지방세법" && c.article === "제103조의3제1항"));
  });

  test("T2 1세대1주택 고가주택(20억) · 8년 보유 5년 거주 — 12억 초과분만 과세, 표 2(보유 32% + 거주 20%)", async () => {
    const r = found(await calcCapitalGains({ asset: "house", transferDate: "2024-07-01", acquisitionDate: "2016-05-20", transferPrice: 2_000_000_000, acquisitionPrice: 800_000_000, expenses: 0, oneHouse: true, residenceYears: 5 }));
    assert.equal(step(r, "gain").amount, 1_200_000_000);
    assert.equal(step(r, "taxableGain").amount, 480_000_000); // × (20 − 12) / 20
    assert.equal(step(r, "ltDeduction").amount, 249_600_000); // 52%
    assert.equal(step(r, "taxBase").amount, 227_900_000);
    assert.equal(step(r, "tax").amount, 66_662_000);
    assert.equal(step(r, "localTax").amount, 6_666_200);
    assert.ok(r.cites.some((c) => c.article === "제89조제1항제3호"), "고가주택 기준 12억은 법 조문에서 읽는다");
    assert.ok(r.cites.some((c) => c.law === "소득세법 시행령" && c.article === "제160조제1항"));
  });

  test("T2-1 1세대1주택인데 12억 이하면 전부 비과세 — 세액 0", async () => {
    const r = found(await calcCapitalGains({ asset: "house", transferDate: "2024-07-01", acquisitionDate: "2016-05-20", transferPrice: 1_100_000_000, acquisitionPrice: 500_000_000, oneHouse: true, residenceYears: 5 }));
    assert.equal(r.summary.tax, 0);
    assert.ok(r.summary.exempt, "비과세 표시");
  });

  test("T2-2 1세대1주택이지만 거주 2년 미만이면 표 2가 아니라 표 1", async () => {
    const r = found(await calcCapitalGains({ asset: "house", transferDate: "2024-07-01", acquisitionDate: "2016-05-20", transferPrice: 2_000_000_000, acquisitionPrice: 800_000_000, oneHouse: true, residenceYears: 1 }));
    assert.equal(step(r, "ltDeduction").amount, 76_800_000); // 480,000,000 × 16%(표 1, 8년)
    assert.ok(r.notes.some((n) => n.includes("표 1")));
  });

  test("T3 주택 1년 미만 보유 — 70% 단일세율, 장기보유특별공제 없음", async () => {
    const r = found(await calcCapitalGains({ asset: "house", transferDate: "2024-03-01", acquisitionDate: "2023-06-10", transferPrice: 500_000_000, acquisitionPrice: 400_000_000 }));
    assert.equal(step(r, "ltDeduction").amount, 0);
    assert.equal(step(r, "taxBase").amount, 97_500_000);
    assert.equal(step(r, "tax").amount, 68_250_000);
    assert.match(step(r, "tax").formula, /70/);
  });

  test("T4 조정대상지역 2주택 중과(+20%p) · 3년 보유 — 장기보유특별공제 배제, 구간마다 20%p", async () => {
    const r = found(await calcCapitalGains({ asset: "house", transferDate: "2024-07-01", acquisitionDate: "2020-01-15", transferPrice: 600_000_000, acquisitionPrice: 497_500_000, heavy: "two" }));
    assert.equal(step(r, "ltDeduction").amount, 0);
    assert.equal(step(r, "taxBase").amount, 100_000_000);
    assert.equal(step(r, "tax").amount, 39_560_000);
    assert.ok(r.cites.some((c) => c.article === "제104조제7항"));
  });

  test("T4-1 중과 대상인데 보유 2년 미만이면 중과 세액과 단기 세액 중 큰 것(60% 단일세율이 더 크다)", async () => {
    const r = found(await calcCapitalGains({ asset: "house", transferDate: "2024-07-01", acquisitionDate: "2023-01-15", transferPrice: 600_000_000, acquisitionPrice: 497_500_000, heavy: "two" }));
    assert.equal(step(r, "tax").amount, 60_000_000);
    assert.match(step(r, "tax").formula, /큰/);
  });

  test("T5 환산취득가액 — 양도가 6억 · 취득 당시 기준시가 1억 · 양도 당시 4억 → 1.5억, 필요경비는 개산공제 3%", async () => {
    const r = found(await calcCapitalGains({ asset: "land", transferDate: "2024-07-01", acquisitionDate: "2005-04-01", transferPrice: 600_000_000, converted: { standardAtAcquisition: 100_000_000, standardAtTransfer: 400_000_000 } }));
    assert.equal(step(r, "acquisitionCost").amount, 150_000_000);
    assert.equal(step(r, "expenses").amount, 3_000_000);
    assert.equal(step(r, "gain").amount, 447_000_000);
    assert.ok(r.cites.some((c) => c.law === "소득세법 시행령" && c.article === "제176조의2제2항"));
    assert.ok(r.cites.some((c) => c.law === "소득세법 시행령" && c.article === "제163조제6항"));
  });

  test("T6 조합원입주권(청산금 납부) — 관리처분 전 · 후 양도차익을 나누고 장기보유특별공제는 전 부분만(취득일~인가일 7년 14%)", async () => {
    const r = found(await calcCapitalGains({
      asset: "membership", transferDate: "2024-07-01", acquisitionDate: "2012-01-10", transferPrice: 1_200_000_000, acquisitionPrice: 300_000_000, expenses: 0,
      membership: { approvalDate: "2019-05-01", valuation: 700_000_000, paidIn: 200_000_000, postExpenses: 5_000_000 },
    }));
    assert.equal(step(r, "gainBefore").amount, 400_000_000);
    assert.equal(step(r, "gainAfter").amount, 295_000_000);
    assert.equal(step(r, "gain").amount, 695_000_000);
    assert.equal(step(r, "ltDeduction").amount, 56_000_000);
    assert.equal(step(r, "taxBase").amount, 636_500_000);
    assert.equal(step(r, "tax").amount, 231_390_000);
    assert.ok(r.cites.some((c) => c.law === "소득세법 시행령" && c.article === "제166조제1항"));
    assert.ok(r.cites.some((c) => c.law === "소득세법 시행령" && c.article === "제166조제5항"));
  });

  test("T7 미등기 — 70% · 장기보유특별공제 · 기본공제 없음", async () => {
    const r = found(await calcCapitalGains({ asset: "land", transferDate: "2024-07-01", acquisitionDate: "2010-01-01", transferPrice: 300_000_000, acquisitionPrice: 200_000_000, unregistered: true }));
    assert.equal(step(r, "ltDeduction").amount, 0);
    assert.equal(step(r, "basicDeduction").amount, 0);
    assert.equal(step(r, "tax").amount, 70_000_000);
  });

  test("T8 비사업용 토지 — 기본세율 + 10%p", async () => {
    const r = found(await calcCapitalGains({ asset: "land", transferDate: "2024-07-01", acquisitionDate: "2010-01-01", transferPrice: 302_500_000, acquisitionPrice: 200_000_000, nonBusinessLand: true }));
    // 양도차익 1억250만 · 14년 → 표 1 28% = 2,870만 → 7,380만 − 250만 = 7,130만 → (6+10)% … : 1,400만×16% + 3,600만×25% + 2,130만×34% = 224만 + 900만 + 724.2만
    assert.equal(step(r, "taxBase").amount, 71_300_000);
    assert.equal(step(r, "tax").amount, 18_482_000);
  });

  test("T9 양도차손이면 세액 0", async () => {
    const r = found(await calcCapitalGains({ asset: "house", transferDate: "2024-07-01", acquisitionDate: "2020-01-01", transferPrice: 400_000_000, acquisitionPrice: 500_000_000 }));
    assert.equal(step(r, "gain").amount, -100_000_000);
    assert.equal(r.summary.tax, 0);
  });
});

describe("옛 기준일 — 세율표를 그 시행본에서 읽는다", () => {
  test("2021-06-01 양도: 1,200만 … 10억 초과 45%, 주택 1년 미만 70%", async () => {
    const r = found(await calcCapitalGains({ asset: "house", transferDate: "2021-06-01", acquisitionDate: "2020-09-01", transferPrice: 300_000_000, acquisitionPrice: 200_000_000 }));
    assert.equal(step(r, "tax").amount, 68_250_000);
    const r2 = found(await calcCapitalGains({ asset: "land", transferDate: "2021-06-01", acquisitionDate: "2015-01-01", transferPrice: 1_600_000_000, acquisitionPrice: 500_000_000 }));
    // 양도차익 11억 · 6년 12% = 1.32억 → 9.68억 − 250만 = 965,500,000 → 2021표: 3,846만(10억 이하 구간 누적 = 1,590+3,760… 아래 식으로) — 5억~10억 42%: 1억7,460만 + (965,500,000 − 5억)×42%
    assert.equal(step(r2, "tax").amount, 174_600_000 + Math.floor((965_500_000 - 500_000_000) * 0.42));
  });

  test("2018-06-01 양도: 주택 1년 미만 40%, 2주택 중과 +10%p(2018.4.1. 시행)", async () => {
    const r = found(await calcCapitalGains({ asset: "house", transferDate: "2018-06-01", acquisitionDate: "2017-09-01", transferPrice: 300_000_000, acquisitionPrice: 200_000_000 }));
    assert.equal(step(r, "tax").amount, 39_000_000);
    const h = found(await calcCapitalGains({ asset: "house", transferDate: "2018-06-01", acquisitionDate: "2014-09-01", transferPrice: 300_000_000, acquisitionPrice: 197_500_000, heavy: "two" }));
    // 과세표준 1억(장특공 배제) · 2018표 8,800만 초과 35% + 10 → 1,590만 + 1,200만×10% … 구간별: 1,200×16% + 3,400×25% + 4,200×34% + 1,200×45%
    assert.equal(step(h, "tax").amount, 1_920_000 + 8_500_000 + 14_280_000 + 5_400_000);
  });

  test("2014-06-01 양도: 1.5억 초과 38%", async () => {
    const r = found(await calcCapitalGains({ asset: "land", transferDate: "2014-06-01", acquisitionDate: "2000-01-01", transferPrice: 500_000_000, acquisitionPrice: 100_000_000 }));
    // 4억 · 14년 → 표 1(2012~2018: 10년 이상 30%) 1.2억 → 2.8억 − 250만 = 277,500,000 → 1,590만 + 6,200만×35% + 127,500,000×38%
    assert.equal(step(r, "tax").amount, 15_900_000 + 21_700_000 + Math.floor(127_500_000 * 0.38));
  });

  test("2010-06-01 양도: 시행본에 기간별 표가 둘 — 2010~2011 표(8,800만 초과 35%)를 고른다", async () => {
    const r = found(await calcCapitalGains({ asset: "land", transferDate: "2010-06-01", acquisitionDate: "2000-01-01", transferPrice: 300_000_000, acquisitionPrice: 100_000_000 }));
    assert.equal(r.summary.brackets.at(-1)?.rate, 35);
    assert.equal(r.summary.brackets.length, 4);
  });
});

describe("지원하지 않는 경우는 추정하지 않는다", () => {
  test("2010년 전 양도 · 2021.6.1. 전 분양권 · 2018.4.1. 전 중과 · 날짜 뒤바뀜 · 음수 금액", async () => {
    const miss = async (input: any) => {
      const r = await calcCapitalGains(input);
      assert.equal(r.status, "not_available", JSON.stringify(input));
      return r as Extract<CgtResult, { status: "not_available" }>;
    };
    assert.equal((await miss({ asset: "land", transferDate: "2009-12-31", acquisitionDate: "2000-01-01", transferPrice: 1, acquisitionPrice: 1 })).reason, "unsupported_period");
    assert.equal((await miss({ asset: "presale", transferDate: "2020-12-31", acquisitionDate: "2019-01-01", transferPrice: 1, acquisitionPrice: 1 })).reason, "unsupported_case");
    assert.equal((await miss({ asset: "house", transferDate: "2017-12-31", acquisitionDate: "2010-01-01", transferPrice: 1, acquisitionPrice: 1, heavy: "two" })).reason, "unsupported_case");
    assert.equal((await miss({ asset: "house", transferDate: "2020-01-01", acquisitionDate: "2021-01-01", transferPrice: 1, acquisitionPrice: 1 })).reason, "invalid_input");
    assert.equal((await miss({ asset: "house", transferDate: "2024-01-01", acquisitionDate: "2021-01-01", transferPrice: -5, acquisitionPrice: 1 })).reason, "invalid_input");
    assert.equal((await miss({ asset: "house", transferDate: "2024-01-01", acquisitionDate: "2021-01-01", transferPrice: 5 })).reason, "invalid_input", "실지 취득가액도 환산 기준시가도 없으면");
    assert.equal((await miss({ asset: "membership", transferDate: "2024-01-01", acquisitionDate: "2021-01-01", transferPrice: 5, acquisitionPrice: 1 })).reason, "invalid_input", "입주권은 인가일 · 평가액 · 청산금이 있어야");
  });
});
