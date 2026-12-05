// 증여세 계산기 골든 테스트 — 구현보다 먼저. 기대값은 상속세 및 증여세법(증여일 시행본)에서 손으로 계산한 것.
// 공제액(제53조 · 제53조의2) · 세율표(제26조) · 과세최저한(제55조) · 할증(제57조) · 신고세액공제(제69조) · 합산 기준(제47조) · 연부연납 요건(제71조)을 조문에서 읽는다.
// 자료 필요: 상속세 및 증여세법 · 시행령 · 국세기본법 시행규칙(npm run fetch:laws).
//
// 세율(제26조): 1억 10% · 5억 20%(누진공제 1천만) · 10억 30%(6천만) · 30억 40%(1억6천만) · 초과 50%(4억6천만)
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { calcGiftTax, filingDeadline, parseGiftDeductions, type GiftFound, type GiftResult } from "../src/calc/giftTax.ts";

function found(r: GiftResult): GiftFound {
  assert.equal(r.status, "found", r.status === "not_available" ? `${r.reason}: ${r.message}` : "");
  return r as GiftFound;
}
const step = (r: GiftFound, key: string) => {
  const s = r.steps.find((x) => x.key === key);
  assert.ok(s, `단계 ${key}가 없다: ${r.steps.map((x) => x.key).join(", ")}`);
  return s!;
};

describe("조문 읽기(자료 없이)", () => {
  test("증여재산공제 호별 금액 — 2024년 모양(배우자 · 직계존속(미성년) · 직계비속 · 기타 친족)", () => {
    const t = `제53조(증여재산 공제) 거주자가 … 공제하지 아니한다.
1. 배우자로부터 증여를 받은 경우: 6억원
2. 직계존속[수증자의 직계존속과 혼인(사실혼은 제외한다. 이하 이 조에서 같다) 중인 배우자를 포함한다. 이하 제53조의2에서 같다]으로부터 증여를 받은 경우: 5천만원. 다만, 미성년자가 직계존속으로부터 증여를 받은 경우에는 2천만원으로 한다.
3. 직계비속(수증자와 혼인 중인 배우자의 직계비속을 포함한다)으로부터 증여를 받은 경우: 5천만원
4. 제2호 및 제3호의 경우 외에 6촌 이내의 혈족, 4촌 이내의 인척으로부터 증여를 받은 경우: 1천만원`;
    assert.deepEqual(parseGiftDeductions(t), { spouse: 600_000_000, ascendant: 50_000_000, ascendantMinor: 20_000_000, descendant: 50_000_000, other: 10_000_000 });
  });
  test("증여재산공제 — 2010년 모양(직계존속 및 직계비속이 한 호, 미성년 1천500만원, 친족 500만원)", () => {
    const t = `제53조(증여재산 공제) 거주자가 ….
1. 배우자로부터 증여를 받은 경우: 6억원
2. 직계존속[수증자의 직계존속과 혼인(사실혼은 제외한다. 이하 이 호에서 같다) 중인 배우자를 포함한다] 및 직계비속(수증자와 혼인 중인 배우자의 직계비속을 포함한다)으로부터 증여를 받은 경우: 3천만원. 다만, 미성년자가 직계존속으로부터 증여를 받은 경우에는 1천500만원으로 한다.
3. 제1호와 제2호의 경우 외에 대통령령으로 정하는 친족으로부터 증여를 받은 경우 : 500만원`;
    assert.deepEqual(parseGiftDeductions(t), { spouse: 600_000_000, ascendant: 30_000_000, ascendantMinor: 15_000_000, descendant: 30_000_000, other: 5_000_000 });
  });
  test("신고기한 — 증여일이 속하는 달의 말일부터 3개월", () => {
    assert.equal(filingDeadline("2024-07-01", 3), "2024-10-31");
    assert.equal(filingDeadline("2024-01-15", 3), "2024-04-30");
    assert.equal(filingDeadline("2024-11-30", 3), "2025-02-28");
    assert.equal(filingDeadline("2023-11-05", 3), "2024-02-29");
  });
});

