// 검색 진입점(runSearch) 테스트: 종류 낱말이 섞여도 조문 화면의 다른 칸이 비지 않는지.
import assert from "node:assert/strict";
import { test } from "node:test";
import { getDocument, SOURCE_LABEL } from "../src/search/documents.ts";
import { runKeywordSearch, runSearch } from "../src/search/search.ts";

test("조문 + '통칙': 통칙을 앞에 두되 재결례 · 판례는 거르지 않는다", async () => {
  const r: any = await runSearch("소득세법 89조 통칙", { today: "2026-09-30" });
  assert.equal(r.type, "article");
  assert.equal(r.query.focus, "bsc");
  assert.ok(r.rulings.status === "found" && r.rulings.total > 100, `재결례 · 판례 ${r.rulings.total}`);
});

test("조문 + '재결례': 재결례만 거른다", async () => {
  const r: any = await runSearch("소득세법 89조 재결례", { today: "2026-09-30" });
  assert.ok(r.rulings.status === "found" && r.rulings.hits.every((h: any) => h.src === "ttSpecialDecc"));
});

test("키워드 + '심사례': 국세청 심사례만, 결과 · 세목 칩과 함께", async () => {
  const r: any = await runSearch("양도 심사례", { today: "2026-09-30" });
  assert.equal(r.type, "keyword");
  assert.deepEqual(Object.keys(r).filter((k) => !["type", "query"].includes(k)), ["ntsDcs"]);
  assert.ok(r.ntsDcs.total > 0 && r.ntsDcs.hits.every((h: any) => h.src === "ntsDcs" && h.caseNo && h.date));
  assert.ok(r.ntsDcs.facets.outcome.length > 0);
});

test("심사례 결과 칩으로 거르면 그 결과만", async () => {
  const all: any = await runSearch("양도 심사례", { today: "2026-09-30", section: "ntsDcs" });
  const v = all.ntsDcs.facets.outcome[0].value;
  const r: any = await runSearch("양도 심사례", { today: "2026-09-30", section: "ntsDcs", outcome: v });
  assert.ok(r.ntsDcs.total <= all.ntsDcs.total && r.ntsDcs.hits.every((h: any) => h.outcome === v));
});

test("판례 탭: 같은 사건이 두 번 나오지 않는다(국세청 판례와 법제처 판례를 합칠 때)", async () => {
  const r: any = await runSearch("이월결손금 판례", { today: "2026-09-30", limit: 500 });
  const keys = r.prec.hits.map((h: any) => h.caseNo.replace(/\D+/g, "-"));
  assert.equal(new Set(keys).size, keys.length);
});

// ── 예규 번호로 바로 열기(2026-09-30: 실제 검토보고서에 인용된 번호들이 "확인할 수 없음" · 키워드로 빠지던 문제) ──
const caseDocs = async (q: string) => {
  const r: any = await runSearch(q, { today: "2026-09-30" });
  assert.equal(r.type, "case", `${q} → ${r.type}`);
  return r.results.flatMap((x: any) => x.docs) as { caseNo: string; date: string; title: string }[];
};

test("새 번호: 목록에는 '사전-2024-법규재산-0507[법규과-151]'로 있어도 앞 번호만으로 찾는다", async () => {
  const docs = await caseDocs("사전-2024-법규재산-0507");
  assert.equal(docs.length, 1);
  assert.ok(docs[0].caseNo.startsWith("사전-2024-법규재산-0507"));
});

test("옛 번호(과 이름-번호)도 예규 번호로 알아본다: 소득세과-3054", async () => {
  const docs = await caseDocs("소득세과-3054");
  assert.ok(docs.some((d) => d.date === "20080902"));
});

test("옛 번호는 해마다 다시 매겨 같은 번호가 여럿일 수 있다 — 전부 보여준다", async () => {
  const docs = await caseDocs("소득46011-485");
  assert.deepEqual(docs.map((d) => d.date).sort(), ["19991213", "20000422"]);
});

