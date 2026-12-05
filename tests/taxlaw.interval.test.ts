// 국세법령정보시스템 요청 간격은 2초 이상(CLAUDE.md · docs/sources.md). 환경변수가 비었거나 숫자가 아니거나 2000보다 작아도 그 아래로 내려가지 않는다(2026-09-30 검토에서 추가).
import assert from "node:assert/strict";
import { test } from "node:test";
import { taxlawIntervalMs } from "../src/corpus/taxlaw.ts";

test("요청 간격은 2000ms 아래로 내려가지 않는다", () => {
  assert.equal(taxlawIntervalMs(undefined), 2000);
  assert.equal(taxlawIntervalMs(""), 2000);
  assert.equal(taxlawIntervalMs("abc"), 2000);
  assert.equal(taxlawIntervalMs("500"), 2000);
  assert.equal(taxlawIntervalMs("-1"), 2000);
  assert.equal(taxlawIntervalMs("3000"), 3000);
});
