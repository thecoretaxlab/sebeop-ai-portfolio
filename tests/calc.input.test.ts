// 계산기 공통 숫자 입력 — 원 단위 금액의 십진 표기만 숫자로 읽는다. 16진 · 지수 · 2진 · 8진 · 앞자리 없는 소수 · 임의 쉼표는 NaN(→ invalid_input). 자료 불필요.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { numberInput } from "../src/calc/input.ts";
import { dividendInput, calcDeemedDividend } from "../src/calc/deemedDividend.ts";
import { acqInputFromTool } from "../src/calc/acquisitionTax.ts";

describe("numberInput", () => {
  test("십진 정수 · 소수 · 세 자리 묶음 쉼표 · 부호 · 앞뒤 공백은 읽는다", () => {
    for (const [s, n] of [["300000000", 300_000_000], ["300,000,000", 300_000_000], ["84.9", 84.9], ["1,234.5", 1234.5], ["-26,000,000", -26_000_000], [" 12 ", 12], ["+7", 7], ["0", 0]] as const) assert.equal(numberInput(s), n, s);
    assert.equal(numberInput(5), 5);
    for (const v of [undefined, null, ""]) assert.equal(numberInput(v), undefined);
  });
  test("원 단위 표기가 아닌 것은 NaN — 조용히 16 · 1000 · 3으로 읽지 않는다", () => {
    for (const s of ["0x10", "1e3", "1E8", "0b11", "0o17", ".5", "5.", "1,2,3", "12,34", "Infinity", "NaN", "1 000", "１２", "abc", "  ", "1_000"]) assert.ok(Number.isNaN(numberInput(s)), s);
    assert.ok(Number.isNaN(numberInput({} as unknown)));
  });
  test("도구 · 화면 경로에서 invalid_input으로 이어진다", async () => {
    const d = dividendInput(new URLSearchParams({ shareholder: "individual", event: "redemption", incomeDate: "2025-07-01", domesticIssuer: "true", factsConfirmed: "true", basisReview: "ordinary", cash: "1e8", propertyValue: "0", taxBasis: "0x10" }));
    assert.ok(Number.isNaN(d.cash) && Number.isNaN(d.taxBasis));
    const r = await calcDeemedDividend(d);
    assert.equal(r.status, "not_available");
    if (r.status === "not_available") assert.equal(r.reason, "invalid_input");
    assert.ok(Number.isNaN(acqInputFromTool({ value: "0x10" }).value));
  });
});
