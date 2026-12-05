import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { checkCaseNumbers, extractCaseNumbers, normalizeCourtNo, normalizeDcsNo, normalizeTribunalNo, tribunalKeys } from "../src/eval/caseNumbers.ts";

describe("사건번호 추출", () => {
  test("재결례 · 판례 표기를 잡고, 재결례 안의 숫자를 판례로 다시 잡지 않는다", () => {
    const got = extractCaseNumbers("조심 2024서5563(2026.3.31.), 조심2015서1932 및 대법원 2014. 1. 16. 선고 2013두18438 판결, 88누1234").map((c) => `${c.kind}|${c.key}`);
    assert.deepEqual(got, ["재결례|조심2024서5563", "재결례|조심2015서1932", "판례|2013두18438", "판례|88누1234"]);
  });

  test("앞에서 조심 번호로 적은 것을 뒤에서 번호만 다시 적으면 같은 재결례로 본다", () => {
    const got = extractCaseNumbers("조심 2025구2083(2025.9.11.) … 위 2025구2083 결정은").map((c) => c.key);
    assert.deepEqual(got, ["조심2025구2083"]);
  });

  test("조문 · 날짜 · 금액은 사건번호가 아니다", () => {
    assert.deepEqual(extractCaseNumbers("제97조의2 제1항, 2026. 3. 31., 1억 2,000만원, 2027년 1월 1일"), []);
  });

  test("판례 목록 형식 '대법원-2025-두-34754'를 같은 번호로 맞춘다", () => {
    assert.equal(normalizeCourtNo("대법원-2025-두-34754"), "2025두34754");
    assert.equal(normalizeCourtNo("2013두18438"), "2013두18438");
  });

  // 2026-10-05: 목록 번호가 열쇠에 못 들어가 번호로 찾을 수 없던 판례(법제처 · 국세법령정보시스템 목록 약 2천 건)
  test("목록 번호의 변형: 끝 번호 한 자리 · 일곱 자리, 뒤에 붙은 (선고일)", () => {
    assert.equal(normalizeCourtNo("73누5"), "73누5");
    assert.equal(normalizeCourtNo("2026헌가1"), "2026헌가1");
    assert.equal(normalizeCourtNo("서울중앙지방법원-2023-가단-5314292"), "2023가단5314292");
    assert.equal(normalizeCourtNo("서울고등법원-2024-나-2032370(2025.5.16.)"), "2024나2032370");
    assert.equal(normalizeCourtNo("대전지방법원-2022-구합-100492(2023.11.30.)"), "2022구합100492");
    assert.equal(normalizeCourtNo("서울서부지방법원2024가단302524 (2025. 5. 20)"), "2024가단302524");
    assert.equal(normalizeCourtNo("부산고등법원(창원)-2024-누-11689"), "2024누11689");
  });

  test("줄표 사건번호(국세법령정보시스템 표기)도 잡는다", () => {
    const got = extractCaseNumbers("조심-2021-중-2852 및 대법원-2022-두-69223 판결").map((c) => `${c.kind}|${c.key}`);
    assert.deepEqual(got, ["재결례|조심2021중2852", "판례|2022두69223"]);
  });

  test("심판원 이름으로 쓴 청구번호: 조세심판원 → 조심, 국세심판원 · 국세심판소 → 국심", () => {
    assert.deepEqual(extractCaseNumbers("조세심판원 2019지3518"), [{ cited: "조세심판원 2019지3518", key: "조심2019지3518", kind: "재결례" }]);
    assert.equal(normalizeTribunalNo("국세심판원 2007서3533"), "국심2007서3533");
    assert.equal(normalizeTribunalNo("국세심판소 1998서1234"), "국심1998서1234");
  });

  test("끝 번호가 한 자리인 사건(붙여 쓴 것만 — 띄어 쓴 '도 1'은 사건번호가 아니다)", () => {
    assert.deepEqual(extractCaseNumbers("91헌바1, 대법원 73누5").map((c) => c.key), ["91헌바1", "73누5"]);
    assert.deepEqual(extractCaseNumbers("2020년 귀속 12월, 1억 2,000만원, 3개 도 1, 제97조의2, 2024 두 1"), []);
  });

  test("심판원 개편기(2006~2008)의 청구번호는 국심 · 조심 두 표기로 찾는다 — 그 밖의 해는 바꾸지 않는다", () => {
    assert.deepEqual(tribunalKeys("국심2007서3533"), ["국심2007서3533", "조심2007서3533"]);
    assert.deepEqual(tribunalKeys("조심2008서100"), ["조심2008서100", "국심2008서100"]);
    assert.deepEqual(tribunalKeys("국심2010서465"), ["국심2010서465"]);
  });
});

