// 재결례 · 판례 색인 조회 골든 테스트.
// 기대값은 색인 구현과 무관한 방법(원문 관련법령 · 참조조문에 대한 문자열 · 정규식 세기, 2026-09-14)으로 확인한 범위다.
//   소득세법 제97조의2  재결례: 정확 문자열 19 ~ 느슨한 정규식 20
//   소득세법 제45조     재결례: 469 ~ 470 + 정규식이 못 잡는 형태 2건 확인(괄호 안 법률번호, 조문 나열) = 472. 항 표기 없음(전부 조 단위 인용)
//   소득세법 제101조    재결례: 305 ~ 324,  판례: 느슨한 정규식 6
// 실행 전: npm run index:rulings
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { findRulings, type RulingsFound, type RulingsResult } from "../src/corpus/rulings.ts";

const LAW = "소득세법";

function found(r: RulingsResult): RulingsFound {
  assert.equal(r.status, "found", r.status === "not_available" ? r.message : "");
  return r as RulingsFound;
}

const caseNos = (r: RulingsFound) => r.hits.map((h) => h.caseNo);

describe("소득세법 제97조의2 이월과세 (평가 6번)", () => {
  test("재결례 20건, 판례 0건 — 최신순", async () => {
    const r = found(await findRulings(LAW, "제97조의2", { limit: 30 }));
    assert.equal(r.total, 20);
    assert.ok(r.hits.every((h) => h.src === "ttSpecialDecc"));
    assert.ok(caseNos(r).includes("조심 2024부3391"));
    assert.ok(caseNos(r).includes("조심 2023부9703"));
    const dates = r.hits.map((h) => h.date);
    assert.deepEqual(dates, [...dates].sort().reverse());
  });

  test("until로 기준일 당시 알려진 결정만: 2020-12-31까지 14건", async () => {
    const r = found(await findRulings(LAW, "제97조의2", { until: "2020-12-31", limit: 30 }));
    assert.equal(r.total, 14);
    assert.ok(r.hits.every((h) => h.date <= "20201231"));
  });

  test("약칭(소법)으로도 같은 결과", async () => {
    const a = found(await findRulings("소법", "제97조의2"));
    const b = found(await findRulings(LAW, "97의2"));
    assert.equal(a.total, b.total);
    assert.equal(a.law, "소득세법");
  });

  test("limit을 넘으면 실은 건수와 전체 건수를 함께 밝힌다", async () => {
    const r = found(await findRulings(LAW, "제97조의2", { limit: 5 }));
    assert.equal(r.hits.length, 5);
    assert.equal(r.total, 20);
    assert.ok(r.notes.some((n) => n.includes("20건 중 최신 5건")));
  });
});

describe("소득세법 제101조 부당행위계산 (평가 6번)", () => {
  test("판례만: 6건, 대법원 2013두18438 포함, 구법 표기가 붙는다", async () => {
    const r = found(await findRulings(LAW, "제101조제2항", { sources: ["prec"], limit: 20 }));
    assert.equal(r.total, 6);
    const hit = r.hits.find((h) => h.caseNo === "2013두18438");
    assert.ok(hit);
    assert.equal(hit.date, "20140116");
    assert.equal(hit.tag, "대법원");
    assert.ok(hit.oldVersionNote?.startsWith("2008. 12. 26."));
    assert.ok(hit.cited.includes("제101조"));
  });

  test("재결례: 독립 세기 범위(305~324) 안", async () => {
    const r = found(await findRulings(LAW, "제101조", { sources: ["ttSpecialDecc"], limit: 1 }));
    assert.ok(r.total >= 305 && r.total <= 324, `실제 ${r.total}`);
  });
});

describe("소득세법 제45조 이월결손금 (평가 9번)", () => {
  test("재결례 472건 (독립 세기 470 + 정규식 밖 형태 2건, 건별 확인)", async () => {
    const r = found(await findRulings(LAW, "제45조", { sources: ["ttSpecialDecc"], limit: 1 }));
    assert.equal(r.total, 472);
  });

  test("항을 지정하면 건수가 줄거나 같다 (다른 항만 가리키는 건 제외)", async () => {
    const all = found(await findRulings(LAW, "제45조", { limit: 1 }));
    const p3 = found(await findRulings(LAW, "제45조제3항", { limit: 1 }));
    assert.ok(p3.total <= all.total);
  });
});

