// 사건번호 표기 해석(자료 없이). 선례 본문 · 국세법령정보시스템 목록이 쓰는 표기를 그대로 넣어도 번호로 읽혀야 한다
// (2026-10-05: 재결례 이유 · 예규 본문에서 뽑은 인용의 대부분이 법원명 · 선고일 · 쉼표 · 줄표 때문에 키워드로 빠지던 문제).
// 번호 말고 다른 낱말이 남으면 지금처럼 키워드다.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { resolveLaw } from "../src/corpus/corpus.ts";
import { parseQuery } from "../src/search/query.ts";

const parse = (q: string) => parseQuery(q, { today: "2026-10-05", isLaw: (n) => resolveLaw(n).ok });
const court = (key: string) => ({ kind: "case", cases: [{ key, kind: "판례" }] });
const tribunal = (key: string) => ({ kind: "case", cases: [{ key, kind: "재결례" }] });
const dcs = (key: string, date?: string) => ({ kind: "case", cases: [{ key, kind: "심사례", ...(date && { date }) }] });

describe("법원명 · 선고일 · '판결' · 쉼표가 붙은 통상 표기", () => {
  test("판례", () => {
    assert.deepEqual(parse("대법원 2005.9.30. 선고 2004두2356 판결"), court("2004두2356"));
    assert.deepEqual(parse("1993.2.26. 92누8750"), court("92누8750"));
    assert.deepEqual(parse("대법원 97누 20090,1998.3.27."), court("97누20090"));
    assert.deepEqual(parse("대법원 2013두18438 전원합의체 판결"), court("2013두18438"));
    assert.deepEqual(parse("헌법재판소 1989.7.21. 선고 89헌마38 결정"), court("89헌마38"));
  });

  test("법원 이름 전체를 지운다(\"서울행정법원\"에서 \"서울\"이 남지 않게)", () => {
    assert.deepEqual(parse("서울행정법원 2020.9.29. 선고 2019구합80626 판결"), court("2019구합80626"));
    assert.deepEqual(parse("의정부지방법원 2014.3.3. 선고 2013구합1234 판결"), court("2013구합1234"));
    assert.deepEqual(parse("대전고등법원 2023.10.26. 선고 2022누13617 판결"), court("2022누13617"));
    assert.deepEqual(parse("서울고등법원 2024누71161"), court("2024누71161"));
  });

  test("재결례", () => {
    assert.deepEqual(parse("조심 2014지791, 2014.7.18."), tribunal("조심2014지791"));
    assert.deepEqual(parse("국심 2002광0580, 2002.5.22"), tribunal("국심2002광580"));
    assert.deepEqual(parse("조심 2018관86(2018.10.2."), tribunal("조심2018관86"));
  });

  test("심판원 이름: 조세심판원 → 조심, 국세심판원 → 국심", () => {
    assert.deepEqual(parse("조세심판원 2019지3518, 2019.12.18."), tribunal("조심2019지3518"));
    assert.deepEqual(parse("국세심판원 2005서1234"), tribunal("국심2005서1234"));
  });

  test("끝 번호가 한 자리인 사건", () => {
    assert.deepEqual(parse("91헌바1"), court("91헌바1"));
    assert.deepEqual(parse("대법원 73누5"), court("73누5"));
  });

  test("번호 말고 다른 낱말이 남으면 키워드", () => {
    assert.equal(parse("소득세법 89조 2013두18438").kind, "keyword");
    assert.equal(parse("등기 2013두18438").kind, "keyword");
    assert.equal(parse("조심 2024서5563 2025").kind, "keyword");
    assert.equal(parse("대법원 2013두18438 판결 취지").kind, "keyword");
  });
});

