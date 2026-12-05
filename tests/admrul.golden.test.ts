// 행정규칙 버전 선택 · 검색 골든 테스트.
// 기대값은 수집 원문 목록(DATA_DIR/admrul/index.jsonl, 2026-09-29 수집)에서 규칙별 버전을 직접 세어 확인했다.
//   세무대리업무에 관한 사무처리규정(행정규칙ID 21023): 9개 버전
//     1056 발령 2000.11.21 시행 2001.1.1(일부개정) · 2000000009961 2009.8.24 · 2000000021379 2012.11.1 · 2000000026362 2013.12.9
//     · 2100000035121 2015.12.15 · 2100000180056 2019.7.1 · 2100000189584 2020.5.25 · 2100000207096 2021.12.17 · 2100000251062 2024.12.13(현행)
//   경비율 고시(ID 37081): 해마다 이름이 바뀐다 — 2000000016035 "2010년 귀속 경비율 고시"(2011.3.30) … 2100000276582 "2025년 귀속 경비율 고시"(2026.3.30, 현행)
//   담보가등기세율(대법원 등기예규, ID 2114523): 2200000092753 제정 발령 1984.2.8 시행일자 99991231(미상) → 2200000097391 폐지 시행 2011.10.13
// 실행 전: npm run fetch:rulings -- admrul
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getAdmrul, searchAdmrul, type AdmrulFound, type AdmrulResult, type AdmrulSearchFound, type AdmrulSearchResult } from "../src/corpus/admrul.ts";

function found(r: AdmrulResult): AdmrulFound {
  assert.equal(r.status, "found", r.status === "not_available" ? r.message : "");
  return r as AdmrulFound;
}
function searched(r: AdmrulSearchResult): AdmrulSearchFound {
  assert.equal(r.status, "found", r.status === "not_available" ? r.message : "");
  return r as AdmrulSearchFound;
}

describe("기준일 시행본 선택 — 세무대리업무에 관한 사무처리규정(21023)", () => {
  test("2020-01-01 → 2019.7.1 시행본, 이후 버전 3개가 더 있다고 알린다", () => {
    const r = found(getAdmrul("21023", "2020-01-01"));
    assert.equal(r.serial, "2100000180056");
    assert.equal(r.effective, "20190701");
    assert.equal(r.versions.length, 9);
    assert.ok(r.notes.some((n) => n.includes("3개")));
    assert.equal(r.link, "https://www.law.go.kr/LSW/admRulInfoP.do?admRulSeq=2100000180056");
    assert.ok(r.articles.length > 0);
  });

  test("시행일 당일은 새 버전, 전날은 옛 버전", () => {
    assert.equal(found(getAdmrul("21023", "2020-05-25")).serial, "2100000189584");
    assert.equal(found(getAdmrul("21023", "2020-05-24")).serial, "2100000180056");
  });

  test("발령일(2000.11.21)이 아니라 시행일(2001.1.1)로 판정한다", () => {
    assert.equal(found(getAdmrul("21023", "2001-01-01")).serial, "1056");
    const before = getAdmrul("21023", "2000-12-31");
    assert.equal(before.status, "not_available");
    assert.equal(before.status === "not_available" && before.reason, "not_in_force");
  });

  test("기준일이 없으면 현행본을 주고 그렇다고 밝힌다", () => {
    const r = found(getAdmrul("21023"));
    assert.equal(r.serial, "2100000251062");
    assert.equal(r.current, true);
    assert.equal(r.asOf, undefined);
    assert.ok(r.notes.some((n) => n.includes("현행본")));
  });

  test("일련번호로 불러도 같은 규칙으로 찾는다", () => {
    assert.equal(found(getAdmrul("2100000035121", "2016-01-01")).id, "21023");
  });
});

describe("시행일자 미상(99991231) · 폐지 — 담보가등기세율(2114523)", () => {
  test("시행일자 미상이면 발령일자로 대신하고 밝힌다", () => {
    const r = found(getAdmrul("2114523", "2000-01-01"));
    assert.equal(r.serial, "2200000092753");
    assert.equal(r.effective, "19840208");
    assert.equal(r.effectiveFromIssued, true);
    assert.equal(r.abolished, "20111013");
    assert.ok(r.notes.some((n) => n.includes("99991231")));
  });

  test("폐지 시행일 전날까지는 시행본, 당일부터는 시행 중이 아님", () => {
    assert.equal(found(getAdmrul("2114523", "2011-10-12")).serial, "2200000092753");
    const after = getAdmrul("2114523", "2011-10-13");
    assert.equal(after.status === "not_available" && after.reason, "not_in_force");
  });
});

describe("조회 실패는 예외 없이 이유와 함께", () => {
  test("모르는 ID · 잘못된 날짜 · 빈 입력", () => {
    assert.equal(getAdmrul("999999999").status, "not_available");
    const bad = getAdmrul("21023", "2020-13-45");
    assert.equal(bad.status === "not_available" && bad.reason, "invalid_input");
    assert.equal(getAdmrul("").status, "not_available");
    assert.equal(searchAdmrul("  ").status, "not_available");
  });
});

describe("행정규칙 검색", () => {
  test("경비율 → 현행 '2025년 귀속 경비율 고시'(국세청 고시)가 맨 위", () => {
    const r = searched(searchAdmrul("경비율"));
    const top = r.hits[0];
    assert.equal(top.id, "37081");
    assert.equal(top.name, "2025년 귀속 경비율 고시");
    assert.equal(top.org, "국세청");
    assert.equal(top.kind, "고시");
    assert.equal(top.current, true);
  });

  test("기준일을 주면 그날 시행본의 이름으로 — 2011-06-01 → 2010년 귀속 경비율 고시", () => {
    const hit = searched(searchAdmrul("경비율", { asOf: "2011-06-01" })).hits.find((h) => h.id === "37081");
    assert.equal(hit?.serial, "2000000016035");
    assert.equal(hit?.name, "2010년 귀속 경비율 고시");
  });

  test("띄어쓰기 무시 · AND — '간이 과세 배제기준'", () => {
    const r = searched(searchAdmrul("간이 과세 배제기준"));
    assert.ok(r.hits.some((h) => h.id === "21174" && h.name === "간이과세 배제기준"));
  });

  test("조문 본문에서도 찾고 그 자리를 보여 준다", () => {
    const r = searched(searchAdmrul("오피스텔 영업권"));
    const hit = r.hits.find((h) => h.name === "국세청 건물 기준시가 계산방법 고시");
    assert.ok(hit, JSON.stringify(r.hits.map((h) => h.name)));
    assert.ok(hit.matched.some((m) => m.in === "text"));
  });

  test("폐지된 규칙은 기본 검색에서 빠지고, currentOnly:false면 폐지일과 함께 나온다", () => {
    assert.ok(!searched(searchAdmrul("담보가등기세율")).hits.some((h) => h.id === "2114523"));
    const hit = searched(searchAdmrul("담보가등기세율", { currentOnly: false })).hits.find((h) => h.id === "2114523");
    assert.equal(hit?.abolished, "20111013");
    assert.equal(hit?.current, false);
  });
});
