// 법령 수집 계획(무엇을 받을지) 테스트. 자료 · 네트워크 없이 돈다.
// 본문은 "시행일 기준 통합본"이고 받을 때 알려진 공포까지만 담는다(docs/sources.md). 그래서 받아 둔 시행예정본과
// 같은 시행일에 더 새 공포가 나오면(연말 개정: 12월 공포 · 1월 1일 시행) 다시 받아야 한다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { planFetch } from "../src/corpus/fetchPlan.ts";
import type { LawVersion } from "../src/corpus/lawApi.ts";

const v = (effectiveDate: string, promulgationDate: string, mst: string): LawVersion => ({
  lawId: "001565",
  mst,
  name: "소득세법",
  kind: "법률",
  status: "시행예정",
  effectiveDate,
  promulgationDate,
  revisionType: "일부개정",
});

test("받은 적 없는 시행일은 받는다", () => {
  const plan = planFetch([v("20270101", "20251223", "270001")], []);
  assert.deepEqual(plan.map((p) => [p.version.mst, p.replaces]), [["270001", undefined]]);
});

test("같은 시행일 · 같은 MST면 받지 않는다", () => {
  assert.deepEqual(planFetch([v("20270101", "20251223", "270001")], [v("20270101", "20251223", "270001")]), []);
});

test("같은 시행일에 더 새 공포가 나오면 다시 받고, 옛 항목을 바꾼다고 알린다", () => {
  const have = [v("20270101", "20251223", "270001")];
  const list = [v("20270101", "20251223", "270001"), v("20270101", "20261231", "280555")];
  const plan = planFetch(list, have);
  assert.deepEqual(plan.map((p) => [p.version.mst, p.replaces]), [["280555", "270001"]]);
});

test("같은 시행일에 공포가 여럿이면 가장 최근 공포 하나만(목록 순서와 무관)", () => {
  const list = [v("20270101", "20261231", "280555"), v("20270101", "20251223", "270001"), v("20270101", "20260630", "275000")];
  assert.deepEqual(planFetch(list, []).map((p) => p.version.mst), ["280555"]);
});

test("공포일이 같으면 MST가 큰 쪽(숫자로 비교 — '99999' < '100000')", () => {
  const list = [v("20270101", "20261231", "99999"), v("20270101", "20261231", "100000")];
  assert.deepEqual(planFetch(list, []).map((p) => p.version.mst), ["100000"]);
});

test("목록의 것이 받아 둔 것보다 옛 공포면 받지 않는다(되돌리지 않는다)", () => {
  const have = [v("20270101", "20261231", "280555")];
  assert.deepEqual(planFetch([v("20270101", "20251223", "270001")], have), []);
});
