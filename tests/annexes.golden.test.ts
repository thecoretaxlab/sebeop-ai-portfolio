// 별표 · 서식 조회 골든 테스트.
// 기대값은 기억이 아니라 받아 둔 시행본 원문(eflaw JSON의 별표.별표단위)에서 확인한 것이다(2026-09-29).
// 새로 받는 자료는 없다 — npm run fetch:laws 로 받은 원문만 쓴다.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  getAnnex,
  listAnnexes,
  parseAnnexLabel,
  searchAnnexes,
  type AnnexFound,
  type AnnexMiss,
  type AnnexResult,
  type AnnexesFound,
  type AnnexesResult,
  type AnnexSearchResult,
} from "../src/corpus/annexes.ts";

function found(r: AnnexResult): AnnexFound {
  assert.equal(r.status, "found", r.status === "not_available" ? r.message : "");
  return r as AnnexFound;
}

function foundList(r: AnnexesResult): AnnexesFound {
  assert.equal(r.status, "found", r.status === "not_available" ? r.message : "");
  return r as AnnexesFound;
}

function notAvailable(r: AnnexResult | AnnexesResult | AnnexSearchResult, reason: AnnexMiss["reason"]): AnnexMiss {
  assert.equal(r.status, "not_available");
  const n = r as AnnexMiss;
  assert.equal(n.reason, reason);
  assert.ok(n.message.length > 0, "이유 설명이 있어야 한다");
  return n;
}

// ── 기준일 시행본의 별표: 개정 경계 ────────────────────────────────

// 소득세법 시행령 [별표 1] 농가부업규모 축산의 범위 — 2026.2.27 개정으로 "개 500마리" 행이 생겼다.
describe("소득세법 시행령 별표 1 (농가부업규모 축산)", () => {
  test("2026-02-26: 개 행 없음, 개정 2012.2.2", () => {
    const r = found(getAnnex("소득세법 시행령", "별표 1", "2026-02-26"));
    assert.equal(r.annex.title, "농가부업규모 축산의 범위(제9조제1항제1호 관련)");
    assert.equal(r.annex.revision, "개정 2012.2.2");
    assert.ok(!r.annex.text.includes("500마리"));
    assert.ok(r.version.effectiveDate < "20260227");
  });

  test("2026-02-27: 시행일 당일부터 개 500마리", () => {
    const r = found(getAnnex("소득세법 시행령", "별표 1", "2026-02-27"));
    assert.equal(r.version.effectiveDate, "20260227");
    assert.equal(r.annex.revision, "개정 2026. 2. 27.");
    assert.ok(r.annex.text.includes("500마리"));
    assert.ok(r.annex.text.includes("■ 소득세법 시행령 [별표 1]"), "원문 머리 줄을 그대로 둔다");
  });

  test("파일은 법제처 내려받기 주소(HWP · PDF · 이미지)", () => {
    const r = found(getAnnex("소득세법 시행령", "별표 1", "2026-09-29"));
    const re = /^https:\/\/www\.law\.go\.kr\/LSW\/flDownload\.do\?flSeq=\d+$/;
    assert.match(r.annex.files.hwp ?? "", re);
    assert.match(r.annex.files.pdf ?? "", re);
    assert.ok(r.annex.files.images.length >= 1);
    assert.notEqual(r.annex.files.hwp, r.annex.files.pdf);
  });
});

// 법인세법 시행규칙 [별표 5] 건축물 등의 기준내용연수 — 제목 · 개정 표시가 시행본마다 다르다.
describe("법인세법 시행규칙 별표 5 (건축물 내용연수)", () => {
  test("2024-06-30 시행본: 개정 2024. 3. 22.", () => {
    const r = found(getAnnex("법인세법 시행규칙", "별표 5", "2024-06-30"));
    assert.equal(r.annex.title, "건축물 등의 기준내용연수 및 내용연수범위(제15조제3항 관련)");
    assert.equal(r.annex.revision, "개정 2024. 3. 22.");
  });

  test("2025-12-31 시행본: 개정 2024. 11. 11.", () => {
    const r = found(getAnnex("법인세법 시행규칙", "별표 5", "2025-12-31"));
    assert.equal(r.annex.revision, "개정 2024. 11. 11.");
  });

  test("2020-01-01 시행본: 옛 제목(…범위표)", () => {
    const r = found(getAnnex("법인세법 시행규칙", "별표 5", "2020-01-01"));
    assert.equal(r.annex.title, "건축물 등의 기준내용연수 및 내용연수범위표(제15조제3항 관련)");
    assert.equal(r.annex.revision, "개정 2019. 3. 20.");
  });
});

