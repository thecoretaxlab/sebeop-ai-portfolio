// 예규 번호 검색어 해석(자료 없이 — 목록에 있는 번호인지는 가짜 목록으로 대신한다).
// 목록 표기 그대로(대괄호 포함) · 날짜 표기 여럿 · 띄어 쓴 옛 번호를 번호로 읽고, 목록에 없는 "낱말-숫자"는 키워드로 둔다.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { resolveLaw } from "../src/corpus/corpus.ts";
import { parseQuery } from "../src/search/query.ts";

const LISTED = new Set(["소득세과-3054", "소득46011-485", "서면1팀-728", "부동산납세과-1912"]);
const parse = (q: string) => parseQuery(q, { today: "2026-09-30", isLaw: (n) => resolveLaw(n).ok, isRuling: (k) => LISTED.has(k) });

describe("예규 번호 표기", () => {
  test("목록 표기 그대로: 새 번호[옛 번호] → 새 번호로 연다", () => {
    assert.deepEqual(parse("서면-2022-부동산-1930[부동산납세과-1912]"), { kind: "case", cases: [{ key: "서면-2022-부동산-1930", kind: "예규" }] });
    assert.deepEqual(parse("사전-2024-법규재산-0507 [법규과-151]"), { kind: "case", cases: [{ key: "사전-2024-법규재산-0507", kind: "예규" }] });
  });

  test("옛 번호 + 날짜: 점 · 줄표 · 년월일", () => {
    const want = { kind: "case", cases: [{ key: "소득46011-485", kind: "예규", date: "20000422" }] };
    assert.deepEqual(parse("소득46011-485, 2000.4.22."), want);
    assert.deepEqual(parse("소득46011-485 (2000-04-22)"), want);
    assert.deepEqual(parse("소득46011-485 2000년 4월 22일"), want);
  });

  test("띄어 쓴 옛 번호", () => {
    assert.deepEqual(parse("소득세과 - 3054"), { kind: "case", cases: [{ key: "소득세과-3054", kind: "예규" }] });
    assert.deepEqual(parse("소득 46011-485"), { kind: "case", cases: [{ key: "소득46011-485", kind: "예규" }] });
  });

  test("목록에 없는 '낱말-숫자'는 키워드", () => {
    assert.equal(parse("코로나-19 세정지원").kind, "keyword");
    assert.equal(parse("코로나-19").kind, "keyword");
    assert.equal(parse("재산세과-99999").kind, "keyword");
  });

  test("목록 확인 함수가 없으면 옛 번호를 알아보지 않는다", () => {
    assert.equal(parseQuery("소득세과-3054", { today: "2026-09-30", isLaw: () => false }).kind, "keyword");
  });
});

// 2026-10-05: 본문 속 인용 표기 그대로("번호, 날짜.")를 넣으면 새 번호 인용의 95%가 키워드로 빠지던 문제
describe("새 번호 + 날짜", () => {
  test("쉼표 · 괄호 · 띄어 쓴 날짜 · 여는 괄호만 · 닫는 괄호만", () => {
    const want = { kind: "case", cases: [{ key: "서면-2022-부동산-5663", kind: "예규", date: "20230308" }] };
    assert.deepEqual(parse("서면-2022-부동산-5663, 2023.3.8."), want);
    assert.deepEqual(parse("서면-2022-부동산-5663, 2023.03.08."), want);
    assert.deepEqual(parse("서면-2022-부동산-5663 (2023.03.08.)"), want);
    assert.deepEqual(parse("서면-2022-부동산-5663(2023.3.8"), want);
    assert.deepEqual(parse("서면-2022-부동산-5663, 2023.3.8.)"), want);
    assert.deepEqual(parse("서면-2022-부동산-5663, 2023. 3. 8."), want);
    assert.deepEqual(parse("서면-2022-부동산-5663 2023년 3월 8일"), want);
  });

  test("새 번호[옛 번호] + 날짜 → 새 번호 + 날짜", () => {
    assert.deepEqual(parse("서면-2022-부동산-1930[부동산납세과-1912], 2022.7.4."), {
      kind: "case",
      cases: [{ key: "서면-2022-부동산-1930", kind: "예규", date: "20220704" }],
    });
  });

  test("없는 날짜(2월 30일)는 날짜로 보지 않는다 — 번호로도 읽지 않는다", () => {
    assert.equal(parse("서면-2022-부동산-5663, 2023.2.30.").kind, "keyword");
  });

  test("새 번호 뒤에 날짜 아닌 낱말이 붙으면 번호로 보지 않는다", () => {
    assert.equal(parse("서면-2022-부동산-5663 양도").kind, "keyword");
  });
});

describe("드문 예규 표기", () => {
  const LISTED2 = new Set([...LISTED, "서면-2016-5479", "사전-2021-0564", "인터넷방문3팀-1514", "인터넷방문상담4팀-1988", "서면-2023-심사-3664"]);
  const parse2 = (q: string) => parseQuery(q, { today: "2026-10-05", isLaw: () => false, isRuling: (k) => LISTED2.has(k) });

  test("부서를 뺀 새 번호(서면-2016-5479) — 목록에 있을 때만", () => {
    assert.deepEqual(parse2("서면-2016-5479"), { kind: "case", cases: [{ key: "서면-2016-5479", kind: "예규" }] });
    assert.deepEqual(parse2("사전-2021-0564, 2021.5.18."), { kind: "case", cases: [{ key: "사전-2021-0564", kind: "예규", date: "20210518" }] });
    assert.equal(parse2("코로나-2020-19").kind, "keyword");
  });

  test("인터넷방문N팀 · 인터넷방문상담N팀", () => {
    assert.deepEqual(parse2("인터넷방문3팀-1514"), { kind: "case", cases: [{ key: "인터넷방문3팀-1514", kind: "예규" }] });
    assert.deepEqual(parse2("인터넷방문상담4팀-1988"), { kind: "case", cases: [{ key: "인터넷방문상담4팀-1988", kind: "예규" }] });
  });

  test("옛 번호의 가지 번호(부가46015-3864-1) · 소수점 분류 번호(재소비1265.3-1416) — 목록에 있을 때만", () => {
    const L = new Set(["부가46015-3864-1", "재소비1265.3-1416"]);
    const p = (q: string) => parseQuery(q, { today: "2026-10-05", isLaw: () => false, isRuling: (k) => L.has(k) });
    assert.deepEqual(p("부가46015-3864-1"), { kind: "case", cases: [{ key: "부가46015-3864-1", kind: "예규" }] });
    assert.deepEqual(p("재소비1265.3-1416, 1998.5.1."), { kind: "case", cases: [{ key: "재소비1265.3-1416", kind: "예규", date: "19980501" }] });
    assert.equal(p("부가46015-9999-1").kind, "keyword");
  });

  test("부서 이름에 '심사'가 든 예규 번호는 목록에 있으면 예규(심사례로 보지 않는다)", () => {
    assert.deepEqual(parse2("서면-2023-심사-3664"), { kind: "case", cases: [{ key: "서면-2023-심사-3664", kind: "예규" }] });
  });
});
