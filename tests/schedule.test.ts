// 공휴일 · 세무일정 테스트.
// 공휴일 기대값은 「관공서의 공휴일에 관한 규정」(2026.4.30 개정) 규칙과 공개된 2026 · 2027년 달력으로 확인했다.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { holidays, nextBusinessDay } from "../src/search/holidays.ts";
import { deadlines } from "../src/search/schedule.ts";

describe("공휴일", () => {
  test("음력 명절(설 · 부처님 오신 날 · 추석)", () => {
    const h26 = holidays(2026);
    for (const d of ["2026-02-16", "2026-02-17", "2026-02-18", "2026-05-24", "2026-09-24", "2026-09-25", "2026-09-26"]) assert.ok(h26.has(d), d);
    const h27 = holidays(2027);
    for (const d of ["2027-02-06", "2027-02-07", "2027-02-08", "2027-05-13", "2027-09-14", "2027-09-15", "2027-09-16"]) assert.ok(h27.has(d), d);
    assert.ok(holidays(2025).has("2025-10-06"), "2025 추석");
  });

  test("2026 대체공휴일: 삼일절 3/2, 부처님 오신 날 5/25, 광복절 8/17, 개천절 10/5", () => {
    const h = holidays(2026);
    for (const d of ["2026-03-02", "2026-05-25", "2026-08-17", "2026-10-05"]) assert.match(h.get(d) ?? "", /대체공휴일/, d);
    assert.ok(!h.has("2026-09-28"), "추석이 토요일과 겹쳐도 대체하지 않는다(일요일만)");
  });

  test("2027 대체공휴일: 설 2/9, 노동절 5/3, 제헌절 7/19, 광복절 8/16, 개천절 10/4, 한글날 10/11, 성탄 12/27", () => {
    const h = holidays(2027);
    for (const d of ["2027-02-09", "2027-05-03", "2027-07-19", "2027-08-16", "2027-10-04", "2027-10-11", "2027-12-27"]) assert.match(h.get(d) ?? "", /대체공휴일/, d);
    assert.ok(!h.has("2027-06-07"), "현충일은 일요일이어도 대체하지 않는다");
  });

  test("선거일(holidays-extra.json)", () => {
    assert.ok(holidays(2026).has("2026-06-03"));
  });

  test("기한 순연: 2026-10-10(토) → 10-12(월), 2026-10-03(토) 개천절 연휴 → 10-06", () => {
    assert.equal(nextBusinessDay("2026-10-10").date, "2026-10-12");
    assert.equal(nextBusinessDay("2026-10-03").date, "2026-10-06");
  });
});

describe("세무일정", () => {
  test("2026년 10월: 원천세 10/12(순연), 부가세 예정 10/26(순연), 근거 문구 확인", async () => {
    const list = await deadlines("2026-10-01", "2026-10-31");
    const wh = list.find((d) => d.name === "원천세 신고 · 납부");
    assert.equal(wh?.date, "2026-10-12");
    assert.equal(wh?.statutory, "2026-10-10");
    assert.equal(wh?.verified, true, wh?.note);
    const vat = list.find((d) => d.name.startsWith("부가가치세 예정"));
    assert.equal(vat?.date, "2026-10-26");
    assert.equal(vat?.verified, true, vat?.note);
  });

  test("1년치 모든 기한의 근거 문구가 현행 조문에 있다", async () => {
    const list = await deadlines("2026-10-01", "2027-09-30");
    const bad = list.filter((d) => !d.verified);
    assert.deepEqual(bad.map((d) => `${d.name} ${d.date}: ${d.note}`), []);
    assert.ok(list.some((d) => d.name === "종합소득세 확정신고 · 납부" && d.date === "2027-05-31"));
    assert.ok(list.some((d) => d.name === "법인세 신고 · 납부" && d.date === "2027-03-31"));
  });
});
