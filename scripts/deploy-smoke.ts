// 반영한 실제 HTTP 서버에서 무료 조회만 검사한다. 무작위 임시 일반 계정을 만들고 반드시 제거한다.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { addUser, listUsers, removeUser } from "../src/web/auth.ts";
import { BILLING_POLICY, BILLING_NOTICE } from '../src/billing/wallet.ts';
import { DATA_DIR } from "../src/corpus/paths.ts";

export async function probeService(base: string, dir: string, revision: string) {
  const origin = new URL(base);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) || origin.protocol !== "http:") throw new Error("배포 검사는 서버 내부 주소만 사용합니다.");
  const name = `deploy_probe_${randomBytes(10).toString("hex")}`;
  const password = randomBytes(32).toString("base64url");
  let created = false, cookie = "";
  const request = (p: string, init: RequestInit = {}) => fetch(new URL(p, base), { redirect: "manual", signal: AbortSignal.timeout(45_000), ...init, headers: { cookie, ...init.headers } });
  const json = async (p: string) => { const r = await request(p); assert.equal(r.status, 200, p); return r.json(); };
  try {
    // 켜짐 표시만으로 완료하지 않고 HTTP 준비를 기다린다. 총 대기 시간은 제한한다.
    const deadline = Date.now() + 120_000;
    while (true) {
      try { const r = await request("/api/status", { signal: AbortSignal.timeout(5000) }); assert.equal(r.status, 401, "비로그인 API 차단"); break; }
      catch (e) { if (Date.now() >= deadline) throw e; await new Promise(r => setTimeout(r, 1000)); }
    }
    await addUser(dir, name, password, "staff"); created = true;
    const login = await request("/login", { method: "POST", body: new URLSearchParams({ name, password }) });
    assert.equal(login.status, 302, "임시 계정 로그인");
    cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    assert.ok(cookie, "로그인 세션");
    assert.equal((await request("/api/admin/users")).status, 403, "일반 계정의 관리자 접근 차단");
    const status = await json("/api/status"); assert.ok(status.today); assert.equal(status.user, name);
    const bill = await json('/api/billing?user=another_user');
    assert.equal(bill.policy.monthlyKrw, BILLING_POLICY.monthlyKrw, '운영 월 이용료');
    assert.equal(bill.policy.version, BILLING_POLICY.version, '운영 요금 정책 판');
    assert.equal(bill.notice[0], BILLING_NOTICE[0], '계정에 안내한 월 이용료');
    console.log(`운영 계정 월 이용료 ${bill.policy.monthlyKrw.toLocaleString('ko-KR')}원 (${bill.policy.version}) 확인`);
    assert.equal(bill.mode,'internal','기존 내부 계정에 새 요금 강제 없음');assert.equal(bill.balance,0);assert.equal(bill.items.length,0,'다른 계정의 충전 내역을 반환하지 않음');
    assert.equal((await request('/api/admin/billing?user='+name)).status,403,'충전 관리 권한');
    assert.equal((await request('/assets/billing-ui.js')).status,200,'요금 화면 자산');
    const search = await json("/api/search?" + new URLSearchParams({ q: "소득세법 제55조" }));
    assert.equal(search.type, "article"); assert.equal(search.article?.status, "found", "대표 조문 검색");
    // 기존 골든 검사 G1을 그대로 사용한다. 새로운 세법 판단이나 유료 모델 호출 없음.
    const gift = await json("/api/calc/gift?giftDate=2024-07-01&value=300000000&relation=ascendant");
    assert.equal(gift.status, "found"); assert.equal(gift.summary.payable, 38_800_000, "증여세 골든 사례 G1");
    assert.equal(gift.meta.revision, revision, "실제 응답 코드 판");
    const dividendQuery = new URLSearchParams({ shareholder: "individual", event: "redemption", incomeDate: "2025-07-01", domesticIssuer: "1", basisReview: "ordinary", factsConfirmed: "1", cash: "150000000", propertyValue: "0", taxBasis: "100000000" });
    const dividend = await json("/api/calc/dividend?" + dividendQuery);
    assert.equal(dividend.status, "found"); assert.equal(dividend.summary.deemedDividend, 50_000_000, "의제배당 골든 사례 D1");
    assert.equal(dividend.meta.revision, revision, "의제배당 응답 코드 판");
    const history = await json("/api/activity?category=calc&calc=dividend&user=unknown_probe_user");
    const saved = history.items.find((e: any) => e.user?.name === name && e.outcome.status === "found");
    assert.ok(saved, "본인 계산 이력·주소의 사용자 변경 무시");
    const detail = await json("/api/activity?id=" + encodeURIComponent(saved.id));
    assert.equal(detail.original?.result.summary.deemedDividend, 50_000_000, "본인 계산 당시 원본");
    assert.equal("review" in detail, false, "본인 내역에 관리자 내부 메모 제외");
    for (const p of ["/history", "/assets/activity-ui.js", "/assets/activity.css"]) assert.equal((await request(p)).status, 200, p);
    dividendQuery.set("basisReview", "bonus");
    const special = await json("/api/calc/dividend?" + dividendQuery);
    assert.equal(special.reason, "unsupported_case", "의제배당 취득가액 특례 계산 보류");
    assert.equal(special.summary, undefined);
    const averageQuery=new URLSearchParams(dividendQuery);averageQuery.set('basisReview','ordinary');averageQuery.set('basisMethod','average');averageQuery.set('specialFactsConfirmed','1');averageQuery.set('cash','5400000');averageQuery.set('affectedShares','300');averageQuery.delete('taxBasis');
    averageQuery.set('acquisitionLots',JSON.stringify([{date:'2023-01-10',shares:2000,amount:20000000},{date:'2024-06-20',shares:1000,amount:20000000}]));
    const average=await json('/api/calc/dividend?'+averageQuery);assert.equal(average.summary.deemedDividend,1400000,'개인 총평균 E1');assert.equal(average.summary.taxBasis,4000000);
    const capitalQuery=new URLSearchParams({shareholder:'corporate',event:'capitalization',incomeDate:'2025-07-01',domesticIssuer:'1',factsConfirmed:'1',specialFactsConfirmed:'1',corporateKind:'ordinary',capitalizationType:'reserve',capitalSource:'earnings',shareKind:'par',receivedShares:'1000',parValue:'5000'});
    const capital=await json('/api/calc/dividend?'+capitalQuery);assert.equal(capital.summary.deemedDividend,5000000,'이익잉여금 자본전입 E4');assert.equal(capital.summary.taxBasis,null);assert.equal(capital.meta.revision,revision);
    for(const query of [averageQuery,capitalQuery]){query.set('withholdingTreatment','standard');query.set('withholdingSettlement','single');query.set('withholdingConfirmed','1');}
    const withholding=await json('/api/calc/dividend?'+averageQuery);assert.equal(withholding.withholding.status,'found','개인 원천징수 완료');assert.equal(withholding.withholding.incomeTax,196000,'개인 원천징수 국세');assert.equal(withholding.withholding.localTax,19600,'개인 원천징수 지방세');
    const corpWithholding=await json('/api/calc/dividend?'+capitalQuery);assert.equal(corpWithholding.withholding.status,'not_subject','법인 의제배당 원천징수 비대상');assert.equal(corpWithholding.withholding.total,0);
    averageQuery.set('withholdingSettlement','prior');const held=await json('/api/calc/dividend?'+averageQuery);assert.equal(held.summary.deemedDividend,1400000);assert.equal(held.withholding.status,'not_available','기징수 원천징수 보류');assert.equal(held.withholding.total,undefined);
    capitalQuery.set('capitalSource','mixed');assert.equal((await json('/api/calc/dividend?'+capitalQuery)).reason,'unsupported_case','혼합 재원 보류');
    const batchRow={code:'S001',shareholder:'individual',basisReview:'ordinary',cash:123456,propertyValue:0,taxBasis:0,withholdingTreatment:'standard',withholdingSettlement:'single',withholdingConfirmed:true};
    const batchInput={shared:{event:'redemption',incomeDate:'2025-07-01',domesticIssuer:true,factsConfirmed:true,uniqueShareholdersConfirmed:true},rows:[batchRow,{...batchRow,code:'S002'}]};
    const historyRows=[{date:'2023-07-10',kind:'purchase',shares:10000,amount:160000000},{date:'2024-01-25',kind:'earnings_bonus',shares:3000},{date:'2024-08-10',kind:'premium_bonus',shares:7000}];
    const historyQuery=new URLSearchParams({shareholder:'corporate',event:'redemption',incomeDate:'2026-07-01',domesticIssuer:'1',basisReview:'bonus',basisMethod:'history',factsConfirmed:'1',specialFactsConfirmed:'1',corporateKind:'ordinary',valuationMethod:'total_average',shareKind:'par',parValue:'5000',cash:'90000000',propertyValue:'0',affectedShares:'8000',shareHistory:JSON.stringify(historyRows)});
    const h2=await json('/api/calc/dividend?'+historyQuery);assert.equal(h2.summary.deemedDividend,76538462,'무상주 감자 H2');assert.equal(h2.history.allocationShares.rounded,13000);
    historyQuery.set('shareHistory',JSON.stringify([...historyRows,{date:'2025-11-10',kind:'sale',shares:6000}]));historyQuery.set('bookGain','26000000');
    const h3=await json('/api/calc/dividend?'+historyQuery);assert.equal(h3.summary.deemedDividend,48269231,'무상주 감자 H3');assert.equal(h3.history.adjustment.amount.rounded,22269231,'무상주 주식 유보');assert.equal(h3.history.remainingBasis.rounded,80769231);assert.equal(h3.meta.revision,revision);
    assert.equal((await request('/assets/dividend-history.js')).status,200);
    const batchResponse=await request('/api/calc/dividend/batch',{method:'POST',headers:{'content-type':'application/json','x-sebeop-ui':'1'},body:JSON.stringify(batchInput)});assert.equal(batchResponse.status,200);
    const batch=await batchResponse.json();assert.equal(batch.summary.total,38000,'주주별 끝수 B2');assert.equal(batch.summary.heldCount,0);assert.equal(batch.historySaved,true);assert.equal(batch.meta.revision,revision);
    const csvResponse=await request('/api/calc/dividend/batch/export?id='+encodeURIComponent(batch.resultId)+'&format=csv');assert.equal(csvResponse.status,200);const csv=await csvResponse.text();assert.ok(csv.includes('"38000"')&&csv.includes(batch.resultId),'주주별 명세서 원본');
    assert.equal((await request('/assets/dividend-batch.js')).status,200);
    const bad = await json("/api/calc/cgt?asset=land&transferDate=2024-07-01&acquisitionDate=2014-07-01&transferPrice=1000000000&acquisitionPrice=500000000&oneHouse=maybe");
    assert.equal(bad.reason, "invalid_input", "알 수 없는 판단 입력 거부");
    const acq = await json("/api/calc/acq?acquisitionDate=2025-08-01&cause=purchase&property=house&value=500000000&exclusiveArea=84&houseCount=2&standardValue=300000000");
    assert.equal(acq.reason, "invalid_input", "중과 판단 누락 거부");
    console.log("[반영 후 검사] 로그인·권한·조문 검색·증여세·의제배당·본인 이력·원본·입력 누락·코드 판 통과");
  } finally {
    if (created) {
      await removeUser(dir, name);
      assert.ok(!listUsers(dir).some(u => u.name === name), "배포 검사 계정 제거");
    }
  }
}
if (import.meta.main) {
  const revision = readFileSync(path.resolve(import.meta.dirname, "../REVISION"), "utf8").trim();
  probeService(`http://127.0.0.1:${process.env.PORT ?? 8080}`, DATA_DIR, revision).catch(e => { console.error(`[반영 후 검사 실패] ${(e as Error).message}`); process.exitCode = 1; });
}