test("날짜를 같이 쓰면 그날 것만: '소득46011-485, 1999.12.13.'", async () => {
  const docs = await caseDocs("소득46011-485, 1999.12.13.");
  assert.deepEqual(docs.map((d) => d.date), ["19991213"]);
});

test("줄임 표기: '서면1팀-728'은 '서면인터넷방문상담1팀-728'도 찾는다", async () => {
  const docs = await caseDocs("서면1팀-728, 2006.6.5.");
  assert.equal(docs.length, 1);
  assert.equal(docs[0].caseNo, "서면인터넷방문상담1팀-728");
});

test("목록에 없는 '낱말-숫자'는 예규 번호로 보지 않는다(키워드 검색 그대로)", async () => {
  const r: any = await runSearch("이월결손금-10", { today: "2026-09-30" });
  assert.equal(r.type, "keyword");
});

// ── 인용 표기 그대로 넣어도 번호로 연다(2026-10-05: 예규 본문 · 재결례 이유에서 뽑은 인용이 키워드로 빠지거나 0건이던 문제) ──
// 기대값은 받아 둔 목록에서 확인한 것이다.
const caseHits = async (q: string) => {
  const r: any = await runSearch(q, { today: "2026-10-05" });
  assert.equal(r.type, "case", `${q} → ${r.type}`);
  return { docs: r.results.flatMap((x: any) => x.docs) as { src: string; id: string; caseNo: string; date: string }[], results: r.results };
};

test("새 예규 번호 + 날짜", async () => {
  const { docs } = await caseHits("서면-2022-부동산-5663, 2023.3.8.");
  assert.deepEqual(docs.map((d) => d.date), ["20230308"]);
});

test("줄표 사건번호: 재결례 · 판례로 읽는다(예규 목록에서 찾지 않는다)", async () => {
  assert.deepEqual((await caseHits("조심-2021-중-2852")).docs.map((d) => `${d.src}:${d.id}`), ["ttSpecialDecc:940818"]);
  assert.deepEqual((await caseHits("서울고등법원-2019-누-42589")).docs.map((d) => `${d.src}:${d.id}`), ["prec:326058"]);
  const miss = await caseHits("대전지방법원-2022-구합-999999");
  assert.equal(miss.results[0].kind, "판례");
  assert.match(miss.results[0].message, /판례/);
});

test("법원명 · 선고일 · 판결이 붙은 통상 표기", async () => {
  assert.deepEqual((await caseHits("대법원 2010.1.14. 선고 2007두23200 판결")).docs.map((d) => d.id), ["215543"]);
  assert.deepEqual((await caseHits("조심 2020부8707, 2021.6.1.")).docs.map((d) => d.id), ["318470"]);
  assert.deepEqual((await caseHits("서울행정법원 2020.9.29. 선고 2019구합80626 판결")).docs.map((d) => d.id), ["336586"]);
});

test("국세법령정보시스템 판례 목록에만 있는 사건", async () => {
  const { docs } = await caseHits("대법원 2020. 7. 29. 선고 2019두56333 판결");
  assert.deepEqual(docs.map((d) => `${d.src}:${d.id}`), ["ntsPrec:000000000000514040"]);
});

test("국세청 심사례 번호", async () => {
  assert.deepEqual((await caseHits("심사-소득-2017-0031(2017.06.20.")).docs.map((d) => `${d.src}:${d.id}`), ["ntsDcs:000000000000333673"]);
  assert.deepEqual((await caseHits("이의-서울청-2024-0373")).docs.map((d) => d.id), ["200000000000014039"]); // 등록일 2025 — 번호 연도와 다르다
  assert.deepEqual((await caseHits("심사-양도-2020-3")).docs.map((d) => d.caseNo), ["심사-양도-2020-0003"]);
  assert.equal((await caseHits("심사양도2014-0164")).docs.length, 2);
  const near = await caseHits("심사-양도-2021-0080");
  assert.equal(near.docs.length, 0);
  assert.match(near.results[0].message, /심사-종부-2021-0080/);
});

