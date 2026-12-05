// 번호로 찾기(findByCaseNo) — 임시 자료 폴더로 돈다(실제 자료 불필요). 항목 모양은 받아 둔 목록과 같다.
// 2026-10-05: 검색 탭 · 열기에는 나오는 사건이 번호로는 0건이던 문제들(국세법령정보시스템에만 있는 판례, 심사례 번호,
// 개편기 국심/조심 표기, 끝 번호 한 자리, 부서를 뺀 예규 새 번호, 인터넷방문N팀).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { before, describe, test } from "node:test";

const DIR = mkdtempSync(path.join(tmpdir(), "sebeop-caseno-"));
process.env.LAW_DATA_DIR = DIR; // 아래 모듈들이 읽는 DATA_DIR — import보다 먼저 정해야 한다

const lines = (...xs: unknown[]) => xs.map((x) => JSON.stringify(x) + "\n").join("");
const put = (rel: string, body: string) => {
  mkdirSync(path.dirname(path.join(DIR, rel)), { recursive: true });
  writeFileSync(path.join(DIR, rel), body);
};
const tl = (cl: string, id: string, no: string, date: string, title = "제목", tlaw = "양도소득세", result = "기각") => ({ id, cl, no, title, gist: "요지", date, tlaw, result });
const nts = (id: string, date: string, no: string) => ({ id, date, title: `예규 ${no}`, item: { 안건번호: no, 해석기관명: "국세청" } });

before(() => {
  put(
    "ttSpecialDecc/index.jsonl",
    lines(
      { id: "1001", date: "2008.07.25", title: "개편기 재결례", item: { 청구번호: "조심 2007서3533" } },
      { id: "1002", date: "2010.04.08", title: "재결례", item: { 청구번호: "조심 2010서465" } },
    ),
  );
  put(
    "prec/index.jsonl",
    lines(
      { id: "2001", date: "2025.03.01", title: "법제처 판례", item: { 사건번호: "2024두12345", 법원명: "대법원" } },
      { id: "2002", date: "1973.03.13", title: "옛 판례", item: { 사건번호: "73누5", 법원명: "대법원" } },
      { id: "2003", date: "2023.11.30", title: "선고일이 붙은 번호", item: { 사건번호: "대전지방법원-2022-구합-100492(2023.11.30.)" } },
    ),
  );
  put("detc/index.jsonl", lines({ id: "3001", date: "1995.11.30", title: "헌재 결정", item: { 사건번호: "91헌바1" } }));
  put(
    "taxlaw/list/09.jsonl",
    lines(
      tl("09", "000000000000514040", "대법원-2019-두-56333", "20200729", "소기업의 범위", "종합소득세", "국승"),
      tl("09", "000000000000166766", "대법원-2024-두-12345", "20250301", "법제처에도 있는 사건", "법인세", "국승"),
    ),
  );
  put(
    "taxlaw/list/07.jsonl",
    lines(
      tl("07", "000000000000173535", "심사 양도 2014-0164", "20141215"),
      tl("07", "000000000000173089", "심사양도2014-0164", "20141215"),
      tl("07", "000000000000333673", "심사-소득-2017-0031", "20170620", "제목", "종합소득세"),
      tl("07", "000000000000577016", "심사-종부-2021-0080", "20220413", "제목", "종합부동산세"),
    ),
  );
  put(
    "taxlaw/list/06.jsonl",
    lines(tl("06", "200000000000014039", "이의-서울청-2024-0373", "20250327"), tl("06", "000000000000090001", "중부청이의2007-0067,0068", "20071101")),
  );
  put("taxlaw/list/05.jsonl", lines(tl("05", "000000000000604116", "적부-국세청-2021-0117", "20211222", "제목", "법인세", "불채택")));
  put(
    "ntsCgmExpc/index.jsonl",
    lines(
      nts("284920", "2023.02.24", "서면-2022-부동산-5074[부동산납세과-541]"),
      nts("116410", "2016.11.21", "서면-2016-상속증여-5479[상속증여세과-1237]"),
      // 같은 새 번호에 회신이 여럿인 것(목록에 실제로 있다)
      nts("500001", "2023.03.10", "서면-2023-법인-4011[법인세과-0408]"),
      nts("500002", "2023.02.20", "서면-2023-법인-4011[법인세과-0333]"),
      nts("159302", "2007.05.17", "서면인터넷방문상담3팀-1514"),
      nts("170982", "2006.07.21", "서면인터넷방문상담3팀-1514"),
    ),
  );
});