describe("증여세 계산(2024-07-01 증여)", () => {
  test("G1 부모 → 성년 자녀 현금 3억, 종전 증여 없음, 기한 내 신고 → 4천만 − 3% = 3,880만", async () => {
    const r = found(await calcGiftTax({ giftDate: "2024-07-01", value: 300_000_000, relation: "ascendant" }));
    assert.equal(r.asOf, "2024-07-01");
    assert.equal(step(r, "taxableValue").amount, 300_000_000);
    assert.equal(step(r, "deduction").amount, 50_000_000);
    assert.equal(step(r, "taxBase").amount, 250_000_000);
    assert.equal(step(r, "tax").amount, 40_000_000);
    assert.equal(step(r, "filingCredit").amount, 1_200_000);
    assert.equal(step(r, "payable").amount, 38_800_000);
    assert.equal(r.summary.deadline, "2024-10-31");
    assert.ok(r.cites.some((c) => c.law === "상속세 및 증여세법" && c.article === "제26조"));
    assert.ok(r.cites.some((c) => c.article === "제53조"));
    assert.ok(r.cites.some((c) => c.article === "제69조제2항"));
    assert.ok(r.cites.some((c) => c.article === "제68조제1항"));
  });

  test("G2 배우자 증여 10억 → 공제 6억 → 7천만 − 3% = 6,790만", async () => {
    const r = found(await calcGiftTax({ giftDate: "2024-07-01", value: 1_000_000_000, relation: "spouse" }));
    assert.equal(step(r, "deduction").amount, 600_000_000);
    assert.equal(step(r, "tax").amount, 70_000_000);
    assert.equal(step(r, "payable").amount, 67_900_000);
  });

  test("G3 부담부증여 — 아파트 8억 · 인정되는 채무 3억 → 과세가액 5억 → 8천만 − 3% = 7,760만", async () => {
    const r = found(await calcGiftTax({ giftDate: "2024-07-01", value: 800_000_000, debt: 300_000_000, relation: "ascendant" }));
    assert.equal(step(r, "taxableValue").amount, 500_000_000);
    assert.equal(step(r, "payable").amount, 77_600_000);
    assert.ok(r.cites.some((c) => c.article === "제47조제3항"), "직계존비속 간 채무 인수 추정 조문을 근거로 단다");
    assert.ok(r.notes.some((n) => n.includes("채무")));
  });

  test("G4 같은 부모 재차증여 — 1억 + 2억 − 합산분 공제 5천만 → 세액 4천만 − 기납부 500만 − 신고공제 105만 = 3,395만", async () => {
    const r = found(await calcGiftTax({ giftDate: "2024-07-01", value: 200_000_000, relation: "ascendant", priorGiftsValue: 100_000_000, priorGiftsTax: 5_000_000, deductionUsed: 50_000_000, priorGiftsDeduction: 50_000_000, priorGiftsTaxBase: 50_000_000 }));
    assert.equal(step(r, "aggregated").amount, 300_000_000);
    assert.equal(step(r, "deduction").amount, 50_000_000);
    assert.equal(step(r, "taxBase").amount, 250_000_000);
    assert.equal(step(r, "tax").amount, 40_000_000);
    assert.equal(step(r, "priorTaxCredit").amount, 5_000_000);
    assert.equal(step(r, "payable").amount, 33_950_000);
    assert.ok(r.cites.some((c) => c.article === "제47조제2항"));
    assert.ok(r.cites.some((c) => c.article === "제58조"));
  });

  test("G4-1 종전 증여가 1천만원 미만이면 합산하지 않는다", async () => {
    const r = found(await calcGiftTax({ giftDate: "2024-07-01", value: 200_000_000, relation: "ascendant", priorGiftsValue: 9_000_000, priorGiftsTax: 0, deductionUsed: 9_000_000 }));
    assert.equal(step(r, "aggregated").amount, 200_000_000);
    assert.equal(step(r, "deduction").amount, 41_000_000);
  });

  test("G5 조부 → 성년 손자 5억(세대생략) → 8천만 + 30% 할증 → 1억400만 − 3% = 1억88만", async () => {
    const r = found(await calcGiftTax({ giftDate: "2024-07-01", value: 500_000_000, relation: "ascendant", generationSkip: true }));
    assert.equal(step(r, "tax").amount, 80_000_000);
    assert.equal(step(r, "surcharge").amount, 24_000_000);
    assert.equal(step(r, "payable").amount, 100_880_000);
    assert.ok(r.cites.some((c) => c.article === "제57조"));
  });

  test("G6 조부 → 미성년 손자 25억 → 공제 2천만 · 할증 40%(미성년 · 20억 초과) → 11억6,480만 − 3%", async () => {
    const r = found(await calcGiftTax({ giftDate: "2024-07-01", value: 2_500_000_000, relation: "ascendant", generationSkip: true, recipientMinor: true }));
    assert.equal(step(r, "deduction").amount, 20_000_000);
    assert.equal(step(r, "taxBase").amount, 2_480_000_000);
    assert.equal(step(r, "tax").amount, 832_000_000);
    assert.equal(step(r, "surcharge").amount, 332_800_000);
    assert.equal(step(r, "payable").amount, 1_129_856_000);
  });

  test("G7 과세최저한 — 기타 친족 1,040만 → 과세표준 40만 < 50만 → 세액 0", async () => {
    const r = found(await calcGiftTax({ giftDate: "2024-07-01", value: 10_400_000, relation: "other" }));
    assert.equal(step(r, "taxBase").amount, 400_000);
    assert.equal(r.summary.payable, 0);
    assert.ok(r.cites.some((c) => c.article === "제55조"));
  });

  test("G10 혼인 공제 — 부모 → 자녀 2억 + 혼인 공제 1억 → 과세표준 5천만 → 500만 − 3% = 485만", async () => {
    const r = found(await calcGiftTax({ giftDate: "2024-07-01", value: 200_000_000, relation: "ascendant", marriageBirthDeduction: 100_000_000 }));
    assert.equal(step(r, "marriageDeduction").amount, 100_000_000);
    assert.equal(step(r, "payable").amount, 4_850_000);
    assert.ok(r.cites.some((c) => c.article === "제53조의2"));
  });

  test("G11 연부연납 — 세액 2천만 초과 · 5년이면 6회분, 참고 가산율은 증여일 기준 연 3.5%", async () => {
    const r = found(await calcGiftTax({ giftDate: "2024-07-01", value: 1_000_000_000, relation: "spouse", installmentYears: 5 }));
    assert.ok(r.installments, "연부연납 안내가 없다");
    assert.equal(r.installments!.years, 5);
    assert.equal(r.installments!.rows.length, 6);
    assert.equal(r.installments!.rows[0].principal, Math.floor(67_900_000 / 6));
    assert.equal(r.installments!.rows[0].interest, 0);
    assert.equal(r.installments!.ratePerYear, 3.5);
    assert.ok(r.cites.some((c) => c.law === "국세기본법 시행규칙" && c.article === "제19조의3"));
    assert.ok(r.cites.some((c) => c.article === "제71조제1항"));
  });

  test("G11-1 회분이 1천만원을 넘어야 — 세액 3,880만이면 5년 신청해도 2년(3회분)까지", async () => {
    const r = found(await calcGiftTax({ giftDate: "2024-07-01", value: 300_000_000, relation: "ascendant", installmentYears: 5 }));
    assert.equal(r.installments!.years, 2);
    assert.ok(r.notes.some((n) => n.includes("10,000,000원") && n.includes("2년")));
  });

  test("G13 비거주 수증자는 증여재산공제가 없다", async () => {
    const r = found(await calcGiftTax({ giftDate: "2024-07-01", value: 300_000_000, relation: "ascendant", recipientResident: false }));
    assert.equal(step(r, "deduction").amount, 0);
  });
  test("G13-1 기사용 공제(deductionUsed)는 결과를 가를 때만 — 타인 · 비거주자는 공제가 없어 종전 증여가 있어도 묻지 않고, 직계존속 거주자는 묻는다", async () => {
    for (const o of [{ relation: "none" as const }, { relation: "ascendant" as const, recipientResident: false }]) {
      const r = found(await calcGiftTax({ giftDate: "2024-07-01", value: 300_000_000, priorGiftsValue: 5_000_000, ...o }));
      assert.equal(step(r, "deduction").amount, 0, JSON.stringify(o));
    }
    const need = await calcGiftTax({ giftDate: "2024-07-01", value: 300_000_000, relation: "ascendant", priorGiftsValue: 5_000_000 });
    assert.equal(need.status, "not_available");
    assert.match((need as any).message, /deductionUsed/);
  });

  test("G14 기한 내 신고가 아니면 신고세액공제 0", async () => {
    const r = found(await calcGiftTax({ giftDate: "2024-07-01", value: 300_000_000, relation: "ascendant", filedOnTime: false }));
    assert.equal(step(r, "filingCredit").amount, 0);
    assert.equal(step(r, "payable").amount, 40_000_000);
  });
});