test("드문 표기: 부서를 뺀 새 번호 · 국심으로 적은 개편기 사건 · 조세심판원 · 끝 번호 한 자리 · 인터넷방문N팀", async () => {
  const short = (await caseHits("서면-2016-5479")).docs;
  assert.equal(short.length, 1);
  assert.ok(short[0].caseNo.startsWith("서면-2016-상속증여-5479"));
  assert.deepEqual((await caseHits("사전-2021-0564, 2021.5.18.")).docs.map((d) => d.date), ["20210518"]);
  const swap = (await caseHits("국심 2007서3533, 2008.7.28.")).docs;
  assert.deepEqual(swap.map((d) => `${d.caseNo}|${d.date}`), ["조심 2007서3533|20080725"]);
  assert.deepEqual((await caseHits("조세심판원 2019지3518, 2019.12.18.")).docs.map((d) => d.date), ["20191218"]);
  assert.deepEqual((await caseHits("91헌바1")).docs.map((d) => `${d.src}|${d.date}`), ["detc|19951130"]);
  assert.deepEqual((await caseHits("대법원 73누5")).docs.map((d) => d.date), ["19730313"]);
  assert.deepEqual((await caseHits("인터넷방문3팀-1514")).docs.map((d) => d.date), ["20070517", "20060721", "20040727"]);
  assert.deepEqual((await caseHits("인터넷방문상담4팀-1988")).docs.map((d) => d.date), ["20070627"]);
});

// ── 2026-10-05: 이미 해석한 키워드 검색어를 그대로 받는 진입점(질문 모드의 낱말 빼기 재검색이 쓴다) ──
test("runKeywordSearch: 날짜 범위가 있으면 조문 · 별표는 빼고, 사건은 그 범위 안 것만", async () => {
  // (처음 쓴 "자동말소 임대주택 양도"는 이 기간 재결례에 세 낱말이 모두 든 것이 없어 0건 — 이 기간에 있는 낱말로 바꿈)
  const r: any = await runKeywordSearch({ kind: "keyword", terms: "임대주택 양도", since: "2020-01-01", until: "2021-06-01" }, { today: "2026-09-30" });
  assert.equal(r.type, "keyword");
  assert.ok(!("articles" in r) && !("annexes" in r), Object.keys(r).join(","));
  assert.ok(r.ttSpecialDecc.status === "found" && r.ttSpecialDecc.hits.length > 0);
  assert.ok(
    r.ttSpecialDecc.hits.every((h: any) => h.date >= "20200101" && h.date <= "20210601"),
    JSON.stringify(r.ttSpecialDecc.hits.map((h: any) => h.date)),
  );
});

test("runKeywordSearch: sections로 여러 섹션만 고른다(조문 포함)", async () => {
  const r: any = await runKeywordSearch({ kind: "keyword", terms: "양도" }, { today: "2026-09-30", sections: ["articles", "ntsCgmExpc"], limit: 1 });
  assert.deepEqual(Object.keys(r).filter((k) => !["type", "query"].includes(k)).sort(), ["articles", "ntsCgmExpc"]);
});

test("runSearch의 키워드 결과는 runKeywordSearch와 같다(문자열 해석 → 같은 진입점)", async () => {
  const a: any = await runSearch("명의신탁 증여의제 판례", { today: "2026-09-30", limit: 3 });
  const b: any = await runKeywordSearch(a.query, { today: "2026-09-30", limit: 3 });
  assert.deepEqual(b, a);
});

// ── 기획재정부 · 재정경제부 해석(2026-10-05: 예규 본문이 인용한 "재산세제과-1322, 2022.10.21."을 못 찾던 문제) ──
// 법제처 예규 목록(해석기관 국세청)에는 없고 국세법령정보시스템 질의회신 목록에만 있다. 목록 번호에는 "기획재정부 " 같은 기관명이 붙어 있다.
test("기재부 해석 번호: 기관명 없이 적어도 찾고, 날짜로 한 건을 고른다", async () => {
  const docs: any[] = await caseDocs("재산세제과-1322, 2022.10.21.");
  assert.equal(docs.length, 1);
  assert.equal(docs[0].caseNo, "기획재정부 재산세제과-1322");
  assert.equal(docs[0].date, "20221021");
  assert.equal(docs[0].src, "ntsQa");
});