describe("국세청 심사례 번호 열쇠", () => {
  test("줄표 · 띄어쓰기 · 순서가 달라도 같은 열쇠", () => {
    const k = "심사|양도|2014|164";
    for (const s of ["심사-양도-2014-0164", "심사양도2014-0164", "심사 양도 2014-0164", "심사-양도  2014-164", "심사양도-2014-0164"]) assert.equal(normalizeDcsNo(s), k, s);
    assert.equal(normalizeDcsNo("부산청이의2007-0209"), "이의|부산청|2007|209");
    assert.equal(normalizeDcsNo("이의-부산청-2007-0209"), "이의|부산청|2007|209");
    assert.equal(normalizeDcsNo("이의-2024-부산청-0020"), "이의|부산청|2024|20");
    assert.equal(normalizeDcsNo("적부-국세청-2021-0117"), "적부|국세청|2021|117");
    assert.equal(normalizeDcsNo("감사원-2012-감심-147"), "감심|감사원|2012|147");
    assert.equal(normalizeDcsNo("국세청 심사부가2010-0219"), "심사|부가|2010|219");
    assert.equal(normalizeDcsNo("심사증여99-0539-1"), "심사|증여|1999|539-1");
  });

  test("심사례 번호가 아닌 것", () => {
    for (const s of ["서면-2022-부동산-1930", "심사청구 기각", "심사 2024", "조심 2024서5563", "2024두1234", "법규부가2014-527", "심사1담당관-90"]) assert.equal(normalizeDcsNo(s), undefined, s);
  });
});

describe("사건번호 대조", () => {
  test("실재하는 재결례 · 판례는 found, 지어낸 재결례 번호는 not_found", () => {
    const r = checkCaseNumbers("조심 2024서5563, 조심 2025구2083, 대법원 2013두18438, 조심 2099서99999");
    const by = Object.fromEntries(r.map((c) => [c.key, c.status]));
    assert.equal(by["조심2024서5563"], "found");
    assert.equal(by["조심2025구2083"], "found");
    assert.equal(by["2013두18438"], "found");
    assert.equal(by["조심2099서99999"], "not_found");
  });

  test("판례 목록에 없는 번호는 단정하지 않는다(not_listed)", () => {
    const [c] = checkCaseNumbers("대법원 2099다12345");
    assert.equal(c.status, "not_listed");
  });

  // 기대값은 받아 둔 목록에서 확인(2026-10-05)
  test("줄표 표기 · 국심으로 적은 개편기 사건 · 헌재 결정 · 국세법령정보시스템에만 있는 판례도 found", () => {
    const by = Object.fromEntries(checkCaseNumbers("조심-2021-중-2852, 국심 2007서3533, 91헌바1, 대법원 2019두56333").map((c) => [c.key, c]));
    assert.equal(by["조심2021중2852"].status, "found");
    assert.equal(by["국심2007서3533"].status, "found");
    assert.equal(by["국심2007서3533"].date, "2008.07.25"); // 목록에는 조심 2007서3533
    assert.equal(by["91헌바1"].status, "found");
    assert.equal(by["91헌바1"].date, "1995.11.30");
    assert.equal(by["2019두56333"].status, "found"); // 법제처 판례 목록에는 없고 국세법령정보시스템 판례 목록에만
    assert.equal(by["2019두56333"].date, "2020.07.29");
  });

  test("개편기가 아닌 해의 국심 번호는 조심 번호로 바꿔 찾지 않는다", () => {
    const [c] = checkCaseNumbers("국심 2019지3518");
    assert.equal(c.status, "not_found");
  });
});