describe("결과 형태", () => {
  test("hit마다 신원(출처 · 번호 · 날짜)과 요지가 있어 링크 · 인용에 쓸 수 있다", async () => {
    const r = found(await findRulings(LAW, "제45조", { limit: 10 }));
    for (const h of r.hits) {
      assert.ok(h.id && h.src && h.srcLabel);
      assert.match(h.date, /^\d{8}$/);
      assert.ok(h.summary.length > 0);
      assert.ok(h.cited.includes("제45조"));
    }
    assert.ok(r.indexedAt);
  });

  test("0건이면 0건이라고 말한다 (확인 불가가 아니다)", async () => {
    const r = found(await findRulings("행정심판법", "제999조"));
    assert.equal(r.total, 0);
    assert.ok(r.notes.some((n) => n.includes("없습니다")));
  });
});

// 2026-10-05: 최신순 상위 10건만 실으면 재결례가 판례 · 헌재를 전부 밀어낸다(상증법 제45조의2: 1,218건 = 재결례 1,156 · 판례 49 · 헌재 13, 첫 판례 101위).
// 건수는 색인(2026-09-30)에서 센 것이고 매일 갱신으로 늘 수 있어 "이상"으로 본다.
describe("상증법 제45조의2 명의신탁 증여의제 — 종류 섞기(mix: bySource)", () => {
  const LAW2 = "상증법";
  const ART2 = "제45조의2";

  test("종류마다 최신 몇 건씩 싣고, 종류별 전체 건수를 준다", async () => {
    const r = found(await findRulings(LAW2, ART2, { mix: "bySource" }));
    assert.ok(r.total >= 1218, String(r.total));
    assert.ok((r.bySource.ttSpecialDecc ?? 0) >= 1156 && (r.bySource.prec ?? 0) >= 49 && (r.bySource.detc ?? 0) >= 13, JSON.stringify(r.bySource));
    assert.equal(r.hits.length, 10);
    assert.ok(caseNos(r).includes("2020두53378"), JSON.stringify(caseNos(r)));
    assert.ok(caseNos(r).includes("2021헌바360"), JSON.stringify(caseNos(r)));
    assert.ok(r.hits.some((h) => h.src === "ttSpecialDecc"));
    for (const src of new Set(r.hits.map((h) => h.src))) {
      const dates = r.hits.filter((h) => h.src === src).map((h) => h.date);
      assert.deepEqual(dates, [...dates].sort().reverse(), src);
    }
    assert.ok(r.notes.some((n) => n.includes("판례") && n.includes("헌재")), JSON.stringify(r.notes));
  });

  test("한 종류만 고르면 지금처럼 그 종류 전체의 최신순", async () => {
    const r = found(await findRulings(LAW2, ART2, { sources: ["prec"], mix: "bySource" }));
    assert.ok(r.total >= 49);
    assert.ok(r.hits.every((h) => h.src === "prec"));
    const dates = r.hits.map((h) => h.date);
    assert.deepEqual(dates, [...dates].sort().reverse());
  });

  test("회귀 방어: 한 종류뿐인 조문은 섞기를 해도 최신순 결과와 같다", async () => {
    const a = found(await findRulings(LAW, "제97조의2", { mix: "bySource" }));
    const b = found(await findRulings(LAW, "제97조의2"));
    assert.deepEqual(caseNos(a), caseNos(b));
  });

  test("섞기를 안 해도 종류별 건수는 준다", async () => {
    const r = found(await findRulings("부가가치세법", "제39조"));
    assert.ok((r.bySource.prec ?? 0) >= 32, JSON.stringify(r.bySource));
  });
});

