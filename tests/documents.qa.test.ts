// 기획재정부 · 재정경제부 해석을 번호로 찾기(2026-10-05). 임시 자료 폴더로 돈다 — 실제 자료가 필요 없다.
// 법제처 예규 목록(해석기관 국세청)에는 기재부 해석이 없고, 국세법령정보시스템 질의회신 목록(taxlaw/list 01~04)에는
// "기획재정부 재산세제과-1322"처럼 기관명을 붙여 있다. 예규 본문은 기관명 없이 "재산세제과-1322, 2022.10.21."로 인용한다.
// 픽스처의 번호 · 날짜 · 문서 ID는 받아 둔 목록의 실제 항목이다.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { before, describe, test } from "node:test";

const DIR = mkdtempSync(path.join(tmpdir(), "sebeop-qa-"));
process.env.LAW_DATA_DIR = DIR; // 아래 모듈들이 읽는 DATA_DIR — import보다 먼저 정해야 한다

const line = (o: unknown) => JSON.stringify(o) + "\n";
const qtLink = (id: string) => `https://taxlaw.nts.go.kr/qt/USEQTA002P.do?ntstDcmId=${id}`;
const nts = (id: string, date: string, no: string, dcm: string) =>
  line({ id, date, title: `${no} 제목`, item: { 안건번호: no, 해석기관명: "국세청", 법령해석상세링크: qtLink(dcm) } });
const qa = (id: string, cl: string, no: string, date: string, tlaw = "양도소득세") =>
  line({ id, cl, no, title: `${no} 제목`, gist: `${no} 요지`, date, tlaw, result: "" });

before(() => {
  mkdirSync(path.join(DIR, "ntsCgmExpc"), { recursive: true });
  writeFileSync(
    path.join(DIR, "ntsCgmExpc", "index.jsonl"),
    nts("305432", "2008.09.02", "소득세과-3054", "010000000000072697") +
      // 법제처 목록에도 재정경제부 해석이 드물게 있다 — 기관명이 번호에 붙어 있다
      nts("147530", "2007.06.11", "재정경제부조세정책과-717", "010000000000072061") +
      nts("212086", "2009.05.25", "재산세제과-929", "010000000000137818"),
  );
  mkdirSync(path.join(DIR, "taxlaw", "list"), { recursive: true });
  writeFileSync(
    path.join(DIR, "taxlaw", "list", "02.jsonl"),
    // 법제처 목록과 같은 문서(같은 문서 ID) — 두 번 나오면 안 된다
    qa("010000000000072697", "02", "소득세과-3054", "20080902") +
      qa("010000000000072061", "02", "재정경제부조세정책과-717", "20070611", "국세기본") +
      qa("010000000000137818", "02", "재산세제과-929", "20090525") +
      // 국세법령정보시스템에만 있는 기재부 해석
      qa("010000000000525427", "02", "기획재정부 재산세제과-1322", "20221021") +
      qa("010000000000554732", "02", "기획재정부 재산세제과-929", "20220809") +
      qa("010000000000354665", "02", "기획재정부 재산세제과-929", "20181026", "상속증여세") +
      '{"id":"0100000000009","cl":"02","no":"기획재정부 소', // 끊긴 줄
  );
  writeFileSync(path.join(DIR, "taxlaw", "list", "01.jsonl"), qa("010000000000600001", "01", "국제조세제도과-684", "20231213", "국제조세"));
  writeFileSync(path.join(DIR, "taxlaw", "list", "09.jsonl"), line({ id: "000000000000166694", cl: "09", no: "대법원-2013-두-16982", title: "판례", gist: "요지", date: "20140116", tlaw: "증여세", result: "국승" }));
});

