// 조정대상지역 · 투기과열지구 지정 공고(국토교통부, 행정규칙 admrul) — 기준일에 어느 지역이 지정돼 있었는지를 기억이 아니라 원문으로 보기 위한 골든 테스트.
// 기대값은 법제처 목록(2026-10-10 확인, docs/sources.md "조정대상지역 · 투기과열지구 지정 공고"):
//   조정대상지역 지정(행정규칙ID 85055): 2100000221716 "조정대상지역 지정 해제" 시행 2023.1.5 · 2100000265026 지정 2025.10.16 · 2100000281588 추가 지정 2026.7.1(현행)
//   투기과열지구 지정(행정규칙ID 85053): 2100000221690 해제 2023.1.5 · 2100000265028 지정 2025.10.16 · 2100000281590 2026.7.1(현행)
// 공고는 조문내용이 비어 있고 지정 · 해제 지역이 제개정이유(reason)에 있다. 2023.1.5. 전 기준일은 자료 밖 → not_in_force로 그 사실을 알린다(CLAUDE.md 8).
// 실행 전: 서버에서 npm run fetch:rulings -- admrul → bash scripts/sync-admrul-from-server.sh (노트북 IP는 법제처 미등록)
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { admrulArticles } from "../src/answer/materials.ts";
import { getAdmrul, searchAdmrul, type AdmrulFound } from "../src/corpus/admrul.ts";

function found(r: ReturnType<typeof getAdmrul>): AdmrulFound {
  assert.equal(r.status, "found", r.status === "not_available" ? r.message : "");
  return r as AdmrulFound;
}

describe("조정대상지역 지정 공고(85055)", () => {
  test("이름 낱말로 찾힌다(국토교통부 공고)", () => {
    const r = searchAdmrul("조정대상지역 지정");
    assert.equal(r.status, "found", r.status === "not_available" ? r.message : "");
    const hit = (r as any).hits.find((h: any) => h.id === "85055");
    assert.ok(hit, "행정규칙ID 85055가 검색 결과에 없다");
  });

  test("2025-12-01 → 2025.10.16. 지정 공고, 조문은 없고 제개정이유에 주택법 제63조의2 · 지정기간이 있다", () => {
    const r = found(getAdmrul("85055", "2025-12-01"));
    assert.equal(r.effective, "20251016");
    assert.equal(r.versions.length, 3);
    assert.deepEqual(r.articles, []);
    assert.match(r.reason, /주택법/);
    assert.match(r.reason, /제63조의2/);
    assert.match(r.reason, /지정기간/);
    assert.ok(r.notes.some((n) => n.includes("제개정이유")), "조문이 없으면 제개정이유를 보라고 알린다");
    assert.ok(r.attachments.length >= 1, "공고 PDF 첨부가 있다");
  });

  test("2024-01-01 → 2023.1.5. 해제 공고(그날부터 2025.10.15.까지 시행 중이던 버전)", () => {
    const r = found(getAdmrul("85055", "2024-01-01"));
    assert.equal(r.effective, "20230105");
    assert.match(r.name, /해제/);
    assert.match(r.reason, /해제/);
    assert.ok(r.notes.some((n) => n.includes("이후 버전이 2개")));
  });

  test("기준일이 없으면 현행본(2026.7.1. 추가 지정)", () => {
    const r = found(getAdmrul("85055"));
    assert.equal(r.effective, "20260701");
    assert.equal(r.current, true);
  });

  test("2023.1.5. 전 기준일은 자료 밖 — 추정 없이 not_in_force로 가장 이른 버전을 알린다", () => {
    const r = getAdmrul("85055", "2022-06-01");
    assert.equal(r.status, "not_available");
    assert.equal((r as any).reason, "not_in_force");
    assert.match((r as any).message, /2023/);
  });
});

describe("투기과열지구 지정 공고(85053)", () => {
  test("2026-01-01 → 2025.10.16. 지정 공고(주택법 제63조)", () => {
    const r = found(getAdmrul("85053", "2026-01-01"));
    assert.equal(r.effective, "20251016");
    assert.match(r.reason, /제63조/);
  });
});

describe("질문 모드 도구 get_admrul이 제개정이유를 싣는다", () => {
  test("이름으로 열면 reason이 오고, 안내문이 그 사실을 말한다", () => {
    const r = admrulArticles("조정대상지역 지정", null, "2025-12-01");
    assert.equal(r.status, "found", r.status === "not_available" ? r.message : "");
    const f = r as Extract<typeof r, { status: "found" }>;
    assert.equal(f.effective, "2025-10-16");
    assert.ok(f.reason && f.reason.includes("주택법"), "reason이 없다");
    assert.ok(f.note.includes("제개정이유"));
  });
});