test("재정경제부 해석은 법제처 목록에 '재정경제부조세정책과-717'로 붙여 적혀 있어도 기관명 없는 번호로 찾는다", async () => {
  const docs = await caseDocs("조세정책과-717, 2007.6.11.");
  assert.deepEqual(docs.map((d) => [d.caseNo, d.date]), [["재정경제부조세정책과-717", "20070611"]]);
});

test("같은 번호가 기재부 · 국세청 목록에 해마다 있으면 전부, 날짜를 쓰면 그날 것만: 재산세제과-929", async () => {
  const all = await caseDocs("재산세제과-929");
  assert.deepEqual(all.map((d) => d.date), ["20220809", "20181026", "20090525"]);
  const one = await caseDocs("재산세제과-929(2022.08.09.)");
  assert.deepEqual(one.map((d) => d.date), ["20220809"]);
});

test("법제처 목록에도 있는 예규는 국세법령정보시스템 쪽과 겹쳐 두 번 나오지 않는다: 소득세과-3054", async () => {
  const docs: any[] = await caseDocs("소득세과-3054");
  assert.ok(docs.every((d) => d.src === "ntsCgmExpc"), JSON.stringify(docs));
  assert.equal(new Set(docs.map((d) => d.date)).size, docs.length);
});

test("기재부 해석 문서 열기: 목록의 요지와 원문 링크, 본문은 국세법령정보시스템에서 받을 문서 ID", () => {
  const d: any = getDocument("ntsQa", "010000000000525427");
  assert.equal(d.status, "found");
  assert.equal(d.caseNo, "기획재정부 재산세제과-1322");
  assert.equal(d.date, "20221021");
  assert.ok(d.sections.some((s: any) => s.label === "요지" && s.text.includes("양도물건")), JSON.stringify(d.sections));
  assert.ok(d.tag.startsWith("기획재정부"), d.tag);
  assert.equal(d.taxlawId, "010000000000525427");
  assert.match(d.link, /\/qt\/USEQTA002P\.do\?ntstDcmId=010000000000525427/);
  assert.notEqual(SOURCE_LABEL.ntsQa, SOURCE_LABEL.ntsDcs);
  // 질의회신이 아닌 문서 ID(판례)를 해석으로 열지 않는다
  assert.equal(getDocument("ntsQa", "000000000000166694").status, "not_available");
});

// ── 판례 합치기(2026-10-05): 같은 사건의 법제처 본문이 있는데 국세법령정보시스템 판례(요지만)로만 열리던 문제 ──
test("국세법령정보시스템 판례를 열 때 같은 사건의 법제처 본문이 있으면 그 전문을 준다(밖에서 받지 않음)", () => {
  for (const [id, no] of [["000000000000166694", "2013두16982"], ["000000000000116651", "2007두19331"]]) {
    const d: any = getDocument("ntsPrec", id);
    assert.equal(d.status, "found");
    assert.equal(d.src, "ntsPrec");
    assert.equal(d.id, id);
    assert.equal(d.hasBody, true, no);
    assert.equal(d.taxlawId, undefined, `${no}: 본문이 있으니 국세법령정보시스템에 요청하지 않는다`);
    assert.equal(d.outcome, "국승");
    assert.ok(d.caseNo.replace(/\D+/g, "").includes(no.replace(/\D+/g, "")), d.caseNo);
    assert.equal(d.sections[0].label, "요지");
    const full = d.sections.find((s: any) => s.label === "전문");
    assert.ok(full && full.text.length > 1000, no);
  }
});

