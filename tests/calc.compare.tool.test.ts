// 질문 모드 도구 compare_cases — 세 계산기를 경우마다 묶어 나란히. 자료 필요(상증법 · 지방세법 · 소득세법 등).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { compareInputFromTool, runTool, TOOLS } from "../src/answer/tools.ts";

/** strict 스키마: 모든 object의 required = properties 전부(재귀), additionalProperties false */
function checkStrict(schema: any, where: string): void {
  if (!schema || typeof schema !== "object") return;
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.includes("object") && schema.properties) {
    assert.deepEqual([...(schema.required ?? [])].sort(), Object.keys(schema.properties).sort(), `${where}: required ≠ properties`);
    assert.equal(schema.additionalProperties, false, `${where}: additionalProperties`);
    for (const [k, v] of Object.entries(schema.properties)) checkStrict(v, `${where}.${k}`);
  }
  if (schema.items) checkStrict(schema.items, `${where}[]`);
}

const part = (calc: string, payer: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  calc, payer, cgt: null, gift: null, acq: null, none_tax: null, none_note: null, from_part: null, from_take: null, from_into: null, [calc]: input, ...extra,
});
const ACQ = { acquisition_date: "2025-11-01", cause: "gift", property: "house", value: 600_000_000, whole_house_value: null, standard_value: null, exclusive_area: 101, debt: null, onerous_bracket_basis: "debt", house_count: null, adjusted_area: false, temporary_two: false, corporate: false, donor_one_house: false, inherit_one_house: false, first_home: false, metropolitan: null };
const GIFT = { gift_date: "2025-11-01", value: 600_000_000, debt: null, relation: "ascendant", recipient_minor: false, recipient_resident: true, generation_skip: false, prior_gifts_value: null, prior_gifts_tax: null, deduction_used: null, marriage_birth_deduction: null, appraisal_fee: null, filed_on_time: true, installment_years: null };

describe("compare_cases 도구", () => {
  test("정의: strict 아님(중첩 nullable 스키마 — 검사는 코드가) · 그래도 모든 object의 required = properties(재귀) · 설명에 평가 문항 조문 번호 없음 · 부분 입력은 계산 도구 스키마 재사용", () => {
    const t = TOOLS.find((x) => x.name === "compare_cases") as any;
    assert.ok(t, "도구가 없다");
    assert.equal(t.strict, false);
    checkStrict(t.input_schema, "compare_cases");
    assert.doesNotMatch(t.description, /제\d+조/);
    const acq = TOOLS.find((x) => x.name === "calc_acquisition_tax") as any;
    assert.deepEqual(t.input_schema.properties.scenarios.items.properties.parts.items.properties.acq.required, acq.input_schema.required);
  });

  test("입력 변환: calc에 맞는 변환기 · from 연결 · none 부분", () => {
    const input = compareInputFromTool({
      title: "t", baseline: "a",
      scenarios: [
        { id: "a", label: "A", assumptions: ["가정 하나"], parts: [part("gift", "donee", GIFT), part("acq", "donee", ACQ)] },
        { id: "b", label: "B", assumptions: null, parts: [{ ...part("none", "heir", {}), none_tax: "inheritance", none_note: "상속세 계산기 없음" }, { ...part("gift", "donee", GIFT), from_part: 0, from_take: "payable", from_into: "value" }] },
      ],
    });
    assert.equal(input.title, "t");
    assert.equal(input.scenarios[0].parts[0].calc, "gift");
    assert.equal((input.scenarios[0].parts[1] as any).input.acquisitionDate, "2025-11-01");
    assert.deepEqual(input.scenarios[0].assumptions, ["가정 하나"]);
    assert.equal(input.scenarios[1].assumptions, undefined);
    assert.equal(input.scenarios[1].parts[0].calc, "none");
    assert.deepEqual((input.scenarios[1].parts[1] as any).from, { part: 0, take: "payable", into: "value" });
  });

  test("증여 열 vs 매매 열(실제 계산기) → found · 결과 글에 열마다 시행본 · 확인할 수 없음 행 · '유리' 없음 · steps 없음", async () => {
    const { content, record } = await runTool("compare_cases", {
      title: null, baseline: null,
      scenarios: [
        { id: "gift", label: "증여", assumptions: null, parts: [part("gift", "donee", GIFT), part("acq", "donee", ACQ)] },
        { id: "sale", label: "매매", assumptions: null, parts: [part("acq", "acquirer", { ...ACQ, cause: "purchase", house_count: 1 })] },
      ],
    });
    assert.equal(record.status, "found", record.message);
    assert.equal(record.reason, undefined);
    const out = JSON.parse(content);
    assert.equal(out.columns.length, 2);
    assert.ok(out.columns.every((c: any) => typeof c.total === "number" && c.versions.length > 0));
    assert.ok(out.markdown.includes("시행본") && out.markdown.includes("확인할 수 없음"));
    assert.ok(!content.includes("유리") && !content.includes("불리"));
    assert.ok(!content.includes('"steps"'));
    assert.equal(out.input, undefined);
    assert.equal(out.columns[0].byPayer.donee, out.columns[0].total);
  });

  test("계산기 없는 세목(none)이 든 열은 합계 null · 기록 reason partial", async () => {
    const { content, record } = await runTool("compare_cases", {
      title: null, baseline: null,
      scenarios: [
        { id: "inh", label: "상속", assumptions: null, parts: [{ ...part("none", "heir", {}), none_tax: "inheritance", none_note: "상속세 계산기 없음 — 계산하지 않는다" }, part("acq", "heir", { ...ACQ, cause: "inheritance", value: 500_000_000 })] },
        { id: "gift", label: "증여", assumptions: null, parts: [part("gift", "donee", GIFT), part("acq", "donee", ACQ)] },
      ],
    });
    assert.equal(record.status, "found");
    assert.equal(record.reason, undefined);
    assert.match((record.partial ?? []).join(" "), /상속/);
    const out = JSON.parse(content);
    assert.equal(out.columns[0].total, null);
    assert.ok(out.columns[0].misses.some((m: any) => /계산기 없음/.test(m.message)));
    assert.deepEqual(out.diffs.comparable, ["gift"]);
    assert.equal(out.rows, undefined, "행은 마크다운 표가 대신한다(결과 크기)");
    assert.ok(out.columns.every((c: any) => c.parts.every((p: any) => !("versions" in p))), "부분별 시행본은 열 수준 versions로 충분");
  });

  test("calc none인데 none_tax가 없으면 기본값으로 바꾸지 않고 invalid_input", async () => {
    const { record } = await runTool("compare_cases", {
      title: null, baseline: null,
      scenarios: [
        { id: "a", label: "A", assumptions: null, parts: [part("none", "heir", {}), part("gift", "donee", GIFT)] },
        { id: "b", label: "B", assumptions: null, parts: [part("gift", "donee", GIFT)] },
      ],
    });
    assert.equal(record.status, "not_available");
    assert.equal(record.reason, "invalid_input");
  });

  test("경우가 하나뿐이면 not_available(예외 없음)", async () => {
    const { record } = await runTool("compare_cases", { title: null, baseline: null, scenarios: [{ id: "a", label: "A", assumptions: null, parts: [part("gift", "donee", GIFT)] }] });
    assert.equal(record.status, "not_available");
    assert.equal(record.reason, "invalid_input");
  });
});
