import { BILLING_POLICY, BILLING_NOTICE } from '../src/billing/wallet.ts';
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { probeService } from "../scripts/deploy-smoke.ts";
import { listUsers, addUser } from "../src/web/auth.ts";

for (const fail of ["", "gift", "dividend", "average", "capital", "mixed", "withholding", "corporate_wh", "prior_wh", "batch", "statement", "history2", "history3", "history_adjustment"]) test(`배포 HTTP 검사 ${fail ? fail + " 결과 불일치 거부" : "성공"} 후 임시 계정 제거·기존 계정 보존`, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "deploy-smoke-"));
  await addUser(dir, "existing_owner", "fictional-test-password", "admin");
  const before = listUsers(dir);
  let name = "";
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://localhost"), p = url.pathname, q = url.searchParams;
    if (p === "/login") { name = listUsers(dir).find(u => u.name.startsWith("deploy_probe_"))!.name; res.writeHead(302, { "set-cookie": "probe=yes" }); return res.end(); }
    if (!req.headers.cookie) { res.writeHead(401); return res.end(); }
    if (p === "/api/admin/users" || p === '/api/admin/billing') { res.writeHead(403); return res.end(); }
    if (p === '/api/billing') return res.end(JSON.stringify({mode:'internal',balance:0,items:[],policy:BILLING_POLICY,notice:BILLING_NOTICE}));
    if (p === "/api/activity") return res.end(JSON.stringify(new URL(req.url!, "http://localhost").searchParams.has("id") ? {original:{result:{summary:{deemedDividend:50_000_000}}}} : {items:[{id:'20261013-120000-aaaaaa',user:{name},outcome:{status:'found'}}]}));
    res.setHeader("content-type", "application/json");
    if(p==='/api/calc/dividend/batch')return res.end(JSON.stringify({summary:{total:fail==='batch'?38010:38000,heldCount:0},historySaved:true,resultId:'batch-original',meta:{revision:'abc1234'}}));
    if(p==='/api/calc/dividend/batch/export')return res.end(fail==='statement'?'missing':'"38000","batch-original"');
    if (p === '/api/calc/dividend') {
      const found = (deemedDividend: number, taxBasis: number | null) => ({status:'found',summary:{deemedDividend,taxBasis},meta:{revision:'abc1234'}});
      if(q.get('basisMethod')==='history'){
        const third=q.has('bookGain');return res.end(JSON.stringify({...found(third?(fail==='history3'?1:48269231):(fail==='history2'?1:76538462),0),history:{allocationShares:{rounded:13000},adjustment:{amount:{rounded:fail==='history_adjustment'?1:22269231}},remainingBasis:{rounded:80769231}}}));
      }
      const result = q.get('basisReview') === 'bonus' ? {reason:'unsupported_case'}
        : q.get('capitalSource') === 'mixed' ? (fail === 'mixed' ? found(5_000_000,null) : {reason:'unsupported_case'})
        : q.get('event') === 'capitalization' ? found(fail === 'capital' ? 1 : 5_000_000,null)
        : q.get('basisMethod') === 'average' ? found(fail === 'average' ? 1 : 1_400_000,4_000_000)
        : found(fail === 'dividend' ? 1 : 50_000_000,100_000_000);
      if(q.get('withholdingTreatment')==='standard'&&'summary' in result){
        const withholding=q.get('withholdingSettlement')==='prior' ? (fail==='prior_wh'?{status:'found',total:0}:{status:'not_available'})
          : q.get('shareholder')==='corporate'?{status:fail==='corporate_wh'?'found':'not_subject',total:0}
          : {status:'found',incomeTax:fail==='withholding'?1:196000,localTax:19600};
        return res.end(JSON.stringify({...result,withholding}));
      }
      return res.end(JSON.stringify(result));
    }
    res.end(JSON.stringify(p === "/api/status" ? { today: "2026-10-13", user: name } : p === "/api/search" ? { type: "article", article: { status: "found" } } : p === "/api/calc/gift" ? { status: "found", summary: { payable: fail === "gift" ? 1 : 38_800_000 }, meta: { revision: "abc1234" } } : { reason: "invalid_input" }));
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const expected: Record<string, RegExp> = {gift:/증여세 골든/,dividend:/의제배당 골든/,average:/개인 총평균 E1/,capital:/이익잉여금 자본전입 E4/,mixed:/혼합 재원 보류/,withholding:/개인 원천징수 국세/,corporate_wh:/법인 의제배당 원천징수 비대상/,prior_wh:/기징수 원천징수 보류/,batch:/주주별 끝수 B2/,statement:/주주별 명세서 원본/,history2:/무상주 감자 H2/,history3:/무상주 감자 H3/,history_adjustment:/무상주 주식 유보/};
    if (fail) await assert.rejects(probeService(base, dir, "abc1234"), expected[fail]);
    else await probeService(base, dir, "abc1234");
    assert.deepEqual(listUsers(dir), before);
  } finally { await new Promise<void>(r => server.close(() => r())); await rm(dir, { recursive: true, force: true }); }
});
test("배포 검사는 외부 주소로 계정 정보를 보내지 않는다", async () => {
  await assert.rejects(probeService("https://example.com", "/unused", "abc1234"), /서버 내부/);
});
