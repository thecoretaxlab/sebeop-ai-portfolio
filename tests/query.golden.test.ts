// 검색 모드 검색어 해석 골든 테스트.
// 직원이 검색창 하나에 친 말을 "조문 조회 / 법령 목차 / 사건번호 / 키워드 검색"으로 나누고, 기준일을 정한다.
// 기준일 규칙(CLAUDE.md 2): 날짜가 없으면 오늘로 보되 asOfFrom="today"로 표시해 화면이 밝히게 한다.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { resolveLaw } from "../src/corpus/corpus.ts";
import { parseQuery, stripKindWords, type ParsedQuery } from "../src/search/query.ts";

const TODAY = "2026-09-29";
const parse = (q: string): ParsedQuery => parseQuery(q, { today: TODAY, isLaw: (name) => resolveLaw(name).ok });

describe("조문 조회", () => {
  test("법령명 + 조문, 날짜 없음 → 오늘 기준(가정 표시)", () => {
    assert.deepEqual(parse("소득세법 45조"), {
      kind: "article",
      law: "소득세법",
      article: "제45조",
      asOf: TODAY,
      asOfFrom: "today",
      focus: "text",
    });
  });

  test("약칭 + 가지조문 + 연도 → 그해 12월 31일 시행본", () => {
    assert.deepEqual(parse("소법 97의2 2022년"), {
      kind: "article",
      law: "소법",
      article: "제97조의2",
      asOf: "2022-12-31",
      asOfFrom: "year",
      focus: "text",
    });
  });

  test("'2022년 귀속'도 연도로 본다", () => {
    const q = parse("소법 89조 2022년 귀속");
    assert.equal(q.kind, "article");
    assert.equal(q.kind === "article" && q.asOf, "2022-12-31");
  });

  test("띄어 쓴 법령명 + 항 + 날짜", () => {
    assert.deepEqual(parse("소득세법 시행령 제154조제1항 2021.6.1"), {
      kind: "article",
      law: "소득세법 시행령",
      article: "제154조제1항",
      asOf: "2021-06-01",
      asOfFrom: "input",
      focus: "text",
    });
  });

  test("붙여 쓴 약칭 + 동그라미 항", () => {
    const q = parse("소령154①");
    assert.equal(q.kind, "article");
    assert.equal(q.kind === "article" && q.law, "소령");
    assert.equal(q.kind === "article" && q.article, "제154조제1항");
  });

  test("호까지", () => {
    const q = parse("소득세법 제89조제1항제3호");
    assert.equal(q.kind === "article" && q.article, "제89조제1항제3호");
  });

  test("'조' 없이 번호만 써도 앞이 법령명이면 조문", () => {
    const q = parse("소득세법 45");
    assert.equal(q.kind === "article" && q.article, "제45조");
  });

  test("날짜 표기: 끝의 점, 한글 연월일, 8자리", () => {
    const at = (s: string) => {
      const q = parse(s);
      return q.kind === "article" ? q.asOf : q.kind;
    };
    assert.equal(at("국기법 45조의2 2019.12.31."), "2019-12-31");
    assert.equal(at("부가세법 시행령 제61조 2024년 1월 1일"), "2024-01-01");
    assert.equal(at("법법 55조 20230101"), "2023-01-01");
  });

  test("'현행'은 오늘 기준", () => {
    const q = parse("종부세법 8조 현행");
    assert.equal(q.kind === "article" && q.asOf, TODAY);
    assert.equal(q.kind === "article" && q.asOfFrom, "today");
  });

  test("'부칙'을 붙이면 부칙을 앞에", () => {
    const q = parse("상증법 45조의2 부칙");
    assert.equal(q.kind === "article" && q.focus, "addenda");
    assert.equal(q.kind === "article" && q.article, "제45조의2");
  });

  test("'재결례' · '판례'를 붙이면 그 조문을 다룬 사건을 앞에", () => {
    const a = parse("소득세법 89조 재결례");
    assert.equal(a.kind === "article" && a.focus, "rulings");
    assert.deepEqual(a.kind === "article" && a.sources, ["ttSpecialDecc"]);
    const b = parse("소득세법 89조 판례");
    assert.deepEqual(b.kind === "article" && b.sources, ["prec"]);
  });

  test("법령명이 아니어도 '조'를 분명히 쓰면 조문 조회로 보낸다(조회 단계가 '확인할 수 없음'을 돌려준다)", () => {
    const q = parse("지방소득세법 10조");
    assert.equal(q.kind, "article");
    assert.equal(q.kind === "article" && q.law, "지방소득세법");
  });
});