// 2026-10-05: 예규도 조문으로 찾는다(sources에 ntsCgmExpc를 고를 때만 — 기본 호출의 건수는 위 골든 그대로).
// 평가 15번 비교: search_rulings(조특법, 제97조의3, 사업자등록)가 재결례 · 판례만 돌려줘 2026.6.18. 사전답변을 놓쳤다.
// 기대값은 색인과 무관한 정규식 세기(예규 목록 제목 · 국세법령정보시스템 목록 요지 · 받아 둔 본문 관련법령, 2026-09-30 자료):
//   '조특법|조세특례제한법' 바로 뒤 '§97의3 · 제97조의3' — 법제처 예규 목록 99 + 국세법령정보시스템에만 있는 해석 7 = 106 (하한)
//   '97조의3'이 있고 '조특 · 조세특례'가 어딘가 든 것 — 102 + 8 = 110 (상한, 개정 전 표기 괄호가 끼어든 것 포함)
//   그중 '사업자등록'이 든 것 7건(사전-2026-법규재산-0107 · 0216 · 0563, 사전-2025-법규재산-0538, 서면-2022-부동산-1930 …)
describe("조특법 제97조의3 — 예규도 조문 색인으로(sources: ntsCgmExpc)", () => {
  test("예규만: 독립 세기 범위(106~110) 안, 최신순", async () => {
    const r = found(await findRulings("조특법", "제97조의3", { sources: ["ntsCgmExpc"], limit: 200 }));
    assert.ok(r.total >= 106 && r.total <= 110, `실제 ${r.total}`);
    assert.ok(r.hits.every((h) => h.src === "ntsCgmExpc"));
    const dates = r.hits.map((h) => h.date);
    assert.deepEqual(dates, [...dates].sort().reverse());
  });

  test("keywords '사업자등록': 2026.6.18. 사전답변(과 · 면세 겸영사업자의 등록 정정 누락)이 들고, get_document로 열 ref가 붙는다", async () => {
    const r = found(await findRulings("조특법", "제97조의3", { sources: ["ntsCgmExpc"], keywords: "사업자등록", limit: 30 }));
    assert.ok(r.total >= 7, `실제 ${r.total}`);
    const hit = r.hits.find((h) => h.caseNo.startsWith("사전-2026-법규재산-0107"));
    assert.ok(hit, JSON.stringify(caseNos(r)));
    assert.equal(hit.date, "20260618");
    assert.equal(hit.srcLabel, "국세청 예규");
    assert.ok(hit.summary.includes("사업자등록"), hit.summary);
    assert.equal(hit.ref, "ntsCgmExpc:2807583");
    assert.ok(hit.cited.includes("제97조의3"), hit.cited);
  });

  test("다른 종류와 섞으면(질문 모드 기본) 예규 · 재결례가 함께 실리고 종류별 건수가 온다", async () => {
    const r = found(await findRulings("조특법", "제97조의3", { sources: ["prec", "detc", "expc", "ttSpecialDecc", "ntsCgmExpc"], mix: "bySource", limit: 12 }));
    assert.ok((r.bySource.ntsCgmExpc ?? 0) >= 106, JSON.stringify(r.bySource));
    assert.ok(r.hits.some((h) => h.src === "ntsCgmExpc") && r.hits.some((h) => h.src === "ttSpecialDecc"), JSON.stringify(r.hits.map((h) => h.src)));
    assert.ok(r.notes.some((n) => n.includes("예규")), JSON.stringify(r.notes));
  });

  test("회귀 방어: sources를 주지 않으면 예규는 섞이지 않는다(검색 화면 · 위 골든 건수 그대로)", async () => {
    const r = found(await findRulings("조특법", "제97조의3", { limit: 1 }));
    assert.equal(r.bySource.ntsCgmExpc, undefined);
  });
});

describe("확인할 수 없는 경우", () => {
  test("수집 대상이 아닌 법령", async () => {
    const r = await findRulings("도로교통법", "제1조");
    assert.equal(r.status, "not_available");
    assert.equal((r as any).reason, "unknown_law");
  });

  test("해석할 수 없는 조문 · 빈 입력 · 잘못된 날짜 — 예외 없이", async () => {
    assert.equal((await findRulings(LAW, "제조의")).status, "not_available");
    assert.equal((await findRulings("", "")).status, "not_available");
    const r = found(await findRulings(LAW, "제45조", { until: "어제", limit: 1 }));
    assert.ok(r.notes.some((n) => n.includes("어제")));
  });
});
