// 이용 기록 집계(src/web/insights.ts) 테스트 — 순수 함수라 파일 없이 가짜 사건으로 돈다. 구현보다 먼저 썼다.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { UsageEvent } from "../src/web/events.ts";
import { buildInsights, digestMarkdown } from "../src/web/insights.ts";

let seq = 0;
/** 가짜 사건: 2026-10(한국 시간) 안의 시각을 차례로 준다 */
function ev(over: Partial<UsageEvent> & Pick<UsageEvent, "kind">): UsageEvent {
  seq++;
  const at = over.at ?? new Date(Date.UTC(2026, 9, 1, 0, 0, seq)).toISOString(); // 2026-10-01 09:00:ss KST
  return {
    v: 1,
    at,
    id: `20261001-0900${String(seq).padStart(2, "0")}-${seq.toString(16).padStart(6, "0")}`,
    site: "local",
    actor: "local",
    via: "search_ui",
    outcome: { status: "found" },
    payload: {},
    meta: { syncedAt: "2026-10-01" },
    ttl: "2y",
    ...over,
  };
}

const EVENTS: UsageEvent[] = [
  // 조문 열람 3 + 확인할 수 없음 1
  ev({ kind: "article_view", ref: { law: "소득세법", article: "제45조", label: "소득세법 제45조" }, asOf: "2025-12-31" }),
  ev({ kind: "article_view", ref: { law: "소득세법", article: "제45조", label: "소득세법 제45조" }, asOf: "2024-06-30" }),
  ev({ kind: "article_view", ref: { law: "조세특례제한법", article: "제97조의2", label: "조세특례제한법 제97조의2" }, asOf: "2022-01-01" }),
  ev({ kind: "article_view", ref: { law: "소득세법", article: "제45조" }, asOf: "2010-01-01", outcome: { status: "not_available", reason: "not_found", message: "그날 시행본 없음" } }),
  // 검색 3(그중 부분 미스 1 · 전체 미스 1)
  ev({ kind: "search", payload: { q: "이월결손금" } }),
  ev({ kind: "search", payload: { q: "소법 45" }, outcome: { status: "found", misses: [{ part: "rulings", reason: "not_found" }] } }),
  ev({ kind: "search", payload: { q: "없는법 3조" }, outcome: { status: "not_available", reason: "unknown_law" } }),
  // 계산 4
  ev({ kind: "calc", via: "calc_ui", asOf: "2025-06-01", payload: { calc: "cgt", inputHash: "h1" } }),
  ev({ kind: "calc", via: "calc_ui", asOf: "2025-06-01", payload: { calc: "cgt", inputHash: "h1" } }),
  ev({ kind: "calc", via: "calc_ui", asOf: "2025-11-01", payload: { calc: "acq" }, outcome: { status: "not_available", reason: "invalid_input", fields: ["houseCount", "adjustedArea"] } }),
  ev({ kind: "calc", via: "calc_ui", payload: { calc: "acq" }, outcome: { status: "not_available", reason: "unsupported", fields: ["cause"], message: "원시취득은 아직" } }),
  // 비교 2
  ev({ kind: "compare", via: "compare_ui", payload: { preset: "1주택", nullTotal: false, mixed: false } }),
  ev({ kind: "compare", via: "compare_ui", payload: { preset: "1주택", nullTotal: true, mixed: true } }),
  // 질문 2
  ev({ kind: "ask", via: "ask", meta: { syncedAt: "2026-10-01", model: "claude-opus-5", promptVersion: "2026-10-10.4" }, payload: { costUsd: 2, citationsBad: 1 }, link: { askId: "A1" } }),
  ev({ kind: "ask", via: "ask", meta: { syncedAt: "2026-10-01", model: "claude-opus-5", promptVersion: "2026-10-10.4" }, payload: { costUsd: 4, citationsBad: 0 }, link: { askId: "A2" } }),
  // 예규 열람(본문 없음) 1
  ev({ kind: "doc_view", ref: { src: "ntsCgmExpc", id: "123", label: "서면-2022-부동산-1930" }, payload: { hasBody: false } }),
  // 피드백 4 · 검수 2(하나는 지난달)
  ev({ kind: "feedback", via: "ask", payload: { verdict: "wrong", why: "wrong_citation" }, link: { target: "A1", targetKind: "ask", askId: "A1" }, text: { stored: true } }),
  ev({ kind: "feedback", via: "calc_ui", payload: { verdict: "unsure" }, link: { target: "C1", targetKind: "calc" } }),
  ev({ kind: "feedback", via: "ask", payload: { verdict: "useful" }, link: { target: "A2", targetKind: "ask", askId: "A2" } }),
  ev({ kind: "feedback", via: "calc_ui", payload: { verdict: "wrong", why: "wrong_amount" }, link: { target: "C2", targetKind: "calc" } }),
  ev({ kind: "review", via: "api", payload: { minutes: 15, verdict: "fixed" }, link: { target: "C2", targetKind: "calc" } }),
  ev({ kind: "review", via: "api", at: "2026-09-20T01:00:00.000Z", payload: { minutes: 5 }, link: { target: "C9", targetKind: "calc" } }),
];

