// 질문 모드 도구 calc_gift_tax — 자료 필요(상속세 및 증여세법 · 시행령 · 국세기본법 시행규칙).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { runTool, TOOLS } from "../src/answer/tools.ts";

const BASE = {
  gift_date: "2024-07-01", value: 300_000_000, debt: null, relation: "ascendant", recipient_minor: false, recipient_resident: true, generation_skip: false,
  prior_gifts_value: null, prior_gifts_tax: null, deduction_used: null, marriage_birth_deduction: null, appraisal_fee: null, filed_on_time: true, installment_years: null,
};

describe("calc_gift_tax 도구", () => {
  test("정의: strict 아님(strict nullable 한도 16 — tests/tools.schema.test.ts) · 그래도 모든 속성 required · 설명에 평가 문항 조문 번호 없음", () => {
    const t = TOOLS.find((x) => x.name === "calc_gift_tax");
    assert.ok(t, "도구가 없다");
    assert.equal((t as any).strict, false);
    const schema = (t as any).input_schema;
    assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort());
    assert.doesNotMatch((t as any).description, /제\d+조/);
  });

  test("부모 → 성년 자녀 3억 → 납부세액 3,880만(골든 G1과 같음)", async () => {
    const { content, record } = await runTool("calc_gift_tax", BASE);
    assert.equal(record.status, "found");
    const out = JSON.parse(content);
    assert.equal(out.summary.payable, 38_800_000);
    assert.equal(out.summary.deadline, "2024-10-31");
    assert.ok(out.cites.some((c: any) => c.cite.startsWith("상속세 및 증여세법 제53조(")));
  });

  test("연부연납 5년 → 회차표 6회분", async () => {
    const { content, record } = await runTool("calc_gift_tax", { ...BASE, value: 1_000_000_000, relation: "spouse", installment_years: 5 });
    assert.equal(record.status, "found");
    const out = JSON.parse(content);
    assert.equal(out.installments.count, 6);
  });

  test("지원하지 않으면 not_available(예외 없음)", async () => {
    const { record } = await runTool("calc_gift_tax", { ...BASE, gift_date: "2009-06-01" });
    assert.equal(record.status, "not_available");
    assert.equal(record.reason, "unsupported_period");
  });
});