test("법제처 본문이 없는 판례는 지금처럼 국세법령정보시스템에서 받을 문서 ID를 단다(서울고법 2024누34964)", () => {
  const d: any = getDocument("ntsPrec", "200000000000005773");
  assert.equal(d.status, "found");
  assert.equal(d.hasBody, false);
  assert.equal(d.taxlawId, "200000000000005773");
});

test("판례 탭: 결과마다 본문이 있는지(hasBody)를 싣는다", async () => {
  const r: any = await runSearch("명의신탁 증여의제 조세회피 목적", { today: "2026-09-30", section: "prec", limit: 500 });
  const hits = r.prec.hits;
  assert.ok(hits.length > 100);
  assert.ok(hits.every((h: any) => typeof h.hasBody === "boolean"));
  const byNo = (no: string) => hits.find((h: any) => h.caseNo.replace(/\D+/g, "") === no);
  assert.equal(byNo("201316982")?.hasBody, true);
  assert.equal(byNo("202434964")?.hasBody, false);
});

test("판례 탭: 법제처에만 있는 판례를 출처 때문에 맨 뒤로 미루지 않는다(같은 제목 일치 묶음 안에서는 날짜순)", async () => {
  const r: any = await runSearch("명의신탁 증여의제 조세회피 목적", { today: "2026-09-30", section: "prec", limit: 500 });
  const nos = r.prec.hits.map((h: any) => h.caseNo.replace(/\D+/g, ""));
  // 2005구합15861(2006.1.17., 법제처에만 있음)은 같은 묶음(제목에 검색어가 다 들지 않은 것)의 더 오래된
  // 서울고등법원 2004누16593(2005.4.18., 국세법령정보시스템)보다 앞. 고치기 전에는 240건 중 맨 끝이었다.
  const law = nos.indexOf("200515861");
  const old = nos.indexOf("200416593");
  assert.ok(law >= 0 && old >= 0, `${law} ${old}`);
  assert.ok(law < old, `${law} < ${old}`);
});

// 사건번호만 같은 다른 법원 사건이 있다(구합 · 누 번호는 법원마다 따로 매긴다). 같은 사건 = 번호 + (선고일 또는 법원)이 같은 것.
test("본문 없는 법제처 판례를 국세법령정보시스템 쪽으로 열 때 번호만 같은 다른 법원 사건으로 바꾸지 않는다", () => {
  // 법제처 618597 = 서울고등법원(인천) 2025누10072(2025.12.16.). 국세법령정보시스템에는 부산고등법원(울산) 2025누10072(2026.4.23.)도 있다.
  const d: any = getDocument("prec", "618597");
  assert.equal(d.status, "found");
  assert.equal(d.caseNo, "서울고등법원(인천)-2025-누-10072");
  assert.ok(!JSON.stringify(d).includes("부산고등법원"), d.caseNo);
  assert.ok(d.hasBody || d.taxlawId === "200000000000020335", JSON.stringify({ hasBody: d.hasBody, taxlawId: d.taxlawId }));
});

test("판례 탭: 번호만 같은 다른 법원 사건이 국세법령정보시스템에 있어도 법제처 판례를 버리지 않는다", async () => {
  // 법제처 623397 = 울산지방법원 2018구합5462. 국세법령정보시스템의 2018구합5462는 제주지방법원 사건이다.
  const r: any = await runSearch("창업중소기업 감면 부동산취득", { today: "2026-09-30", section: "prec", limit: 500 });
  assert.ok(r.prec.hits.some((h: any) => h.src === "prec" && h.id === "623397"), `${r.prec.total}건`);
});

test("조문 화면: 시행령 조문의 집행기준(번호 둘째 마디)", async () => {
  const r: any = await runSearch("법인세법 시행령 제89조", { today: "2026-09-30" });
  assert.equal(r.type, "article");
  assert.equal(r.exe.status, "found");
  assert.equal(r.exe.total, 8);
  assert.ok(r.exe.hits.every((h: any) => h.decreeArticle === "제89조" && h.text));
});