const HEADINGS = ["## 많이 본 조문", "## 확인할 수 없음", "## 계산기", "## 비교", "## 질문 모드", "## 예규 본문 수요", "## 검수 큐", "## 보존", "## 가림 점검", "## 다음에 만들 것"];

describe("buildInsights", () => {
  const i = buildInsights(EVENTS, { month: "2026-10", eventsFailed: 2, textOldest: "2026-08" });

  test("종류별 건수", () => {
    assert.deepEqual(i.counts, { article_view: 4, search: 3, calc: 4, compare: 2, ask: 2, doc_view: 1, feedback: 4, review: 2 });
  });

  test("많이 본 조문 — 찾은 것만, 횟수 내림차순, 기준일 연도별", () => {
    assert.deepEqual(i.articles, [
      { label: "소득세법 제45조", n: 2, asOfYears: { "2025": 1, "2024": 1 } },
      { label: "조세특례제한법 제97조의2", n: 1, asOfYears: { "2022": 1 } },
    ]);
  });

  test("확인할 수 없음 — 이유별 · 종류별 · 검색 100건당 · 원인 열쇠", () => {
    assert.deepEqual(i.misses.byReason, { not_found: 2, unknown_law: 1, invalid_input: 1, unsupported: 1 });
    assert.deepEqual(i.misses.byApi, { article_view: 1, "search/rulings": 1, search: 1, calc: 2 });
    assert.equal(i.misses.per100Searches, 166.7);
    const keys = i.misses.causeKeys.map((c) => c.key).sort();
    assert.deepEqual(keys, [
      "article_view|not_found|소득세법|제45조|2010",
      "calc|acq|invalid_input|houseCount,adjustedArea",
      "calc|acq|unsupported|cause",
      "search/rulings|not_found|||",
      "search|unknown_law|||",
    ]);
    const k = i.misses.causeKeys.find((c) => c.key.startsWith("article_view"))!;
    assert.equal(k.n, 1);
    assert.equal(k.first, k.last);
    assert.ok(k.first.startsWith("2026-10-01T00:00:04"));
  });

  test("검색이 없으면 100건당은 null", () => {
    assert.equal(buildInsights(EVENTS.filter((e) => e.kind !== "search"), { month: "2026-10" }).misses.per100Searches, null);
  });

  test("계산기 — 찾음 · 서로 다른 입력 · 빠진 입력 · 지원 안 함 · 기준일 연도", () => {
    assert.deepEqual(i.calc, {
      cgt: { found: 2, distinct: 1, invalidFields: {}, unsupported: {}, byAsOfYear: { "2025": 2 } },
      acq: { found: 0, distinct: 0, invalidFields: { houseCount: 1, adjustedArea: 1 }, unsupported: { cause: 1 }, byAsOfYear: { "2025": 1 } },
    });
  });

  test("비교 — 경우표별 합계 없음 · 섞임 비율", () => {
    assert.deepEqual(i.compare.byPreset, { "1주택": { n: 2, nullTotalRate: 0.5, mixedRate: 0.5 } });
  });

  test("질문 모드 — 모델별 건수 · 평균 비용 · 인용 결함 · 피드백 비율(askId로 잇는다)", () => {
    assert.deepEqual(i.ask, { "claude-opus-5": { n: 2, avgCostUsd: 3, citationsBadRate: 0.5, usefulRate: 0.5, wrongRate: 0.5 } });
  });

  test("예규 본문 수요 — 본문 없는 문서 열람", () => {
    assert.equal(i.docDemand.length, 1);
    assert.deepEqual([i.docDemand[0].src, i.docDemand[0].id, i.docDemand[0].n], ["ntsCgmExpc", "123", 1]);
    assert.ok(i.docDemand[0].lastAt.startsWith("2026-10-01T"));
  });

  test("피드백 — 판정 수 · 검수 큐(wrong 먼저, 검수된 것은 뺀다) · 이달 검수 시간", () => {
    assert.deepEqual(i.feedback.verdicts, { wrong: 2, unsure: 1, useful: 1 });
    assert.deepEqual(
      i.feedback.queue.map((q) => [q.targetKind, q.target, q.why]),
      [
        ["ask", "A1", "wrong_citation"],
        ["calc", "C1", "unsure"],
      ],
    );
    assert.equal(i.feedback.minutesThisMonth, 15);
  });

  test("보존 · 가림 점검 재료", () => {
    assert.deepEqual(i.retention, { textOldest: "2026-08", eventsFailed: 2, textStored: 1 });
  });

  test("빈 입력", () => {
    const z = buildInsights([], { month: "2026-10" });
    assert.deepEqual(z.articles, []);
    assert.equal(z.misses.per100Searches, null);
    assert.deepEqual(z.counts, {});
    assert.deepEqual(z.retention, { textOldest: null, eventsFailed: 0, textStored: 0 });
  });
});