describe("판례", () => {
  test("법제처 목록에 없고 국세법령정보시스템 판례 목록에만 있는 사건도 번호로 찾는다", async () => {
    const { findByCaseNo, getDocument } = await import("../src/search/documents.ts");
    const r = findByCaseNo("2019두56333", "판례");
    assert.deepEqual(r.docs, [
      {
        src: "ntsPrec",
        id: "000000000000514040",
        date: "20200729",
        caseNo: "대법원-2019-두-56333",
        title: "소기업의 범위",
        tag: "종합소득세",
        link: "https://taxlaw.nts.go.kr/pd/USEPDI002P.do?ntstDcmId=000000000000514040",
      },
    ]);
    assert.equal(r.message, undefined);
    // 번호로 찾은 것은 반드시 열린다
    assert.equal(getDocument("ntsPrec", r.docs[0].id).status, "found");
  });

  test("두 목록에 다 있으면 법제처 것 하나만(중복 없음)", async () => {
    const { findByCaseNo } = await import("../src/search/documents.ts");
    const r = findByCaseNo("2024두12345", "판례");
    assert.deepEqual(r.docs.map((d) => `${d.src}:${d.id}`), ["prec:2001"]);
  });

  test("두 목록 다 없을 때만 '없음' — 어느 목록을 봤는지 밝힌다", async () => {
    const { findByCaseNo } = await import("../src/search/documents.ts");
    const r = findByCaseNo("2099두1", "판례");
    assert.equal(r.docs.length, 0);
    assert.match(r.message ?? "", /국세법령정보시스템/);
  });

  test("끝 번호 한 자리 · 선고일이 붙은 목록 번호도 열쇠에 든다", async () => {
    const { findByCaseNo } = await import("../src/search/documents.ts");
    assert.deepEqual(findByCaseNo("73누5", "판례").docs.map((d) => d.id), ["2002"]);
    assert.deepEqual(findByCaseNo("91헌바1", "판례").docs.map((d) => `${d.src}:${d.id}`), ["detc:3001"]);
    assert.deepEqual(findByCaseNo("2022구합100492", "판례").docs.map((d) => d.id), ["2003"]);
  });

  test("검색어 → 번호 → 문서: 법원명 · 선고일이 붙은 통상 표기", async () => {
    const { findByCaseNo, isNtsNo } = await import("../src/search/documents.ts");
    const { parseQuery } = await import("../src/search/query.ts");
    const q = parseQuery("대법원 2020. 7. 29. 선고 2019두56333 판결", { today: "2026-10-05", isLaw: () => false, isRuling: isNtsNo });
    assert.equal(q.kind, "case");
    const c = q.kind === "case" ? q.cases[0] : undefined;
    assert.deepEqual(findByCaseNo(c!.key, c!.kind, c!.date).docs.map((d) => d.src), ["ntsPrec"]);
  });
});

describe("재결례", () => {
  test("심판원 개편기(2006~2008) 사건은 국심으로 적어도 조심 표기로 찾고, 표기가 다르다고 알린다", async () => {
    const { findByCaseNo } = await import("../src/search/documents.ts");
    const r = findByCaseNo("국심2007서3533", "재결례");
    assert.deepEqual(r.docs.map((d) => d.id), ["1001"]);
    assert.match(r.message ?? "", /조심 2007서3533/);
  });

  test("개편기가 아니면 바꿔 찾지 않는다(다른 사건일 수 있다)", async () => {
    const { findByCaseNo } = await import("../src/search/documents.ts");
    const r = findByCaseNo("국심2010서465", "재결례");
    assert.equal(r.docs.length, 0);
    assert.ok(r.message);
  });
});

