// 3단비교(법률 ↔ 시행령 ↔ 시행규칙) 조회 골든 테스트.
// 기대값은 받아 둔 법제처 3단비교 원본(DATA_DIR/thdCmp, 2026-09-29 수집 — 소득세법 기준 280405_286211_286379)과
// 시행본 원문에서 확인한 것이다. 실행 전 수집 필요: npm run fetch:thdcmp -- 소득세법
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { resolveLaw } from "../src/corpus/corpus.ts";
import {
  extractUpperRefs,
  familyEdges,
  getDelegated,
  type DelegationFound,
  type DelegationMiss,
  type DelegationResult,
  type LinkedArticle,
} from "../src/corpus/delegation.ts";

function found(r: DelegationResult): DelegationFound {
  assert.equal(r.status, "found", r.status === "not_available" ? r.message : "");
  return r as DelegationFound;
}

function notAvailable(r: DelegationResult, reason: DelegationMiss["reason"]): DelegationMiss {
  assert.equal(r.status, "not_available");
  const n = r as DelegationMiss;
  assert.equal(n.reason, reason);
  assert.ok(n.message.length > 0, "이유 설명이 있어야 한다");
  return n;
}

const pick = (xs: LinkedArticle[], article: string) => xs.find((x) => x.article === article);

// ── 법제처 3단비교(현행 기준) ─────────────────────────────────────

describe("소득세법 제97조의2 (2026-09-29, 3단비교)", () => {
  test("시행령 제163조의2 — 위임 · 인용 모두", () => {
    const r = found(getDelegated("소득세법", "97의2", "2026-09-29"));
    assert.equal(r.source, "thdCmp");
    assert.equal(r.level, "법률");
    assert.equal(r.article, "제97조의2");
    assert.equal(r.title, "양도소득의 필요경비 계산 특례");
    const d = pick(r.시행령, "제163조의2");
    assert.equal(d?.law, "소득세법 시행령");
    assert.equal(d?.title, "양도소득의 필요경비 계산 특례");
    assert.deepEqual(d?.relations, ["위임", "인용"]);
    assert.equal(d?.inForce, true);
    assert.deepEqual(r.법률, [], "요청한 수준의 목록은 비어 있다");
    assert.deepEqual(
      r.versions.map((v) => `${v.level} ${v.effectiveDate} ${v.mst}`),
      ["법률 20260701 280405", "시행령 20260701 286211", "시행규칙 20260701 286379"],
    );
  });

  test("약칭 · 항 표기도 받는다(항은 무시하고 조 단위)", () => {
    const r = found(getDelegated("소법", "제97조의2제1항", "2026-09-29"));
    assert.ok(pick(r.시행령, "제163조의2"));
    assert.ok(r.notes.some((n) => n.code === "article_level"));
  });
});

describe("시행령을 거쳐 시행규칙까지", () => {
  test("소득세법 제97조 → 영 제163조 → 칙 제79조", () => {
    const r = found(getDelegated("소득세법", "97", "2026-09-29"));
    assert.equal(pick(r.시행령, "제163조")?.title, "양도자산의 필요경비");
    const rule = pick(r.시행규칙, "제79조");
    assert.equal(rule?.law, "소득세법 시행규칙");
    assert.equal(rule?.title, "양도자산의 필요경비 계산등");
    assert.deepEqual(rule?.via, ["제163조"]);
  });

  test("소득세법 제45조(이월결손금) → 영 제101조 위임", () => {
    const r = found(getDelegated("소득세법", "45", "2026-09-29"));
    assert.deepEqual(pick(r.시행령, "제101조")?.relations, ["위임", "인용"]);
    assert.equal(pick(r.시행령, "제101조")?.title, "결손금과 이월결손금의 공제");
  });
});

describe("시행령 · 시행규칙에서 위아래로", () => {
  test("소득세법 시행령 제163조의2 → 법 제94조 · 제97조 · 제97조의2", () => {
    const r = found(getDelegated("소득세법 시행령", "163의2", "2026-09-29"));
    assert.equal(r.level, "시행령");
    assert.deepEqual(
      r.법률.map((x) => x.article),
      ["제94조", "제97조", "제97조의2"],
    );
    assert.deepEqual(pick(r.법률, "제97조의2")?.relations, ["위임", "인용"]);
    assert.deepEqual(pick(r.법률, "제94조")?.relations, ["인용"]);
  });

  test("소득세법 시행규칙 제79조 → 영 제163조, 법 제97조(영 제163조를 거쳐) · 법 제94조(바로)", () => {
    const r = found(getDelegated("소득세법 시행규칙", "79", "2026-09-29"));
    assert.equal(r.level, "시행규칙");
    assert.ok(pick(r.시행령, "제163조"));
    assert.deepEqual(pick(r.법률, "제97조")?.via, ["제163조"]);
    assert.equal(pick(r.법률, "제94조")?.via, undefined, "칙 제79조가 법 제94조를 바로 적었다");
  });
});

