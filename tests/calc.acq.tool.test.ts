// 질문 모드 도구 calc_acquisition_tax — 자료 필요(지방세법 · 시행령 · 농어촌특별세법 · 시행령 · 지방세특례제한법 · 주택법).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { runTool, TOOLS } from "../src/answer/tools.ts";

const BASE = {
  acquisition_date: "2025-11-01", cause: "purchase", property: "house", value: 500_000_000, whole_house_value: null, standard_value: null, exclusive_area: 84.9, debt: null,
  onerous_bracket_basis: "debt", house_count: 1, adjusted_area: false, temporary_two: false, corporate: false, donor_one_house: false, inherit_one_house: false, first_home: false, metropolitan: null,
};

describe("calc_acquisition_tax 도구", () => {
  test("정의: strict 아님(strict nullable 한도 16 — tests/tools.schema.test.ts) · 그래도 모든 속성 required · 설명에 평가 문항 조문 번호 없음", () => {
    const t = TOOLS.find((x) => x.name === "calc_acquisition_tax");
    assert.ok(t, "도구가 없다");
    assert.equal((t as any).strict, false);
    const schema = (t as any).input_schema;
    assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort());
    assert.doesNotMatch((t as any).description, /제\d+조/);
  });

  test("주택 유상 5억 · 1주택 · 85㎡ 이하 → 합계 550만(골든 A1과 같음)", async () => {
    const { content, record } = await runTool("calc_acquisition_tax", BASE);
    assert.equal(record.status, "found");
    const out = JSON.parse(content);
    assert.equal(out.summary.total, 5_500_000);
    assert.equal(out.summary.deadline, "2025-12-31");
    assert.ok(out.cites.some((c: any) => c.cite.startsWith("지방세법 제11조(")));
  });

  test("조정대상지역 주택 증여 · 시가표준액 4억 → 12% · 부담부증여는 parts 둘", async () => {
    const { content, record } = await runTool("calc_acquisition_tax", { ...BASE, cause: "gift", value: 600_000_000, standard_value: 400_000_000, exclusive_area: 101, adjusted_area: true, debt: 200_000_000, house_count: 2 });
    assert.equal(record.status, "found");
    const out = JSON.parse(content);
    assert.equal(out.summary.parts.length, 2);
    assert.deepEqual(out.summary.parts.map((p: any) => p.rate), [8, 12]);
  });

  test("결과를 가르는 입력이 빠지면 invalid_input(기본값으로 계산하지 않음) · 지원하지 않으면 not_available(예외 없음)", async () => {
    const a = await runTool("calc_acquisition_tax", { ...BASE, cause: "gift", adjusted_area: true, standard_value: null });
    assert.equal(a.record.status, "not_available");
    assert.equal(a.record.reason, "invalid_input");
    assert.match(a.record.message ?? "", /시가표준액/);
    const b = await runTool("calc_acquisition_tax", { ...BASE, acquisition_date: "2012-06-01" });
    assert.equal(b.record.status, "not_available");
    assert.equal(b.record.reason, "unsupported_period");
  });
});