describe("국세청 심사례", () => {
  test("표기가 달라도 같은 번호면 찾는다 — 두 표기로 실린 것은 둘 다", async () => {
    const { findByCaseNo } = await import("../src/search/documents.ts");
    const r = findByCaseNo("심사-양도-2014-164", "심사례");
    assert.deepEqual(r.docs.map((d) => d.id).sort(), ["000000000000173089", "000000000000173535"]);
    assert.ok(r.docs.every((d) => d.src === "ntsDcs" && d.tag === "심사청구 · 양도소득세"));
    assert.equal(findByCaseNo("이의-서울청-2024-0373", "심사례").docs[0].id, "200000000000014039");
    assert.equal(findByCaseNo("적부-국세청-2021-0117", "심사례").docs[0].caseNo, "적부-국세청-2021-0117");
    assert.equal(findByCaseNo("중부청이의2007-0068", "심사례").docs.length, 1); // "0067,0068" 두 번호를 한 건에 적은 것
  });

  test("날짜: 맞으면 그 건, 다르면 번호가 같은 건을 주되 목록 날짜를 알린다", async () => {
    const { findByCaseNo } = await import("../src/search/documents.ts");
    const ok = findByCaseNo("심사-소득-2017-0031", "심사례", "20170620");
    assert.deepEqual(ok.docs.map((d) => d.id), ["000000000000333673"]);
    assert.equal(ok.message, undefined);
    const off = findByCaseNo("심사-소득-2017-0031", "심사례", "20170101");
    assert.equal(off.docs.length, 1);
    assert.match(off.message ?? "", /20170620/);
  });

  test("없으면 0건 — 연도 · 번호가 같은 다른 세목은 후보로 알리기만 하고 열지 않는다", async () => {
    const { findByCaseNo } = await import("../src/search/documents.ts");
    const r = findByCaseNo("심사-양도-2021-0080", "심사례");
    assert.equal(r.docs.length, 0);
    assert.match(r.message ?? "", /심사-종부-2021-0080/);
    const none = findByCaseNo("심사양도 2024-0049", "심사례");
    assert.equal(none.docs.length, 0);
    assert.match(none.message ?? "", /목록에 없습니다/);
  });
});

describe("예규", () => {
  test("새 번호가 목록에 하나뿐이면 날짜가 달라도 그 건을 주고, 목록 날짜를 알린다", async () => {
    const { findByCaseNo } = await import("../src/search/documents.ts");
    const r = findByCaseNo("서면-2022-부동산-5074", "예규", "20230204");
    assert.deepEqual(r.docs.map((d) => d.id), ["284920"]);
    assert.match(r.message ?? "", /20230224/);
  });

  test("같은 새 번호가 여럿이면 날짜가 안 맞을 때 고르지 않는다", async () => {
    const { findByCaseNo } = await import("../src/search/documents.ts");
    assert.deepEqual(findByCaseNo("서면-2023-법인-4011", "예규", "20230220").docs.map((d) => d.id), ["500002"]);
    const r = findByCaseNo("서면-2023-법인-4011", "예규", "20990101");
    assert.equal(r.docs.length, 0);
    assert.match(r.message ?? "", /20230310/);
  });

  test("부서를 뺀 새 번호(서면-2016-5479)", async () => {
    const { findByCaseNo, isNtsNo } = await import("../src/search/documents.ts");
    assert.deepEqual(findByCaseNo("서면-2016-5479", "예규").docs.map((d) => d.caseNo), ["서면-2016-상속증여-5479[상속증여세과-1237]"]);
    assert.equal(isNtsNo("서면-2016-5479"), true);
    assert.equal(isNtsNo("서면-2016-9999"), false);
  });

  test("인터넷방문N팀 = 서면인터넷방문상담N팀", async () => {
    const { findByCaseNo, isNtsNo } = await import("../src/search/documents.ts");
    assert.equal(isNtsNo("인터넷방문3팀-1514"), true);
    assert.deepEqual(findByCaseNo("인터넷방문3팀-1514", "예규").docs.map((d) => d.date), ["20070517", "20060721"]);
    assert.deepEqual(findByCaseNo("인터넷방문상담3팀-1514", "예규", "20060721").docs.map((d) => d.id), ["170982"]);
  });
});

describe("사건번호 대조(답변 인용 검증)", () => {
  test("헌재 결정 · 국세법령정보시스템에만 있는 판례 · 개편기 국심 표기도 found", async () => {
    const { checkCaseNumbers } = await import("../src/eval/caseNumbers.ts");
    const by = Object.fromEntries(checkCaseNumbers("대법원 2019두56333, 91헌바1, 국심 2007서3533, 국심 2010서465").map((c) => [c.key, c.status]));
    assert.deepEqual(by, { 국심2007서3533: "found", 국심2010서465: "not_found", "2019두56333": "found", "91헌바1": "found" });
  });
});