// ── 옛 기준일: 본문 역참조 ─────────────────────────────────────────

describe("옛 기준일은 본문 역참조(parsed)", () => {
  test("2022-06-30 소득세법 제97조의2 → 영 제163조의2 (인용)", () => {
    const r = found(getDelegated("소득세법", "97의2", "2022-06-30"));
    assert.equal(r.source, "parsed");
    assert.deepEqual(pick(r.시행령, "제163조의2")?.relations, ["인용"]);
    assert.ok(r.notes.some((n) => n.code === "parsed_source"));
    assert.deepEqual(
      r.versions.map((v) => `${v.level} ${v.effectiveDate}`),
      ["법률 20220218", "시행령 20220531", "시행규칙 20220318"],
    );
  });

  // 본문 역참조가 3단비교의 인용 연결을 빠짐없이 재현하는지(같은 현행 시행본에서 맞대 봄)
  test("현행 소득세법: 3단비교 인용 연결을 본문 역참조가 모두 찾는다", () => {
    const t = familyEdges("소득세법", "2026-09-29", "thdCmp");
    const p = familyEdges("소득세법", "2026-09-29", "parsed");
    assert.ok(t && p);
    const key = (e: string[]) => [e[0], e[1], e[2], e[3]].map((s) => s.replace(/\s/g, "")).join("|");
    const parsed = new Set(p.edges.map(key));
    const cites = t.edges.filter((e) => e[4] === "인용").map(key);
    const missed = cites.filter((k) => !parsed.has(k));
    assert.ok(cites.length > 600);
    assert.deepEqual(missed, []);
  });
});

// ── 본문 표기 해석 ────────────────────────────────────────────────

describe("extractUpperRefs", () => {
  const lawId = (n: string) => {
    const r = resolveLaw(n);
    assert.ok(r.ok);
    return r.law.lawId;
  };
  const fam = () => ({ 법률: lawId("소득세법"), 시행령: lawId("소득세법 시행령") });
  const refs = (text: string, self: "시행령" | "시행규칙") =>
    extractUpperRefs(text, self, fam()).map((r) => `${r.level} ${r.key}`);

  test("이어 적은 조문: 법 제127조, 제156조, 제164조 및 제164조의2", () => {
    assert.deepEqual(refs("법 제127조, 제156조, 제164조 및 제164조의2를 적용하지 아니한다", "시행령"), [
      "법률 127",
      "법률 156",
      "법률 164",
      "법률 164의2",
    ]);
  });

  test("범위: 법 제10조부터 제12조까지 → 10 · 11 · 12", () => {
    assert.deepEqual(refs("법 제10조부터 제12조까지의 규정", "시행령"), ["법률 10", "법률 11", "법률 12"]);
  });

  test("항 · 호 · 목은 조로 모은다: 법 제94조제1항제2호가목 및 같은 항 제4호나목", () => {
    assert.deepEqual(refs("법 제94조제1항제2호가목 및 같은 항 제4호나목의 자산", "시행령"), ["법률 94"]);
  });

  test("시행규칙: 「소득세법」(이하 \"법\"이라 한다) 제53조제2항 및 영 제114조제1항", () => {
    assert.deepEqual(refs("거주자가 「소득세법」(이하 “법”이라 한다) 제53조제2항 및 영 제114조제1항에 따른 사유로", "시행규칙"), [
      "법률 53",
      "시행령 114",
    ]);
  });

  test("다른 법령은 넣지 않는다: 관세법 제240조 · 「조세특례제한법」 제97조 및 제98조 · 같은 법 제3조", () => {
    assert.deepEqual(refs("관세법 제240조의 규정에 의하여", "시행규칙"), []);
    assert.deepEqual(refs("「조세특례제한법」 제97조 및 제98조에 따른", "시행령"), []);
    assert.deepEqual(refs("「국세기본법」 제2조 및 같은 법 제3조", "시행령"), []);
  });

  test("시행령 본문의 \"영\"은 자기 자신이라 넣지 않는다", () => {
    assert.deepEqual(refs("이 영 제179조제11항", "시행령"), []);
  });
});

// ── 확인할 수 없음 ────────────────────────────────────────────────

describe("확인할 수 없음", () => {
  test("시행령 · 시행규칙이 없는 법률: no_related_law", () => {
    notAvailable(getDelegated("민법", "1", "2026-09-29"), "no_related_law");
  });

  test("없는 조문: article_not_in_force", () => {
    notAvailable(getDelegated("소득세법", "999", "2026-09-29"), "article_not_in_force");
  });

  test("수집 대상이 아닌 법령: unknown_law", () => {
    notAvailable(getDelegated("도로교통법", "1", "2026-09-29"), "unknown_law");
  });

  test("조문 표기 오류: unparseable_ref", () => {
    notAvailable(getDelegated("소득세법", "양도소득", "2026-09-29"), "unparseable_ref");
  });

  test("날짜 오류: invalid_input", () => {
    notAvailable(getDelegated("소득세법", "97의2", "어제"), "invalid_input");
  });
});