describe("기재부 해석 번호 찾기", () => {
  test("기관명 없이 적은 번호도, 기관명을 붙여 적은 번호도 받아 둔 번호로 알아본다", async () => {
    const { isNtsNo } = await import("../src/search/documents.ts");
    assert.equal(isNtsNo("재산세제과-1322"), true);
    assert.equal(isNtsNo("기획재정부 재산세제과-1322"), true);
    assert.equal(isNtsNo("조세정책과-717"), true);
    assert.equal(isNtsNo("재산세제과-99999"), false);
  });

  test("번호 + 날짜 → 국세법령정보시스템 해석 한 건(원문 링크는 질의회신 화면)", async () => {
    const { findByCaseNo } = await import("../src/search/documents.ts");
    const r = findByCaseNo("재산세제과-1322", "예규", "20221021");
    assert.equal(r.docs.length, 1);
    assert.deepEqual(
      { src: r.docs[0].src, id: r.docs[0].id, caseNo: r.docs[0].caseNo, date: r.docs[0].date, link: r.docs[0].link },
      { src: "ntsQa", id: "010000000000525427", caseNo: "기획재정부 재산세제과-1322", date: "20221021", link: qtLink("010000000000525427") },
    );
  });

  test("같은 번호가 해마다 있으면 전부(법제처 · 국세법령정보시스템 함께), 날짜를 주면 그날 것만, 없는 날짜면 비우고 이유", async () => {
    const { findByCaseNo } = await import("../src/search/documents.ts");
    const all = findByCaseNo("재산세제과-929", "예규");
    assert.deepEqual(all.docs.map((d) => [d.src, d.date]), [["ntsQa", "20220809"], ["ntsQa", "20181026"], ["ntsCgmExpc", "20090525"]]);
    assert.deepEqual(findByCaseNo("재산세제과-929", "예규", "20220809").docs.map((d) => d.id), ["010000000000554732"]);
    const none = findByCaseNo("재산세제과-929", "예규", "20990101");
    assert.equal(none.docs.length, 0);
    assert.match(none.message ?? "", /목록에 있지만/);
  });

  test("법제처 목록에 기관명을 붙여 적힌 해석도 기관명 없는 번호로 찾고, 같은 문서를 두 번 내지 않는다", async () => {
    const { findByCaseNo } = await import("../src/search/documents.ts");
    const r = findByCaseNo("조세정책과-717", "예규", "20070611");
    assert.deepEqual(r.docs.map((d) => [d.src, d.id]), [["ntsCgmExpc", "147530"]]);
    assert.deepEqual(findByCaseNo("재정경제부조세정책과-717", "예규").docs.map((d) => d.id), ["147530"]);
    assert.deepEqual(findByCaseNo("소득세과-3054", "예규").docs.map((d) => [d.src, d.id]), [["ntsCgmExpc", "305432"]]);
  });

  test("기관명이 없는 기재부 부서 번호(국제조세제도과-684)도 찾는다", async () => {
    const { findByCaseNo } = await import("../src/search/documents.ts");
    assert.deepEqual(findByCaseNo("국제조세제도과-684", "예규").docs.map((d) => [d.src, d.date]), [["ntsQa", "20231213"]]);
  });

  test("검색어 해석: '재산세제과-1322, 2022.10.21.'은 번호 + 날짜", async () => {
    const { parse } = await import("../src/search/search.ts");
    assert.deepEqual(parse("재산세제과-1322, 2022.10.21.", "2026-10-05"), { kind: "case", cases: [{ key: "재산세제과-1322", kind: "예규", date: "20221021" }] });
  });
});

describe("기재부 해석 문서 열기", () => {
  test("목록의 요지와 기관 · 세목, 본문은 열 때 받을 문서 ID", async () => {
    const { getDocument, SOURCE_LABEL } = await import("../src/search/documents.ts");
    const d: any = getDocument("ntsQa", "010000000000525427");
    assert.equal(d.status, "found");
    assert.equal(d.hasBody, false);
    assert.equal(d.taxlawId, "010000000000525427");
    assert.deepEqual(d.sections, [{ label: "요지", text: "기획재정부 재산세제과-1322 요지" }]);
    assert.equal(d.tag, "기획재정부 · 질의회신 · 양도소득세");
    assert.equal(d.link, qtLink("010000000000525427"));
    assert.ok(SOURCE_LABEL.ntsQa && !SOURCE_LABEL.ntsQa.includes("심사례"), SOURCE_LABEL.ntsQa);
  });

  test("해석이 아닌 문서 ID · 없는 ID는 해석으로 열지 않는다(예외 없이 not_available)", async () => {
    const { getDocument } = await import("../src/search/documents.ts");
    assert.equal(getDocument("ntsQa", "000000000000166694").status, "not_available");
    assert.equal(getDocument("ntsQa", "999").status, "not_available");
  });

  test("목록 한 건 요약(docSummary)도 해석을 안다", async () => {
    const { docSummary } = await import("../src/search/documents.ts");
    assert.equal(docSummary("ntsQa", "010000000000525427")?.caseNo, "기획재정부 재산세제과-1322");
  });
});
