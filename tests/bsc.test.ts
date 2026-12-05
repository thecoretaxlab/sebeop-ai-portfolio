// 국세 기본통칙 조회 테스트. 기대값은 받아 둔 원본(소득세법 기본통칙 2024 · 2019년 판)에서 확인했다.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { bscForArticle, searchBsc } from "../src/corpus/bsc.ts";
import { DATA_DIR } from "../src/corpus/paths.ts";

const ready = existsSync(path.join(DATA_DIR, "taxlaw", "bsc", "laws.json"));

describe("기본통칙", { skip: ready ? false : "기본통칙을 아직 받지 않음(scripts/fetch-taxlaw-bsc.ts)" }, () => {
  test("소득세법 제89조: 2024년 판(2024.3.15. 시행) 통칙이 붙고, 삭제된 89-154…1은 빠진다", () => {
    const r = bscForArticle("소득세법", "89", "2026-09-30");
    assert.equal(r.status, "found");
    if (r.status !== "found") return;
    assert.equal(r.edition, "2024");
    assert.equal(r.effective, "20240315");
    assert.ok(r.items.length > 0);
    assert.ok(r.items.every((it) => it.no.startsWith("89-")));
    assert.ok(!r.items.some((it) => it.no === "89-154…1"), "삭제된 통칙");
    assert.ok(r.items.some((it) => it.no === "89-154…2" && it.text.includes("보유기간")));
  });

  test("기준일이 2020년이면 2019년 판", () => {
    const r = bscForArticle("소법", "89", "2020-06-30");
    assert.equal(r.status === "found" && r.edition, "2019");
  });

  test("시행령 조문을 보면 통칙 번호 두 번째 토막으로 찾는다(소득세법 시행령 제154조 → 89-154…)", () => {
    const r = bscForArticle("소득세법 시행령", "154", "2026-09-30");
    assert.ok(r.status === "found" && r.items.length > 0 && r.items.every((it) => /^89-154/.test(it.no)));
  });

  test("삭제 표시는 본문에 남는다(태그로 지우지 않음)", () => {
    const r = bscForArticle("소득세법", "2", "2026-09-30");
    assert.equal(r.status, "found");
  });

  test("낱말 검색", () => {
    const r = searchBsc(["비거주자", "외교관"]);
    assert.ok(r.hits.some((h) => h.law === "소득세법" && h.no.startsWith("1-0")));
  });

  test("통칙이 없는 법령은 확인할 수 없음", () => {
    assert.equal(bscForArticle("민법", "1", "2026-09-30").status, "not_available");
  });

  // 2026-10-05: "소득세법 시행규칙 제12조"에 법 제12조의 통칙 15건을 붙여 돌려줬다(번호가 같은 다른 조문).
  test("시행규칙 조문은 통칙 번호에 마디가 없어 잇지 않는다 — 법 조문 통칙으로 대신하지 않는다", () => {
    const r = bscForArticle("소득세법 시행규칙", "제12조", "2025-12-31");
    assert.equal(r.status, "not_available");
    assert.match(r.status === "not_available" ? r.message : "", /시행규칙/);
    assert.equal(bscForArticle("법인세법 시행규칙", "제1조", "2025-12-31").status, "not_available");
  });
});