describe("국세법령정보시스템식 줄표 사건번호 — 예규 번호로 오인하지 않는다", () => {
  test("재결례", () => {
    assert.deepEqual(parse("조심-2021-중-2852"), tribunal("조심2021중2852"));
    assert.deepEqual(parse("국심-2005-서-1234"), tribunal("국심2005서1234"));
    assert.deepEqual(parse("조심-2025-중-0422"), tribunal("조심2025중422")); // 앞 0을 떼어 목록 열쇠와 같게
    assert.deepEqual(parse("조심-2021-중-2852, 2021.08.23."), tribunal("조심2021중2852"));
    // 지역 부호 "구"(대구)는 판례 사건부호 "구"와 글자가 같다 — 접두가 심판원이면 재결례
    assert.deepEqual(parse("조심-2021-구-6096, 2022.03.25."), tribunal("조심2021구6096"));
  });

  test("판례: 법원 이름 · (창원) · 지원 이름", () => {
    assert.deepEqual(parse("대법원-2022-두-69223"), court("2022두69223"));
    assert.deepEqual(parse("서울고등법원-2019-누-42589"), court("2019누42589"));
    assert.deepEqual(parse("서울중앙지방법원-2024-가단-519822"), court("2024가단519822"));
    assert.deepEqual(parse("부산고등법원(창원)-2024-누-11689"), court("2024누11689"));
    assert.deepEqual(parse("수원지방법원 평택지원-2025-가단-53159"), court("2025가단53159"));
    assert.deepEqual(parse("대법원-2023-두-50387 (2023.11.30.)"), court("2023두50387"));
  });

  test("끝 번호가 일곱 자리인 민사 사건", () => {
    assert.deepEqual(parse("서울중앙지방법원-2023-가단-5314292"), court("2023가단5314292"));
  });

  // 목록 번호 전수 대조(2026-10-05)에서 예규로 오인되거나 키워드로 빠지던 판례 목록 표기
  test("법원 칸이 원외재판부 · 줄임 · 지원만인 줄표 번호, 드문 부호, 한 자리 번호", () => {
    assert.deepEqual(parse("광주고등법원전주부-2010-누-479"), court("2010누479"));
    assert.deepEqual(parse("전주부-2010-누-479"), court("2010누479"));
    assert.deepEqual(parse("서울고등-2023-누-1234"), court("2023누1234"));
    assert.deepEqual(parse("서산지원-2026-가단-17"), court("2026가단17"));
    assert.deepEqual(parse("서울행정법원-2026-아-10013"), court("2026아10013"));
    assert.deepEqual(parse("전주지방법원-2025-구단-2"), court("2025구단2"));
  });

  test("법원 이름에 붙여 쓴 번호 · 헌재 재심(헌아)", () => {
    assert.deepEqual(parse("대법원2026두30931"), court("2026두30931"));
    assert.deepEqual(parse("서울고등법원2026나200524"), court("2026나200524"));
    assert.deepEqual(parse("2026헌아73"), court("2026헌아73"));
  });

  test("예규 새 번호는 그대로 예규", () => {
    assert.deepEqual(parse("사전-2026-법규부가-0965"), { kind: "case", cases: [{ key: "사전-2026-법규부가-0965", kind: "예규" }] });
    assert.deepEqual(parse("서면-2022-부동산-1930[부동산납세과-1912]"), { kind: "case", cases: [{ key: "서면-2022-부동산-1930", kind: "예규" }] });
  });
});

describe("국세청 심사례 번호(심사청구 · 이의신청 · 과세적부)", () => {
  test("표기 여럿: 줄표 · 붙여 쓰기 · 띄어 쓰기 · 기관이 앞", () => {
    assert.deepEqual(parse("심사-소득-2017-0031"), dcs("심사-소득-2017-0031"));
    assert.deepEqual(parse("심사부가2014-0166"), dcs("심사부가2014-0166"));
    assert.deepEqual(parse("심사증여 2007-69"), dcs("심사증여 2007-69"));
    assert.deepEqual(parse("서울청이의2006-0102"), dcs("서울청이의2006-0102"));
    assert.deepEqual(parse("부산청이의2007-0209"), dcs("부산청이의2007-0209"));
    assert.deepEqual(parse("심사-기타  2015-0003"), dcs("심사-기타 2015-0003"));
    assert.deepEqual(parse("이의-서울청-2024-0373"), dcs("이의-서울청-2024-0373"));
    assert.deepEqual(parse("적부-국세청-2021-0117"), dcs("적부-국세청-2021-0117"));
    assert.deepEqual(parse("감사원-2012-감심-147"), dcs("감사원-2012-감심-147"));
  });

  test("뒤에 붙은 날짜는 date로(연도로 떼어 키워드로 만들지 않는다)", () => {
    assert.deepEqual(parse("심사-소득-2017-0031(2017.06.20."), dcs("심사-소득-2017-0031", "20170620"));
    assert.deepEqual(parse("심사양도2011-0131, 2011.07.15."), dcs("심사양도2011-0131", "20110715"));
    assert.deepEqual(parse("심사-부가-2018-0028"), dcs("심사-부가-2018-0028"));
  });

  test("번호가 없으면 키워드(종류 낱말 · 제도 이름)", () => {
    assert.equal(parse("심사청구 기각 사유").kind, "keyword");
    assert.equal(parse("이의신청 기한").kind, "keyword");
    assert.deepEqual(parse("양도 심사례"), { kind: "keyword", terms: "양도", sources: ["ntsDcs"] });
    assert.equal(parse("심사 2024").kind, "keyword");
  });
});
