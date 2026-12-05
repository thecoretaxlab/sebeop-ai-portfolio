// 재결례 결정 결과 묶음(인용 · 기각 · 각하) 테스트.
import assert from "node:assert/strict";
import { test } from "node:test";
import { outcomeOf, type RulingEntry } from "../src/corpus/rulings.ts";

const e = (title: string, summary = ""): RulingEntry => ({ src: "ttSpecialDecc", id: "1", date: "", title, caseNo: "", tag: "", summary, refs: [] });

test("제목 끝 괄호가 있으면 그것으로", () => {
  assert.equal(outcomeOf(e("…청구주장의 당부(기각)", "심판청구를 경정한다.")), "기각");
  assert.equal(outcomeOf(e("…처분의 당부(경정)")), "인용");
  assert.equal(outcomeOf(e("…처분의 당부(취소)")), "인용");
  assert.equal(outcomeOf(e("…청구의 적법 여부(각하)")), "각하");
});

test("괄호가 없으면 주문으로", () => {
  assert.equal(outcomeOf(e("…청구주장의 당부", "심판청구를 기각한다. — …")), "기각");
  assert.equal(outcomeOf(e("…청구주장의 당부", "OO세무서장이 … 부과한 처분은 이를 취소한다. — …")), "인용");
});

test("판례는 묶지 않는다", () => {
  assert.equal(outcomeOf({ ...e("…(기각)"), src: "prec" }), "");
});