describe("법령 목차", () => {
  test("법령명만 → 목차", () => {
    assert.deepEqual(parse("소득세법"), { kind: "law", law: "소득세법", asOf: TODAY, asOfFrom: "today" });
  });

  test("약칭 + 연도", () => {
    assert.deepEqual(parse("조특법 2020년"), { kind: "law", law: "조특법", asOf: "2020-12-31", asOfFrom: "year" });
  });
});

describe("사건번호", () => {
  test("심판 청구번호", () => {
    assert.deepEqual(parse("조심 2026서0879"), { kind: "case", cases: [{ key: "조심2026서879", kind: "재결례" }] });
  });

  test("판례 사건번호", () => {
    assert.deepEqual(parse("2020두12345"), { kind: "case", cases: [{ key: "2020두12345", kind: "판례" }] });
    assert.deepEqual(parse("대법원 2020두12345"), { kind: "case", cases: [{ key: "2020두12345", kind: "판례" }] });
  });

  test("예규 안건번호", () => {
    assert.deepEqual(parse("사전-2026-법규부가-0965"), {
      kind: "case",
      cases: [{ key: "사전-2026-법규부가-0965", kind: "예규" }],
    });
  });
});

describe("키워드 검색", () => {
  test("키워드 + 재결례", () => {
    assert.deepEqual(parse("이월결손금 재결례"), { kind: "keyword", terms: "이월결손금", sources: ["ttSpecialDecc"] });
  });

  test("'심판례'도 재결례", () => {
    assert.deepEqual(parse("이월결손금 심판례"), { kind: "keyword", terms: "이월결손금", sources: ["ttSpecialDecc"] });
  });

  test("여러 낱말 + 판례", () => {
    assert.deepEqual(parse("가산세 정당한 사유 판례"), { kind: "keyword", terms: "가산세 정당한 사유", sources: ["prec"] });
  });

  test("예규", () => {
    assert.deepEqual(parse("골프공 교환권 예규"), { kind: "keyword", terms: "골프공 교환권", sources: ["ntsCgmExpc"] });
  });

  test("기본통칙", () => {
    assert.deepEqual(parse("비거주자 외교관 통칙"), { kind: "keyword", terms: "비거주자 외교관", sources: ["bsc"] });
    assert.deepEqual(parse("보유기간 기본통칙"), { kind: "keyword", terms: "보유기간", sources: ["bsc"] });
  });

  test("조문 + 통칙 → 그 조문의 통칙을 앞에", () => {
    const q = parse("소득세법 89조 통칙");
    assert.equal(q.kind === "article" && q.focus, "bsc");
  });

  test("행정규칙 · 고시 · 훈령", () => {
    assert.deepEqual(parse("경비율 고시"), { kind: "keyword", terms: "경비율", sources: ["admrul"] });
    assert.deepEqual(parse("사무처리규정 훈령"), { kind: "keyword", terms: "사무처리규정", sources: ["admrul"] });
    assert.deepEqual(parse("기준시가 행정규칙"), { kind: "keyword", terms: "기준시가", sources: ["admrul"] });
  });

  test("세법집행기준", () => {
    assert.deepEqual(parse("1세대 1주택 집행기준"), { kind: "keyword", terms: "1세대 1주택", sources: ["exe"] });
    assert.deepEqual(parse("가산세 세법집행기준"), { kind: "keyword", terms: "가산세", sources: ["exe"] });
  });

  test("조문 + 집행기준 → 통칙 · 집행기준 칸을 앞에", () => {
    const q = parse("소득세법 89조 집행기준");
    assert.equal(q.kind === "article" && q.focus, "bsc");
  });

  test("국세청 심사례", () => {
    assert.deepEqual(parse("부당행위계산 심사례"), { kind: "keyword", terms: "부당행위계산", sources: ["ntsDcs"] });
    assert.deepEqual(parse("이월결손금 심사결정례"), { kind: "keyword", terms: "이월결손금", sources: ["ntsDcs"] });
  });

  test("\"이의신청\" · \"심사청구\"는 종류 낱말이 아니다(제도 자체를 찾는 검색이 많다)", () => {
    assert.deepEqual(parse("이의신청 기한"), { kind: "keyword", terms: "이의신청 기한" });
    assert.deepEqual(parse("심사청구 기간"), { kind: "keyword", terms: "심사청구 기간" });
  });

  test("해석례 · 헌재", () => {
    assert.deepEqual(parse("취득세 과세대상 해석례"), { kind: "keyword", terms: "취득세 과세대상", sources: ["expc"] });
    assert.deepEqual(parse("종합부동산세 헌재"), { kind: "keyword", terms: "종합부동산세", sources: ["detc"] });
  });

  test("\"별표\"는 종류 낱말이 아니다(법령명 뒤 별표 번호를 조문으로 오인하지 않게)", () => {
    assert.deepEqual(parse("법인세법 시행규칙 별표 5"), { kind: "keyword", terms: "법인세법 시행규칙 별표 5" });
  });

  test("종류를 안 쓰면 전부", () => {
    assert.deepEqual(parse("1세대 1주택 비과세"), { kind: "keyword", terms: "1세대 1주택 비과세" });
  });

  test("숫자가 붙은 낱말을 조문으로 오인하지 않는다", () => {
    assert.deepEqual(parse("이월결손금 10년"), { kind: "keyword", terms: "이월결손금 10년" });
  });

  test("키워드 검색의 연도는 결정일 범위", () => {
    assert.deepEqual(parse("양도소득세 2023년 재결례"), {
      kind: "keyword",
      terms: "양도소득세",
      sources: ["ttSpecialDecc"],
      since: "2023-01-01",
      until: "2023-12-31",
    });
  });
});

