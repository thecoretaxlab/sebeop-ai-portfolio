// 개정 전후 한눈에 테스트: 개정마다 바뀐 글자와 그 무렵 부칙이 짝지어지는지.
// 기대값은 수집 원문(소득세법 제97조의2 · 제45조)과 그 부칙에서 확인했다.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getTimeline, type Timeline } from "../src/search/timeline.ts";

async function tl(law: string, article: string, asOf: string): Promise<Timeline> {
  const t = await getTimeline(law, article, asOf);
  assert.equal(t.status, "found");
  return t as Timeline;
}

describe("소득세법 제97조의2 이월과세", () => {
  test("2023.1.1 개정: 5년 → 10년, 부칙 <2022.12.31> 제18조 경과조치", async () => {
    const t = await tl("소득세법", "97의2", "2026-09-29");
    const c = t.changes.find((x) => x.from === "20230101");
    assert.ok(c);
    assert.ok(c.pairs.some((p) => p.old === "5년" && p.new === "10년"));
    const a = c.addenda.find((x) => x.promulgationDate === "20221231" && x.provision === "제18조");
    assert.equal(a?.kind, "경과조치");
  });

  test("2025.1.1 개정: 주식 1년 괄호 추가, 부칙 <2024.12.31> 제8조 적용례", async () => {
    const t = await tl("소득세법", "97의2", "2026-09-29");
    const c = t.changes.find((x) => x.from === "20250101");
    assert.ok(c?.pairs.some((p) => p.old === "" && p.new.includes("제94조제1항제3호에 따른 자산의 경우에는 1년")));
    assert.ok(c?.addenda.some((x) => x.promulgationDate === "20241231" && x.kind === "적용례"));
  });

  test("현행 본문에 '10년'이 2023 개정 표시(개정 전 5년)로 잡힌다", async () => {
    const t = await tl("소득세법", "97의2", "2026-09-29");
    assert.ok(t.marks.some((m) => m.from === "20230101" && m.old === "5년"));
  });

  test("2022년 시행본으로 보면 그 뒤 개정은 later", async () => {
    const t = await tl("소득세법", "97의2", "2022-06-01");
    assert.equal(t.changes.find((x) => x.from === "20230101")?.later, true);
    assert.ok(!t.marks.some((m) => m.from === "20230101"), "보고 있는 시행본 뒤의 개정은 본문에 표시하지 않는다");
  });

  test("연혁 표시(<개정 …>)만 바뀐 것은 짝으로 내지 않는다", async () => {
    const t = await tl("소득세법", "97의2", "2026-09-29");
    for (const c of t.changes) for (const p of c.pairs) assert.ok(!/^[\d.,\s<>]*$/.test(p.new + p.old), JSON.stringify(p));
  });
});

describe("소득세법 제45조 이월결손금", () => {
  test("2021.1.1 개정: 10년 → 15년, 부칙 <2020.12.29>", async () => {
    const t = await tl("소득세법", "45", "2026-09-29");
    const c = t.changes.find((x) => x.from === "20210101");
    assert.ok(c?.pairs.some((p) => p.old === "10년" && p.new === "15년"));
    assert.ok(c?.addenda.some((x) => x.promulgationDate === "20201229"));
  });
});

// 공포 한 번에 시행일이 여럿인 개정(2024.12.31 공포: 일부 2025.1.1 · 일부 2025.7.1 시행).
// 뒤 시행일 카드에도 그 공포의 부칙이 붙어야 한다 — 공포일이 직전 구간 시작(2025.1.1)보다 앞이어도.
describe("소득세법 제17조 — 시행일이 갈리는 개정", () => {
  test("2025.7.1 시행 카드에 부칙 <2024.12.31>의 적용례가 붙는다", async () => {
    const t = await tl("소득세법", "제17조", "2026-09-30");
    const c = t.changes.find((x) => x.from === "20250701");
    assert.ok(c, "2025.7.1 개정 카드가 있어야 한다");
    assert.equal(c.promulgationDate, "20241231");
    assert.ok(c.addenda.some((a) => a.promulgationDate === "20241231" && a.kind === "적용례"), "2024.12.31 부칙 적용례");
  });
});