describe("옛 증여일 — 그 시행본의 공제 · 신고세액공제", () => {
  test("2015-06-01 부모 → 성년 자녀 1억: 공제 5천만 · 신고세액공제 10% → 450만", async () => {
    const r = found(await calcGiftTax({ giftDate: "2015-06-01", value: 100_000_000, relation: "ascendant" }));
    assert.equal(step(r, "deduction").amount, 50_000_000);
    assert.equal(step(r, "filingCredit").amount, 500_000);
    assert.equal(step(r, "payable").amount, 4_500_000);
  });
  test("2015-06-01 자녀 → 부모 1억: 공제 3천만(그때의 직계비속 공제)", async () => {
    const r = found(await calcGiftTax({ giftDate: "2015-06-01", value: 100_000_000, relation: "descendant" }));
    assert.equal(step(r, "deduction").amount, 30_000_000);
  });
  test("2012-06-01 부모 → 성년 자녀 1억: 공제 3천만 · 10% → 630만", async () => {
    const r = found(await calcGiftTax({ giftDate: "2012-06-01", value: 100_000_000, relation: "ascendant" }));
    assert.equal(step(r, "deduction").amount, 30_000_000);
    assert.equal(step(r, "payable").amount, 6_300_000);
  });
  test("2017-06-01: 신고세액공제 7%", async () => {
    const r = found(await calcGiftTax({ giftDate: "2017-06-01", value: 100_000_000, relation: "ascendant" }));
    assert.equal(step(r, "filingCredit").amount, 350_000);
  });
  test("2018-06-01: 본문은 3%지만 부칙 경과조치로 2018년 증여는 5% — 부칙을 읽어 적용하고 그 사실을 적는다", async () => {
    const r = found(await calcGiftTax({ giftDate: "2018-06-01", value: 100_000_000, relation: "ascendant" }));
    assert.equal(step(r, "filingCredit").amount, 250_000);
    assert.ok(r.notes.some((n) => n.includes("부칙")));
  });
  test("2015년 할증은 30%만(40% · 20억 기준은 2016년부터)", async () => {
    const r = found(await calcGiftTax({ giftDate: "2015-06-01", value: 2_500_000_000, relation: "ascendant", generationSkip: true, recipientMinor: true }));
    assert.equal(step(r, "surcharge").amount, Math.floor(step(r, "tax").amount * 0.3));
  });
});

describe("지원하지 않는 경우는 추정하지 않는다", () => {
  test("날짜 · 금액 오류 · 2010년 전 · 혼인 공제가 없던 때의 혼인 공제", async () => {
    const miss = async (input: any) => {
      const r = await calcGiftTax(input);
      assert.equal(r.status, "not_available", JSON.stringify(input));
      return r as Extract<GiftResult, { status: "not_available" }>;
    };
    assert.equal((await miss({ giftDate: "2024-13-01", value: 1, relation: "spouse" })).reason, "invalid_input");
    assert.equal((await miss({ giftDate: "2024-07-01", value: -1, relation: "spouse" })).reason, "invalid_input");
    assert.equal((await miss({ giftDate: "2024-07-01", value: 1, debt: 2, relation: "spouse" })).reason, "invalid_input");
    assert.equal((await miss({ giftDate: "2024-07-01", value: 1, relation: "cousin" })).reason, "invalid_input");
    assert.equal((await miss({ giftDate: "2009-06-01", value: 1, relation: "spouse" })).reason, "unsupported_period");
    assert.equal((await miss({ giftDate: "2023-06-01", value: 200_000_000, relation: "ascendant", marriageBirthDeduction: 100_000_000 })).reason, "unsupported_case");
  });
});