// 2026-10-05: 질문 모드 자료 검색이 같은 규칙으로 종류 낱말을 떼도록 2단계를 따로 꺼냈다(parseQuery 동작은 위 골든이 지킨다)
describe("종류 낱말 · '부칙' · '현행' 떼기(stripKindWords)", () => {
  test("종류 낱말은 떼고 어떤 종류였는지 · 무슨 낱말이었는지 돌려준다", () => {
    assert.deepEqual(stripKindWords("명의신탁 증여의제 판례"), { rest: "명의신탁 증여의제", sources: ["prec"], kindWords: ["판례"], addenda: false, current: false });
    assert.deepEqual(stripKindWords("부당행위계산 시가 해석 재결례"), {
      rest: "부당행위계산 시가",
      sources: ["ntsCgmExpc", "ttSpecialDecc"],
      kindWords: ["해석", "재결례"],
      addenda: false,
      current: false,
    });
  });

  test("날짜는 남긴다(키워드 검색이 범위로 다시 읽는다) · '부칙'은 표시만", () => {
    assert.deepEqual(stripKindWords("상증법 45조의2 부칙 2022년"), { rest: "상증법 45조의2 2022년", sources: [], kindWords: [], addenda: true, current: false });
  });

  test("'이의신청' · '심사청구'는 종류 낱말이 아니다", () => {
    assert.equal(stripKindWords("이의신청 기한 현행").rest, "이의신청 기한");
    assert.equal(stripKindWords("이의신청 기한 현행").current, true);
  });
});

describe("빈 입력", () => {
  test("공백 · 종류 낱말만", () => {
    assert.deepEqual(parse("   "), { kind: "empty" });
    assert.deepEqual(parse("재결례"), { kind: "empty" });
  });
});
