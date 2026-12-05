// 세무일정 기간 처리 테스트(2026-09-30 검토에서 추가). 자료 없이 돈다 — 근거 문구 확인(verified)은 보지 않는다.
//   1. 기간이 날짜가 아니면 예외 · 무한 루프 없이 빈 목록 (from="2020-13-01"이면 달 번호가 12를 넘어 영원히 돌았다)
//   2. 법정 기한이 앞달 말일인데 휴일 순연으로 이달 초가 된 기한(2026-05-31(일) → 6-01)은 from이 6-01이어도 나와야 한다
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deadlines } from "../src/search/schedule.ts";

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${ms}ms 안에 끝나지 않음`)), ms))]);

describe("세무일정 기간", () => {
  test("날짜가 아닌 기간은 빈 목록 — 예외도 무한 루프도 없이", async () => {
    for (const [from, to] of [
      ["2020-13-01", "2021-13-01"],
      ["abc", "2026-12-31"],
      ["2026-01-01", "def"],
      ["", ""],
      ["2026-99-99", "2026-99-99"],
    ]) {
      assert.deepEqual(await withTimeout(deadlines(from, to), 3000), [], `${from} ~ ${to}`);
    }
  });

  test("끝이 시작보다 앞서면 빈 목록", async () => {
    assert.deepEqual(await withTimeout(deadlines("2026-12-31", "2026-01-01"), 3000), []);
  });

  test("앞달 말일 기한이 휴일 순연으로 이달 초가 되면, 이달부터 보는 기간에도 나온다 (2026-05-31 일요일 → 6-01)", async () => {
    const list = await deadlines("2026-06-01", "2026-06-30");
    const d = list.find((x) => x.name === "종합소득세 확정신고 · 납부");
    assert.ok(d, "6월 1일로 순연된 종합소득세 확정신고가 있어야 한다");
    assert.equal(d.date, "2026-06-01");
    assert.equal(d.statutory, "2026-05-31");
  });

  test("기간 밖으로 순연된 기한은 그 기간에 넣지 않는다 (5월만 보면 6-01은 없다)", async () => {
    const list = await deadlines("2026-05-01", "2026-05-31");
    assert.ok(!list.some((x) => x.date === "2026-06-01"));
    assert.ok(list.every((x) => x.date >= "2026-05-01" && x.date <= "2026-05-31"));
  });
});
