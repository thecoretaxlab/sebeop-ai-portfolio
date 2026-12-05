// 답변 속 "(YYYY.M.D. 시행본)" 표기 대조 — 시행본 날짜는 그 법령에 실제로 그날 시행된 시행본이 있어야 한다.
// 평가 15번 비교(2026-10-05): B는 기준일을 시행본으로 옮겨 적었다('조세특례제한법 시행령 §97의3 — 2018.7.16. 시행본', 실제 2018.4.1. 시행본),
// D는 시행일을 그대로 적어 같은 오류가 없었다. 기대값은 매니페스트의 시행일 목록에서 확인했다:
//   조특령 2018-07-16 · 2022-06-20 없음(2018-04-01 · 2022-04-01 시행본이 그날 시행 중), 2026-09-18 있음
//   조특법 2022-06-20 없음, 2026-09-18 있음 / 민간임대주택에 관한 특별법 2026-07-16 없음(2026-01-02) / 국세기본법 2026-08-11 있음
//   D가 적은 시행본(조특법 2018.5.29. · 2021.4.6. · 2025.4.1. · 2026.7.1., 조특령 2018.4.1. · 2022.8.18. · 2026.7.1., 소득세법 · 시행령 2018.7.1. …)은 모두 있음
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { checkVersionLabels } from "../src/eval/versionLabels.ts";

const ROOT = path.join(import.meta.dirname, "..");
const answer = (run: string) => {
  const r = JSON.parse(readFileSync(path.join(ROOT, "eval", "runs", run, "results.json"), "utf8"));
  return r.rows.find((x: any) => x.result.text.includes("시행본")).result.text as string;
};
const bad = (text: string) =>
  [...new Set(checkVersionLabels(text).filter((c) => c.status === "not_version").map((c) => `${c.law}|${c.date}`))].sort();

describe("시행본 표기 대조(checkVersionLabels)", () => {
  test("평가 15번 B: 기준일을 시행본으로 적은 네 가지를 찾는다", () => {
    assert.deepEqual(bad(answer("20260930-1147")), [
      "민간임대주택에 관한 특별법|2026-07-16",
      "조세특례제한법 시행령|2018-07-16",
      "조세특례제한법 시행령|2022-06-20",
      "조세특례제한법|2022-06-20",
    ]);
  });

  test("평가 15번 D: 시행일을 그대로 적은 답에는 거짓 경고가 없다", () => {
    const checks = checkVersionLabels(answer("20260930-1155-deep"));
    assert.ok(checks.filter((c) => c.status === "ok").length >= 10, JSON.stringify(checks));
    assert.deepEqual(bad(answer("20260930-1155-deep")), []);
  });

  test("경고에는 그날 시행 중이던 시행본을 함께 알려 준다", () => {
    const [c] = checkVersionLabels("- 조세특례제한법 시행령 §97의3 — 2018.7.16. 시행본");
    assert.equal(c.status, "not_version");
    assert.ok(c.note?.includes("2018-04-01"), c.note);
  });

  test("법령명 뒤에 붙은 괄호 · 바로 뒤에 오는 법령명 · 약칭", () => {
    assert.equal(checkVersionLabels("현행 조특법 §97의3(2026.9.18. 시행본)은")[0].status, "ok");
    assert.equal(checkVersionLabels("따르는데, 2018.7.16. 시행본 조특령 §97의3제3항제4호는")[0].law, "조세특례제한법 시행령");
  });

  test("법령을 알 수 없거나 날짜가 온전하지 않으면 대조하지 않는다(단정하지 않음)", () => {
    assert.deepEqual(checkVersionLabels("### 종전 규정(2021.4.6. 시행본으로 확인)"), []);
    assert.deepEqual(checkVersionLabels("- 소득세법 §168 — 2026년 시행본"), []);
    const u = checkVersionLabels("도로교통법 제1조(2020.1.1. 시행본)");
    assert.ok(u.every((c) => c.status === "unverifiable"), JSON.stringify(u));
  });
});
