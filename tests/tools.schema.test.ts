// 질문 모드 도구 정의의 API 한도 — 실사용 400(2026-10-11)에서 배운 규칙을 기계로 지킨다(교훈 69). 자료 불필요.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { TOOLS } from "../src/answer/tools.ts";

/** API가 세는 방식 그대로: strict 도구의 모든 object 속성 중 type이 배열이거나 anyOf · oneOf인 칸을 재귀로, 이름이 겹쳐도 따로 센다 */
export function strictUnionParams(tools: readonly unknown[]): string[] {
  const out: string[] = [];
  const walk = (s: any, path: string) => {
    if (!s || typeof s !== "object") return;
    if (s.properties) {
      for (const [k, v] of Object.entries<any>(s.properties)) {
        if (Array.isArray(v?.type) || v?.anyOf || v?.oneOf) out.push(`${path}.${k}`);
        walk(v, `${path}.${k}`);
      }
    }
    if (s.items) walk(s.items, `${path}[]`);
  };
  for (const t of tools as any[]) if (t.strict) walk(t.input_schema, t.name);
  return out;
}

/** Anthropic API: "limit: 16 parameters with unions" — 넘으면 요청 전체가 400이라 질문 모드가 통째로 멈춘다 */
const API_LIMIT = 16;

describe("도구 정의 — strict 스키마 한도", () => {
  test(`strict 도구의 nullable(union) 칸 합계 ≤ ${API_LIMIT}(이름이 겹쳐도 따로 센다 — 2026-10-11 실사용 400: 34개)`, () => {
    const unions = strictUnionParams(TOOLS);
    assert.ok(unions.length <= API_LIMIT, `strict 도구의 union 칸 ${unions.length}개 > ${API_LIMIT}: ${unions.join(", ")} — 새 도구는 strict를 끄거나 nullable 칸을 줄인다`);
  });

  test("계산 도구 셋 · compare_cases는 strict가 아니다(nullable 칸이 많다) — 그래도 모든 속성 required(모델 안내)", () => {
    for (const name of ["calc_capital_gains", "calc_gift_tax", "calc_acquisition_tax", "compare_cases"]) {
      const t = TOOLS.find((x) => x.name === name) as any;
      assert.ok(t, name);
      assert.equal(t.strict, false, name);
      assert.deepEqual([...t.input_schema.required].sort(), Object.keys(t.input_schema.properties).sort(), name);
    }
  });

  test("조회 도구는 strict(열거 · 필수 칸을 API가 보장)", () => {
    for (const name of ["get_article", "search_rulings", "search_materials", "get_document"]) {
      const t = TOOLS.find((x) => x.name === name) as any;
      assert.ok(t, name);
      assert.equal(t.strict, true, name);
    }
  });

  test("도구 설명 어디에도 평가 문항 조문 번호가 없다", () => {
    for (const t of TOOLS as any[]) assert.doesNotMatch(t.description ?? "", /제\d+조/, t.name);
  });
});
