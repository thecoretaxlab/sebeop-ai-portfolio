// 질문 모드 도구 calc_capital_gains — 모델이 세액을 손으로 계산하지 않도록 계산기를 도구로 준다(CLAUDE.md 1).
// 자료 필요(소득세법 · 시행령 · 지방세법). 도구 정의는 strict가 아니다(strict nullable 한도 16 — tests/tools.schema.test.ts) · 그래도 모든 속성 required · null 허용.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { runTool, TOOLS } from "../src/answer/tools.ts";

describe("calc_capital_gains 도구", () => {
  test("정의: strict 아님(한도) · 입력 속성이 모두 required · 평가 문항 조문 번호를 설명에 쓰지 않는다", () => {
    const t = TOOLS.find((x) => x.name === "calc_capital_gains");
    assert.ok(t, "도구가 없다");
    assert.equal((t as any).strict, false);
    const schema = (t as any).input_schema;
    assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort());
    assert.doesNotMatch((t as any).description, /제\d+조/);
  });

  test("주택 9년 보유 · 실지거래가액 → 세액 1억3,050만원(골든 T1과 같음), 기록은 found", async () => {
    const { content, record } = await runTool("calc_capital_gains", {
      asset: "house", transfer_date: "2024-07-01", acquisition_date: "2015-03-10", transfer_price: 1_000_000_000, acquisition_price: 500_000_000,
      standard_at_acquisition: null, standard_at_transfer: null, expenses: 20_000_000, residence_years: null, one_house: false, heavy: "none",
      non_business_land: false, unregistered: false, basic_deduction_used: false, approval_date: null, valuation: null, paid_in: null, post_expenses: null,
    });
    assert.equal(record.status, "found");
    const out = JSON.parse(content);
    assert.equal(out.summary.tax, 130_500_000);
    assert.equal(out.summary.localTax, 13_050_000);
    assert.ok(Array.isArray(out.steps) && out.steps.length > 8);
    assert.ok(out.cites.some((c: any) => c.cite.includes("소득세법 제55조제1항(")));
    assert.ok(out.notes.length >= 3);
  });

  test("입주권: approval_date · valuation · paid_in으로 전 · 후 양도차익을 나눈다", async () => {
    const { content, record } = await runTool("calc_capital_gains", {
      asset: "membership", transfer_date: "2024-07-01", acquisition_date: "2012-01-10", transfer_price: 1_200_000_000, acquisition_price: 300_000_000,
      standard_at_acquisition: null, standard_at_transfer: null, expenses: 0, residence_years: null, one_house: false, heavy: "none",
      non_business_land: false, unregistered: false, basic_deduction_used: false, approval_date: "2019-05-01", valuation: 700_000_000, paid_in: 200_000_000, post_expenses: 5_000_000,
    });
    assert.equal(record.status, "found");
    const out = JSON.parse(content);
    assert.equal(out.summary.tax, 231_390_000);
    assert.ok(out.steps.some((s: any) => s.key === "gainBefore" && s.amount === 400_000_000));
  });

  test("지원하지 않으면 not_available과 이유를 기록에 남긴다(예외 없음)", async () => {
    const { record } = await runTool("calc_capital_gains", {
      asset: "presale", transfer_date: "2020-06-01", acquisition_date: "2019-01-01", transfer_price: 100, acquisition_price: 50,
      standard_at_acquisition: null, standard_at_transfer: null, expenses: null, residence_years: null, one_house: false, heavy: "none",
      non_business_land: false, unregistered: false, basic_deduction_used: false, approval_date: null, valuation: null, paid_in: null, post_expenses: null,
    });
    assert.equal(record.status, "not_available");
    assert.equal(record.reason, "unsupported_case");
    assert.ok(record.message?.includes("분양권"));
  });
});
