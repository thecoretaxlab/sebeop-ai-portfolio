import assert from 'node:assert/strict';
import {spawn, type ChildProcess} from 'node:child_process';
import {mkdtemp, mkdir, readFile, writeFile, copyFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createServer} from 'node:net';
import {request as httpRequest} from 'node:http';
import {test} from 'node:test';
import {DATA_DIR} from '../src/corpus/paths.ts';
import {addUser} from '../src/web/auth.ts';
import {registerPayment,acceptBilling,BILLING_POLICY} from '../src/billing/wallet.ts';
import {CALC_VERSION} from '../src/answer/config.ts';

test('실제 HTTP 의제배당: 로그인·계산·기록 원본·일반 이용자 관리자 차단',async()=>{
  const root=path.resolve(import.meta.dirname,'..'), dir=await mkdtemp(path.join(tmpdir(),'sebeop-dividend-http-'));
  let child:ChildProcess|undefined;
  try {
    const all=JSON.parse(await readFile(path.join(DATA_DIR,'eflaw/manifest.json'),'utf8'));
    const laws=['소득세법','소득세법 시행령','법인세법','법인세법 시행령','지방세법','지방세기본법','국고금 관리법','국고금 관리법 시행령'];
    const selected=all.filter((v:any)=>laws.includes(v.name)&&v.effectiveDate>='20200101');assert.ok(selected.length>0);
    await mkdir(path.join(dir,'eflaw'),{recursive:true});await writeFile(path.join(dir,'eflaw/manifest.json'),JSON.stringify(selected));
    for(const v of selected){const target=path.join(dir,'eflaw',v.file);await mkdir(path.dirname(target),{recursive:true});await copyFile(path.join(DATA_DIR,'eflaw',v.file),target);}
    const password='fictional-dividend-test';await addUser(dir,'test_owner',password,'admin');await addUser(dir,'test_staff',password,'staff');
    const port=await new Promise<number>(resolve=>{const s=createServer();s.listen(0,'127.0.0.1',()=>{const port=(s.address() as {port:number}).port;s.close(()=>resolve(port));});});
    child=spawn(process.execPath,['src/web/server.ts','--no-update'],{cwd:root,env:{...process.env,LAW_DATA_DIR:dir,PORT:String(port),AUTH:'on',EVENTS:'on',ANTHROPIC_API_KEY:'',SEMANTIC:'off'},stdio:['ignore','pipe','pipe']});
    let log='';child.stdout!.on('data',v=>log+=v);child.stderr!.on('data',v=>log+=v);
    for(let i=0;i<150&&!log.includes('세법 검색 서버');i++){if(child.exitCode!==null)throw Error(log);await new Promise(r=>setTimeout(r,100));}assert.match(log,/세법 검색 서버/);
    const req=(p:string,cookie='',init:RequestInit={})=>fetch(`http://127.0.0.1:${port}`+p,{redirect:'manual',signal:AbortSignal.timeout(15000),...init,headers:{cookie,...init.headers}});
    const login=async(name:string)=>{const r=await req('/login','',{method:'POST',body:new URLSearchParams({name,password})});assert.equal(r.status,302);return r.headers.get('set-cookie')!.split(';')[0];};
    assert.equal((await req('/api/calc/dividend')).status,401);const staff=await login('test_staff'),owner=await login('test_owner');
    const loggedAsset=await req('/assets/activity-ui.js',staff);assert.equal(loggedAsset.status,200);assert.match(loggedAsset.headers.get('content-type')!,/javascript/);assert.match(await loggedAsset.text(),/withholdingView/);
    assert.notEqual((await req('/assets/activity-ui.js')).status,200,'로그인 모드의 표시 코드도 기존 로그인 검사 적용');
    const qs='/api/calc/dividend?shareholder=individual&event=redemption&incomeDate=2025-07-01&domesticIssuer=1&basisReview=ordinary&factsConfirmed=1&cash=150000000&propertyValue=0&taxBasis=100000000';
    const response=await req(qs,staff);assert.equal(response.status,200);const r=await response.json();assert.equal(r.status,'found');assert.equal(r.summary.deemedDividend,50_000_000);assert.equal(r.historySaved,true);assert.ok(r.meta.inputHash);assert.ok(r.resultId);
    assert.equal((await req('/api/admin/activity?id='+r.resultId,staff)).status,403);
    const detail=await (await req('/api/admin/activity?id='+r.resultId,owner)).json();assert.equal(detail.event.payload.calc,'dividend');assert.equal(detail.event.payload.summary.deemedDividend,50_000_000);assert.equal(detail.original.result.summary.deemedDividend,50_000_000);assert.equal(detail.original.input.taxBasis,100_000_000);
    assert.equal(r.withholding.status,'not_requested','과거 주소에 원천징수를 자동 추가하지 않음');
    const wq=qs+'&withholdingTreatment=standard&withholdingSettlement=single&withholdingConfirmed=1';
    const wr=await(await req(wq,staff)).json();assert.equal(wr.withholding.status,'found');assert.equal(wr.withholding.incomeTax,7_000_000);assert.equal(wr.withholding.localTax,700_000);assert.equal(wr.withholding.withholdingDate,'2025-07-01');
    for(const [endpoint,cookie] of [['/api/activity',staff],['/api/admin/activity',owner]]){const saved=await(await req(endpoint+'?id='+wr.resultId,cookie)).json();assert.equal(saved.original.result.withholding.total,7_700_000);assert.equal(saved.original.input.withholdingSettlement,'single');assert.ok(saved.original.result.withholding.cites.length>0);}
    assert.equal((await req('/api/activity?id='+wr.resultId,owner)).status,404);
    const corpW=await(await req(wq.replace('shareholder=individual','shareholder=corporate'),staff)).json();assert.equal(corpW.withholding.status,'not_subject');assert.equal(corpW.withholding.total,0);
    const hold=await(await req(wq.replace('withholdingSettlement=single','withholdingSettlement=prior'),staff)).json();assert.equal(hold.summary.deemedDividend,50_000_000);assert.equal(hold.withholding.status,'not_available');assert.equal('total' in hold.withholding,false);
    const heldSaved=await(await req('/api/activity?id='+hold.resultId,staff)).json();assert.equal(heldSaved.original.result.withholding.status,'not_available');assert.equal('total' in heldSaved.original.result.withholding,false);
    const blocked=await (await req(qs.replace('basisReview=ordinary','basisReview=bonus'),staff)).json();assert.equal(blocked.reason,'unsupported_case');assert.equal(blocked.summary,undefined);
    const average=new URLSearchParams(qs.split('?')[1]);average.set('basisMethod','average');average.set('specialFactsConfirmed','1');average.set('cash','5400000');average.set('affectedShares','300');average.delete('taxBasis');
    average.set('acquisitionLots',JSON.stringify([{date:'2023-01-10',shares:2000,amount:20000000},{date:'2024-06-20',shares:1000,amount:20000000}]));
    const avg=await (await req('/api/calc/dividend?'+average,staff)).json();assert.equal(avg.status,'found');assert.equal(avg.summary.taxBasis,4000000);assert.equal(avg.summary.deemedDividend,1400000);
    const own=await (await req('/api/activity?id='+avg.resultId,staff)).json();assert.equal(own.original.input.acquisitionLots.length,2);assert.equal(own.original.result.sources[0].title.includes('711'),true);assert.equal(own.original.result.checklist.length,2);
    assert.equal((await req('/api/activity?id='+avg.resultId,owner)).status,404,'다른 사용자의 본인 이력 경로로는 조회 불가');
    average.set('acquisitionLots','{broken');const bad=await(await req('/api/calc/dividend?'+average,staff)).json();assert.equal(bad.reason,'invalid_input');assert.equal(bad.summary,undefined);
    const ledger=[{date:'2023-07-10',kind:'purchase',shares:10000,amount:160000000},{date:'2024-01-25',kind:'earnings_bonus',shares:3000},{date:'2024-08-10',kind:'premium_bonus',shares:7000},{date:'2025-11-10',kind:'sale',shares:6000}];
    const hq=new URLSearchParams({shareholder:'corporate',event:'redemption',incomeDate:'2026-07-01',domesticIssuer:'1',basisReview:'bonus',basisMethod:'history',factsConfirmed:'1',specialFactsConfirmed:'1',shareKind:'par',parValue:'5000',corporateKind:'ordinary',valuationMethod:'total_average',cash:'90000000',propertyValue:'0',affectedShares:'8000',bookGain:'26000000',shareHistory:JSON.stringify(ledger)});
    const hr=await(await req('/api/calc/dividend?'+hq,staff)).json();assert.equal(hr.summary.deemedDividend,48269231);assert.equal(hr.history.adjustment.amount.rounded,22269231);assert.equal(hr.history.deemedDividend.denominator,'13');
    for(const [endpoint,cookie] of [['/api/activity',staff],['/api/admin/activity',owner]]){const saved=await(await req(endpoint+'?id='+hr.resultId,cookie)).json();assert.equal(saved.original.input.shareHistory.length,4);assert.equal(saved.original.result.history.adjustment.account,'주식');assert.equal(saved.original.result.history.remainingBasis.rounded,80769231);}
    assert.equal((await req('/api/activity?id='+hr.resultId,owner)).status,404);assert.equal((await req('/assets/dividend-history.js',staff)).status,200);assert.notEqual((await req('/assets/dividend-history.js')).status,200);
    const cap=new URLSearchParams({shareholder:'corporate',event:'capitalization',incomeDate:'2025-07-01',domesticIssuer:'1',factsConfirmed:'1',specialFactsConfirmed:'1',corporateKind:'ordinary',capitalizationType:'reserve',capitalSource:'earnings',shareKind:'no_par',capitalTransferred:'100000000',totalNewShares:'20000',receivedShares:'2000'});
    const capResult=await(await req('/api/calc/dividend?'+cap,staff)).json();assert.equal(capResult.summary.deemedDividend,10000000);assert.equal(capResult.summary.taxBasis,null);assert.equal(capResult.meta.calcVersion,CALC_VERSION);
    const capSaved=await(await req('/api/admin/activity?id='+capResult.resultId,owner)).json();assert.equal(capSaved.event.payload.summary.taxBasis,null);assert.equal(capSaved.original.input.capitalTransferred,100000000);assert.equal(capSaved.original.result.summary.deemedDividend,10000000);
    // 주주별 한 건 기록·당시 원본 출력·다른 사용자 차단. 실제 고객 자료 없음.
    await addUser(dir,'test_other',password,'staff');const other=await login('test_other');
    const row={code:'S001',shareholder:'individual',basisReview:'ordinary',cash:123456,propertyValue:0,taxBasis:0,withholdingTreatment:'standard',withholdingSettlement:'single',withholdingConfirmed:true};
    const batch={shared:{event:'redemption',incomeDate:'2025-07-01',domesticIssuer:true,factsConfirmed:true,uniqueShareholdersConfirmed:true},rows:[row,{...row,code:'S002'}]};
    const post=(body:unknown,headers:Record<string,string>={'content-type':'application/json','x-sebeop-ui':'1'})=>req('/api/calc/dividend/batch',staff,{method:'POST',headers,body:typeof body==='string'?body:JSON.stringify(body)});
    assert.equal((await req('/api/calc/dividend/batch',staff)).status,405);assert.equal((await post(batch,{'content-type':'application/json'})).status,403);
    assert.equal((await post(batch,{'content-type':'text/plain','x-sebeop-ui':'1'})).status,415);assert.equal((await post('{bad')).status,400);assert.equal((await post(' '.repeat(50001))).status,413);
    assert.equal((await post({...batch,rows:[row,row]})).status,400);
    const b=await(await post(batch)).json();assert.equal(b.status,'found');assert.equal(b.summary.total,38000);assert.equal(b.historySaved,true);assert.ok(b.resultId);
    const savedBatch=await(await req('/api/activity?id='+b.resultId,staff)).json();assert.equal(savedBatch.event.payload.summary.participantCount,2);assert.equal(savedBatch.original.input.rows.length,2);assert.equal(savedBatch.original.result.summary.total,38000);
    const exportUrl='/api/calc/dividend/batch/export?id='+b.resultId;
    assert.equal((await req(exportUrl+'&format=csv')).status,401);assert.equal((await req(exportUrl+'&format=csv',other)).status,404);
    for(const cookie of [staff,owner]){const exp=await req(exportUrl+'&format=csv',cookie);assert.equal(exp.status,200);assert.match(exp.headers.get('content-disposition')!,/attachment/);const csv=await exp.text();assert.ok(csv.includes('"38000"'));assert.ok(csv.includes(b.resultId));assert.ok(csv.includes(CALC_VERSION));}
    const print=await req(exportUrl+'&format=html',staff);assert.equal(print.status,200);assert.match(await print.text(),/38,000/);
    assert.equal((await req(exportUrl+'&format=xlsx',staff)).status,400);assert.equal((await req(exportUrl+'&format=csv',staff,{method:'POST'})).status,405);
    assert.equal((await req('/api/calc/dividend/batch/export?id='+wr.resultId+'&format=csv',staff)).status,404,'단건 계산 원본은 일괄 명세서로 변환하지 않음');
    const partial=await(await post({...batch,rows:[row,{...row,code:'S002',withholdingSettlement:'prior'}]})).json();assert.equal(partial.summary.total,null);assert.equal(partial.partial.total,19000);
    const partialSaved=await(await req('/api/activity?id='+partial.resultId,staff)).json();assert.equal(partialSaved.event.outcome.reason,'partial');
    assert.match(await(await req('/api/calc/dividend/batch/export?id='+partial.resultId+'&format=csv',staff)).text(),/미확정/);
    assert.match(await(await req(exportUrl+'&format=csv',staff)).text(),/"38000"/,'다음 계산 후에도 과거 원본을 출력');
    assert.equal((await req('/assets/dividend-batch.js',staff)).status,200);assert.notEqual((await req('/assets/dividend-batch.js')).status,200);
    cap.set('corporateKind','investment');const capBlocked=await(await req('/api/calc/dividend?'+cap,staff)).json();assert.equal(capBlocked.reason,'unsupported_case');assert.equal(capBlocked.summary,undefined);
    await registerPayment(dir,'test_owner',{name:'test_staff',amount:BILLING_POLICY.monthlyKrw,policyVersion:BILLING_POLICY.version,reference:'fictional-expired',month:true,key:'fictional-expired-membership'},new Date('2025-01-01T00:00:00Z'));
    await acceptBilling(dir,'test_staff',BILLING_POLICY.version);
    assert.equal((await post(batch)).status,402,'이용기간이 끝나면 새 일괄 계산 차단');
    assert.equal((await req(exportUrl+'&format=csv',staff)).status,200,'기간 종료 후에도 본인의 당시 계산명세서는 열람');
    // 로그인 없는 사무실 모드도 같은 표시 코드를 읽되, 계정 이력에는 접근하지 못한다.
    const closed=new Promise(r=>child!.once('close',r));child.kill();await closed;
    log='';child=spawn(process.execPath,['src/web/server.ts','--no-update'],{cwd:root,env:{...process.env,LAW_DATA_DIR:dir,PORT:String(port),AUTH:'off',EVENTS:'off',ANTHROPIC_API_KEY:'',SEMANTIC:'off'},stdio:['ignore','pipe','pipe']});
    child.stdout!.on('data',v=>log+=v);child.stderr!.on('data',v=>log+=v);
    for(let i=0;i<150&&!log.includes('세법 검색 서버');i++){if(child.exitCode!==null)throw Error(log);await new Promise(r=>setTimeout(r,100));}assert.match(log,/세법 검색 서버/);
    const localAsset=await req('/assets/activity-ui.js');assert.equal(localAsset.status,200);assert.match(localAsset.headers.get('content-type')!,/javascript/);assert.match(await localAsset.text(),/withholdingView/);
    assert.equal((await req('/assets/dividend-batch.js')).status,200);
    assert.equal((await req('/assets/dividend-history.js')).status,200);
    // fetch는 Host를 자체 작성하므로 원시 HTTP로 실제 바꿔친 호스트를 보낸다.
    const wrongHost=(pathname:string,method='GET')=>new Promise<number>((resolve,reject)=>{const r=httpRequest({hostname:'127.0.0.1',port,path:pathname,method,headers:{host:'attacker.example','content-type':'application/json','x-sebeop-ui':'1'}},res=>{res.resume();resolve(res.statusCode!);});r.on('error',reject);r.end(method==='POST'?JSON.stringify(batch):undefined);});
    assert.equal(await wrongHost('/api/calc/dividend/batch/export?id='+b.resultId+'&format=html'),403);
    assert.equal(await wrongHost('/api/calc/dividend/batch','POST'),403);
    assert.equal((await req('/assets/activity-ui.js','',{method:'POST'})).status,405);
    assert.match(await(await req('/')).text(),/src="\/assets\/activity-ui.js"/);
    assert.equal((await req('/api/activity')).status,403);assert.equal((await req('/api/admin/activity')).status,403);
  } finally {
    if(child&&child.exitCode===null){const done=new Promise(r=>child!.once('close',r));child.kill();await done;}
    await rm(dir,{recursive:true,force:true});
  }
});