test("검수 뒤 수정 필요·미검토로 되돌리면 다시 검수 큐에 남긴다", () => {
  const feedback = ev({ kind: "feedback", payload: { verdict: "wrong" }, link: { target: "case1", targetKind: "calc" } });
  const closed = ev({ kind: "review", at: "2026-10-10T01:00:00.000Z", payload: { verdict: "verified" }, link: { target: "case1" } });
  const reopened = ev({ kind: "review", at: "2026-10-11T01:00:00.000Z", payload: { verdict: "needs_fix" }, link: { target: "case1" } });
  assert.equal(buildInsights([feedback, closed]).feedback.queue.length, 0);
  assert.equal(buildInsights([feedback, reopened, closed]).feedback.queue.length, 1);
});

describe("digestMarkdown", () => {
  test("절 제목이 정해진 순서로 있고, 내용이 들어간다", () => {
    const md = digestMarkdown(buildInsights(EVENTS, { month: "2026-10", textOldest: "2026-08" }), "이용 기록 요약 — 2026-10");
    assert.ok(md.startsWith("# 이용 기록 요약 — 2026-10"));
    let pos = 0;
    for (const h of HEADINGS) {
      const at = md.indexOf(`\n${h}\n`);
      assert.ok(at > pos, `${h} 없음 또는 순서 틀림`);
      pos = at;
    }
    assert.ok(md.includes("소득세법 제45조"));
    assert.ok(md.includes("houseCount"));
    assert.ok(md.includes("ntsCgmExpc:123"));
    assert.ok(md.indexOf("A1") < md.indexOf("C1"));
    assert.ok(md.includes("2026-08"));
    assert.ok(md.includes("166.7"));
  });

  test("검수 큐는 10개까지, wrong 먼저", () => {
    const many = Array.from({ length: 12 }, (_, n) => ev({ kind: "feedback", payload: { verdict: n < 6 ? "unsure" : "wrong" }, link: { target: `T${n}`, targetKind: "calc" } }));
    const md = digestMarkdown(buildInsights(many, { month: "2026-10" }), "요약");
    const section = md.slice(md.indexOf("## 검수 큐"), md.indexOf("## 보존"));
    const rows = section.split("\n").filter((l) => /^- \[(wrong|unsure)\]/.test(l));
    assert.equal(rows.length, 10);
    assert.ok(rows.slice(0, 6).every((l) => l.startsWith("- [wrong]")));
    assert.ok(section.includes("2건 더"));
  });

  test("빈 집계도 모든 절을 그린다", () => {
    const md = digestMarkdown(buildInsights([], { month: "2026-10" }), "요약");
    for (const h of HEADINGS) assert.ok(md.includes(`\n${h}\n`), h);
    assert.ok(md.includes("기록 없음"));
  });
});
