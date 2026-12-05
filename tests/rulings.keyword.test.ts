// 재결례 · 판례 키워드 검색 골든 테스트 (검색 모드용).
// 기대값은 색인의 실제 항목(2026-09-14 조회로 확인)과, 검색이 지켜야 할 성질(AND · 띄어쓰기 무시 · 제목 우선 · 필터)이다.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { findRulings, searchRulings, type RulingsFound, type RulingsResult, type SearchFound, type SearchResult } from "../src/corpus/rulings.ts";

function found(r: SearchResult): SearchFound {
  assert.equal(r.status, "found", r.status === "not_available" ? r.message : "");
  return r as SearchFound;
}

function foundArticle(r: RulingsResult): RulingsFound {
  assert.equal(r.status, "found", r.status === "not_available" ? r.message : "");
  return r as RulingsFound;
}

describe("키워드 검색", () => {
  test("이월결손금 부동산임대 → 조심 2021서7014(제목에 두 단어 모두)가 상위에", async () => {
    const r = found(await searchRulings("이월결손금 부동산임대", { limit: 10 }));
    assert.ok(r.total > 0);
    const idx = r.hits.findIndex((h) => h.caseNo === "조심 2021서7014");
    assert.ok(idx >= 0 && idx < 5, `순위 ${idx}`);
    assert.ok(r.hits[0].matched.length === 2, "1위는 두 단어를 다 담아야 한다");
  });

  test("단어를 더하면 결과가 줄거나 같다 (AND)", async () => {
    const a = found(await searchRulings("이월결손금", { limit: 1 }));
    const b = found(await searchRulings("이월결손금 부동산임대", { limit: 1 }));
    const c = found(await searchRulings("이월결손금 부동산임대 추계", { limit: 1 }));
    assert.ok(a.total >= b.total && b.total >= c.total, `${a.total} ≥ ${b.total} ≥ ${c.total}`);
    assert.ok(a.total > b.total);
  });

  test("띄어쓰기를 무시한다: '부동산 임대업' = '부동산임대업'", async () => {
    const a = found(await searchRulings("부동산 임대업 결손금", { limit: 1 }));
    const b = found(await searchRulings("부동산임대업 결손금", { limit: 1 }));
    assert.equal(a.total, b.total);
  });

  test("제목에 있는 건이 요지에만 있는 건보다 앞선다", async () => {
    const r = found(await searchRulings("이월과세", { limit: 30 }));
    const firstSummaryOnly = r.hits.findIndex((h) => !h.matched.every((m) => m.in === "title"));
    const lastTitleHit = r.hits.map((h) => h.matched.every((m) => m.in === "title")).lastIndexOf(true);
    if (firstSummaryOnly >= 0 && lastTitleHit >= 0) assert.ok(lastTitleHit < firstSummaryOnly);
  });

  test("필터: 출처 · 세목 · 기간", async () => {
    const prec = found(await searchRulings("부당행위계산", { sources: ["prec"], limit: 5 }));
    assert.ok(prec.hits.every((h) => h.src === "prec"));
    const yang = found(await searchRulings("취득가액", { tag: "양도", limit: 5 }));
    assert.ok(yang.hits.every((h) => h.tag === "양도"));
    const old = found(await searchRulings("이월결손금", { until: "2015-12-31", since: "2010-01-01", limit: 5 }));
    assert.ok(old.hits.every((h) => h.date >= "20100101" && h.date <= "20151231"));
  });

  test("조문 조회에 키워드를 얹으면 그 조문 건 안에서 좁힌다", async () => {
    const all = foundArticle(await findRulings("소득세법", "제45조", { limit: 1 }));
    const narrowed = foundArticle(await findRulings("소득세법", "제45조", { keywords: "추계", limit: 1 }));
    assert.ok(narrowed.total < all.total && narrowed.total > 0, `${narrowed.total} < ${all.total}`);
  });

  test("한 건이 같은 조문을 여러 번 적어도 결과에는 한 번만 나온다", async () => {
    const r = foundArticle(await findRulings("소득세법", "제101조", { keywords: "실질적으로 귀속", sources: ["prec"], limit: 10 }));
    const ids = r.hits.map((h) => h.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  test("맞는 자리 요약(snippet)에 검색어가 들어 있다", async () => {
    const r = found(await searchRulings("가산세 정당한 사유", { limit: 5 }));
    for (const h of r.hits) assert.ok(h.snippet.replace(/\s+/g, "").includes("가산세"), h.snippet);
  });

  test("0건이면 0건이라고 한다", async () => {
    const r = found(await searchRulings("xqzv없는말", { limit: 5 }));
    assert.equal(r.total, 0);
    assert.ok(r.notes.some((n) => n.includes("없습니다")));
  });

  test("0건이고 검색어가 여럿이면, 하나 뺀 검색의 건수를 제안한다", async () => {
    const r = found(await searchRulings("연금계좌 인출 순서", { limit: 5 }));
    assert.equal(r.total, 0);
    assert.ok(r.suggestions && r.suggestions.length > 0);
    assert.ok(r.suggestions![0].total > 0);
    assert.ok(r.suggestions!.every((s) => s.query.split(" ").length === 2));
  });

  test("빈 검색어는 확인 불가(invalid_input)", async () => {
    const r = await searchRulings("   ");
    assert.equal(r.status, "not_available");
  });
});