describe("목록", () => {
  test("법인세법 시행규칙 별표: 원문 순서, 삭제된 번호는 deleted", () => {
    const r = foundList(listAnnexes("법인세법 시행규칙", "2025-12-31", { kind: "별표", withText: false }));
    assert.equal(r.annexes[0].label, "별표 1");
    assert.equal(r.annexes[0].deleted, true);
    const six = r.annexes.find((a) => a.label === "별표 6");
    assert.equal(six?.title, "업종별 자산의 기준내용연수 및 내용연수범위(제15조제3항 관련)");
    assert.equal(six?.deleted, false);
    assert.ok(r.annexes.some((a) => a.label === "별표 6의2" && a.deleted), "가지번호 표기");
    assert.ok(r.annexes.every((a) => a.kind === "별표" && a.text === ""));
  });

  test("서식 표기: 별지 제N호서식 · 별지 제N호의M서식", () => {
    const r = foundList(listAnnexes("소득세법 시행규칙", "2026-09-29", { kind: "서식", withText: false }));
    assert.equal(r.annexes[0].label, "별지 제1호서식");
    assert.equal(r.annexes[0].title, "납세지신고서");
    assert.ok(r.annexes.some((a) => a.label === "별지 제84호의4서식"));
    assert.ok(r.annexes.length > 200);
  });

  test("약칭도 받는다: 소칙 = 소득세법 시행규칙", () => {
    const r = foundList(listAnnexes("소칙", "2026-09-29", { withText: false }));
    assert.equal(r.law, "소득세법 시행규칙");
  });

  test("서식은 글자와 함께 HWP 주소", () => {
    const r = found(getAnnex("소득세법 시행규칙", "별지 제84호서식", "2026-09-29"));
    assert.ok(r.annex.title.startsWith("양도소득(국외전출자)과세표준 신고 및 납부계산서"));
    assert.ok(r.annex.files.hwp);
    assert.equal(r.annex.kind, "서식");
  });
});

// ── 제목 검색 ─────────────────────────────────────────────────────

describe("searchAnnexes", () => {
  test("내용연수 별표: 법인세법 시행규칙 별표 2 · 3 · 5 · 6", () => {
    const r = searchAnnexes("내용연수", { asOf: "2026-09-29", kind: "별표" });
    assert.equal(r.status, "found");
    if (r.status !== "found") return;
    assert.deepEqual(
      r.hits.map((h) => `${h.law} ${h.label}`),
      ["법인세법 시행규칙 별표 2", "법인세법 시행규칙 별표 3", "법인세법 시행규칙 별표 5", "법인세법 시행규칙 별표 6"],
    );
  });

  test("여러 낱말은 모두 들어 있어야 한다(띄어쓰기 무시)", () => {
    const r = searchAnnexes("양도소득세 간편신고서", { asOf: "2026-09-29" });
    assert.equal(r.status, "found");
    if (r.status !== "found") return;
    assert.ok(r.hits.some((h) => h.law === "소득세법 시행규칙" && h.label === "별지 제84호의4서식"));
    assert.ok(r.hits.every((h) => h.title.replace(/\s/g, "").includes("간편신고서")));
  });

  test("법령명 · 번호로도 찾는다", () => {
    const r = searchAnnexes("법인세법시행규칙 별표6", { asOf: "2026-09-29" });
    assert.equal(r.status, "found");
    if (r.status !== "found") return;
    assert.ok(r.hits.some((h) => h.law === "법인세법 시행규칙" && h.label === "별표 6"));
  });

  test("삭제된 번호는 기본으로 빼고, includeDeleted면 넣는다", () => {
    const a = searchAnnexes("법인세법 시행규칙 삭제", { asOf: "2026-09-29", kind: "별표" });
    const b = searchAnnexes("법인세법 시행규칙 삭제", { asOf: "2026-09-29", kind: "별표", includeDeleted: true });
    assert.ok(a.status === "found" && b.status === "found");
    if (a.status !== "found" || b.status !== "found") return;
    assert.equal(a.total, 0);
    assert.ok(b.hits.some((h) => h.label === "별표 1"));
  });

  test("빈 검색어는 invalid_input", () => {
    notAvailable(searchAnnexes("  "), "invalid_input");
  });
});

// ── 확인할 수 없음 ────────────────────────────────────────────────

describe("확인할 수 없음", () => {
  test("없는 번호: annex_not_in_force", () => {
    notAvailable(getAnnex("소득세법 시행령", "별표 99", "2026-09-29"), "annex_not_in_force");
  });

  test("수집 범위 이전: before_coverage", () => {
    const n = notAvailable(getAnnex("소득세법 시행령", "별표 1", "1940-01-01"), "before_coverage");
    assert.equal(n.coverage?.from, "19490805");
  });

  test("번호 표기를 해석하지 못함: unparseable_label", () => {
    notAvailable(getAnnex("소득세법 시행령", "첫번째 표", "2026-09-29"), "unparseable_label");
  });

  test("수집 대상이 아닌 법령: unknown_law", () => {
    notAvailable(listAnnexes("도로교통법 시행규칙", "2026-09-29"), "unknown_law");
  });

  test("날짜 오류: invalid_input", () => {
    notAvailable(listAnnexes("소득세법 시행령", "2026-02-30"), "invalid_input");
  });
});

describe("parseAnnexLabel", () => {
  const cases: [string, string, string, string][] = [
    ["별표 1", "별표", "1", ""],
    ["[별표 1의2]", "별표", "1", "2"],
    ["별표6", "별표", "6", ""],
    ["별지 제3호서식", "서식", "3", ""],
    ["별지3호의2서식", "서식", "3", "2"],
    ["제84호의4서식", "서식", "84", "4"],
    ["서식 3", "서식", "3", ""],
  ];
  for (const [input, kind, number, branch] of cases) {
    test(input, () => assert.deepEqual(parseAnnexLabel(input), { kind, number, branch }));
  }
  test("해석 못 함", () => assert.equal(parseAnnexLabel("표 1"), undefined));
});
