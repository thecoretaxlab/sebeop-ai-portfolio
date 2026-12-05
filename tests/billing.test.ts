import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { randomUUID, generateKeyPairSync } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { AccountError, addUser, manageUser } from '../src/web/auth.ts';
import { BILLING_POLICY, registerPayment, registerRefund, billingStatus, billingHistory, billingCsv, requireMembership, acceptBilling, nextMonth, reserve, settle, releaseInterrupted, settlePending, pendingSettlements, ledgerCacheStats, prepaidAccounts } from '../src/billing/wallet.ts';
import { billingContext, meteredCall, chargeKrw } from '../src/billing/meter.ts';
import { costUsd } from '../src/ai/budget.ts';
// @ts-ignore standalone recovery tool
import { pack, restore } from '../scripts/backup.mjs';

async function fixture(amount=BILLING_POLICY.monthlyKrw+20000){const dir=mkdtempSync(path.join(tmpdir(),'sebeop-billing-'));for(const [n,r] of [['owner','admin'],['payer','staff'],['other','staff']] as const)await addUser(dir,n,'fictional-test-password',r);const payment={name:'payer',amount,reference:'TEST-001',month:true,policyVersion:BILLING_POLICY.version,key:randomUUID()};await registerPayment(dir,'owner',payment);await acceptBilling(dir,'payer',BILLING_POLICY.version);return {dir,payment};}
test('입금 29,900원은 이용료 9,900원과 AI 20,000원, 중복 등록·다른 계정 재사용 거부',async()=>{
 const {dir,payment}=await fixture();const b=await billingStatus(dir,'payer');assert.equal(b.balance,20000);assert.ok(b.active);assert.ok(b.accepted);
 assert.equal((await registerPayment(dir,'owner',payment)).duplicate,true);
 assert.equal((await registerPayment(dir,'owner',{...payment,key:randomUUID()})).duplicate,true);
 await assert.rejects(registerPayment(dir,'owner',{...payment,name:'other'}),/이미/);
 await assert.rejects(registerPayment(dir,'other',{...payment,key:randomUUID(),reference:'TEST-002'}),/관리자/);
 assert.equal((await billingHistory(dir,'other')).items.length,0);
 assert.equal((await billingStatus(dir,'payer')).balance,20000);
});
test('이용료 부족·잘못된 금액·관리자 계정 등록은 부분 충전도 남기지 않는다',async()=>{
 const {dir,payment}=await fixture();
 await assert.rejects(registerPayment(dir,'owner',{...payment,name:'other',amount:4000,reference:'TEST-002',key:randomUUID()}),/입금액/);
 assert.equal((await billingStatus(dir,'other')).mode,'internal');
 for(const amount of [-1,0,0.5,Infinity,2000001])await assert.rejects(registerPayment(dir,'owner',{...payment,amount,reference:'TEST-X',key:randomUUID()}));
 await assert.rejects(registerPayment(dir,'owner',{...payment,name:'owner',reference:'TEST-Y',key:randomUUID()}),/관리자 계정/);
});
test('달 말·윤년·한국 시간 경계를 유지하며 선입금은 기존 기간 끝에 한 달 추가',async()=>{
 assert.equal(nextMonth('2026-01-30T15:30:00Z'),'2026-02-27T15:30:00.000Z');
 assert.equal(nextMonth('2028-01-30T15:30:00Z'),'2028-02-28T15:30:00.000Z');
 const {dir,payment}=await fixture();const old=(await billingStatus(dir,'payer')).paidThrough!;
 await registerPayment(dir,'owner',{...payment,amount:BILLING_POLICY.monthlyKrw,reference:'TEST-002',key:randomUUID()});
 assert.equal((await billingStatus(dir,'payer')).paidThrough,nextMonth(old));assert.equal((await billingStatus(dir,'payer')).balance,20000);
});
test('요금 안내 미확인·기간 만료는 새 이용을 막고 잔액 기록은 계속 읽는다',async()=>{
 const {dir,payment}=await fixture();await registerPayment(dir,'owner',{...payment,name:'other',reference:'TEST-OLD',key:randomUUID()},new Date('2025-01-01T00:00:00Z'));
 await assert.rejects(requireMembership(dir,'other'),/요금 안내/);await acceptBilling(dir,'other',BILLING_POLICY.version);
 await assert.rejects(requireMembership(dir,'other'),/기간/);assert.equal((await billingHistory(dir,'other')).balance,20000);
 await assert.rejects(acceptBilling(dir,'payer','outdated'));
});
test('동시 요청은 같은 잔액을 중복 예약하지 않으며 예약액 이상 청구는 운영자가 부담',async()=>{
 const {dir}=await fixture(BILLING_POLICY.monthlyKrw+1000);const meta={model:'fake',ref:'fixture',kind:'question'};
 const results=await Promise.allSettled([reserve(dir,'payer',700,meta),reserve(dir,'payer',700,meta)]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);const h=(results.find(r=>r.status==='fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof reserve>>>).value;
 assert.equal((await billingStatus(dir,'payer')).available,300);
 await assert.rejects(releaseInterrupted(dir,'owner',h.id),/현재/);
 await settle(dir,h,900);await settle(dir,h,900);
 const b=await billingHistory(dir,'payer');assert.equal(b.balance,300);assert.equal(b.reserved,0);assert.equal(b.items.filter(e=>e.kind==='ai').length,1);assert.equal(b.items[0].details?.operatorAbsorbed,200);
});
test('환불 이체 기록은 사용 가능 잔액 이내이며 중복 환불을 차감하지 않는다',async()=>{
 const {dir}=await fixture();const h=await reserve(dir,'payer',1000,{model:'fake',ref:'x',kind:'question'});
 await assert.rejects(registerRefund(dir,'owner',{name:'payer',amount:19500,reference:'R1',key:randomUUID()}),/잔액/);
 const refund={name:'payer',amount:5000,reference:'R2',key:randomUUID()};await registerRefund(dir,'owner',refund);await registerRefund(dir,'owner',refund);
 assert.equal((await billingStatus(dir,'payer')).balance,15000);await settle(dir,h,0);assert.equal((await billingStatus(dir,'payer')).reserved,0);
 await manageUser(dir,'owner','payer','disable');
 await registerRefund(dir,'owner',{name:'payer',amount:15000,reference:'R3',key:randomUUID()});
 assert.equal((await billingStatus(dir,'payer')).balance,0);
});
test('원가 계산은 Fable·Sonnet 캐시 할인과 1시간 쓰기를 구분한다',()=>{
 assert.equal(costUsd('claude-fable-5-1',{input_tokens:0,output_tokens:0,cache_read_input_tokens:1000000}),0.25);
 assert.equal(costUsd('claude-sonnet-5-5',{input_tokens:0,output_tokens:0,cache_read_input_tokens:1000000}),0.1);
 assert.equal(costUsd('claude-opus-5',{input_tokens:0,output_tokens:0,cache_read_input_tokens:1000000}),0.5);
 assert.equal(chargeKrw(costUsd('claude-fable-5-1',{input_tokens:0,output_tokens:0,cache_read_input_tokens:1})),1);
 assert.equal(costUsd('claude-sonnet-5-5',{input_tokens:0,output_tokens:0,cache_creation_input_tokens:2000000,cache_creation:{ephemeral_5m_input_tokens:1000000,ephemeral_1h_input_tokens:1000000}}),6.5);
});
test('모의 API 확정 사용량만 1.5배 정산하고 실패·입력량 미확인·잔액 부족은 유료 호출 차단',async()=>{
 const {dir}=await fixture(BILLING_POLICY.monthlyKrw+1000);let sent=0;
 const run=()=>meteredCall({model:'claude-sonnet-5-5',maxTokens:1000,count:async()=>1000,run:async()=>{sent++;return {model:'claude-sonnet-5-5',usage:{input_tokens:1000,output_tokens:1000,iterations:[{type:'message',model:'claude-sonnet-5-5',input_tokens:1000,output_tokens:1000}]},id:'mock'};}});
 await billingContext({dir,user:'payer',ref:'Q1',kind:'question'},run);
 assert.equal((await billingStatus(dir,'payer')).balance,974); // ($0.002 + $0.010) × 1400 × 1.5 = 25.2 → 26
 await assert.rejects(billingContext({dir,user:'payer',ref:'Q2',kind:'summary'},()=>meteredCall({model:'claude-sonnet-5-5',maxTokens:100,count:async()=>{throw Error('count fail');},run:async()=>{sent++;throw Error('must not send');}})),/입력량/);
 await assert.rejects(billingContext({dir,user:'payer',ref:'Q3',kind:'summary'},()=>meteredCall({model:'claude-sonnet-5-5',maxTokens:100,count:async()=>100,run:async()=>{sent++;throw Error('disconnect');}})),/disconnect/);
 assert.equal((await billingStatus(dir,'payer')).balance,974);assert.equal((await billingStatus(dir,'payer')).reserved,0);
 await assert.rejects(billingContext({dir,user:'payer',ref:'Q4',kind:'question'},()=>meteredCall({model:'claude-fable-5-1',maxTokens:64000,count:async()=>1000,run:async()=>{sent++;throw Error('must not send');}})),/잔액/);
 assert.equal(sent,2);
});
test('손상된 장부는 잔액 0이나 내부 계정으로 처리하지 않고 차단한다',async()=>{
 const {dir}=await fixture();const db=new DatabaseSync(path.join(dir,'billing','ledger.sqlite'));db.prepare('UPDATE wallet_state SET json=? WHERE id=1').run('{broken');db.close();
 await assert.rejects(billingStatus(dir,'payer'),/장부/);await assert.rejects(requireMembership(dir,'payer'),/장부/);
});
test('장부 행 유실도 내부 이용으로 돌아가지 않는다',async()=>{
 const {dir}=await fixture();const db=new DatabaseSync(path.join(dir,'billing','ledger.sqlite'));db.exec('DELETE FROM wallet_state');db.close();
 await assert.rejects(billingStatus(dir,'payer'),/장부/);
});
test('서로 다른 프로세스에서도 예약은 원자적이며 실행 중 예약은 해제할 수 없다',async t=>{
 const {dir}=await fixture(BILLING_POLICY.monthlyKrw+1000);
 const source=`import {reserve} from ${JSON.stringify(new URL('../src/billing/wallet.ts',import.meta.url).href)};
 process.on('message',()=>process.exit(0));
 try { const hold=await reserve(process.argv[1],'payer',700,{model:'fake',ref:'cross-process',kind:'question'});process.send({hold}); }
 catch(e){process.send({error:e.message});}`;
 const workers=[0,1].map(()=>spawn(process.execPath,['--input-type=module','-e',source,dir],{stdio:['ignore','ignore','pipe','ipc']}));
 t.after(()=>workers.forEach(w=>w.kill()));
 const results=await Promise.all(workers.map(async w=>{let errors='';w.stderr!.on('data',b=>errors+=b);const [result]=await once(w,'message',{signal:AbortSignal.timeout(15000)});return result as {hold?:{id:string};error?:string};}));
 assert.equal(results.filter(r=>r.hold).length,1);assert.match(results.find(r=>r.error)!.error!,/잔액/);
 const id=results.find(r=>r.hold)!.hold!.id;
 assert.equal((await billingHistory(dir,'payer')).holds[0].releasable,false);
 await assert.rejects(releaseInterrupted(dir,'owner',id),/현재/);
 await Promise.all(workers.map(async w=>{const done=once(w,'exit');w.send('exit');await done;}));
 assert.equal((await billingStatus(dir,'payer')).reserved,700);
 assert.equal((await billingHistory(dir,'payer')).holds[0].releasable,true);
 await releaseInterrupted(dir,'owner',id);await releaseInterrupted(dir,'owner',id);
 const b=await billingStatus(dir,'payer');assert.equal(b.reserved,0);assert.equal(b.balance,1000);
});
test('암호화 백업에서 충전·확정 차감·처리 중 예약을 함께 복원한다',async()=>{
 const {dir}=await fixture();const meta={model:'fake',ref:'backup',kind:'question'};
 const used=await reserve(dir,'payer',1000,meta);await settle(dir,used,123);await reserve(dir,'payer',500,meta);
 const dest=mkdtempSync(path.join(tmpdir(),'sebeop-billing-restore-'));
 const keys=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
 writeFileSync(path.join(dest,'public.pem'),keys.publicKey);writeFileSync(path.join(dest,'private.pem'),keys.privateKey);
 await pack(dir,path.join(dest,'test.sbk'),path.join(dest,'public.pem'),'daily');
 const restored=path.join(dest,'restored');assert.equal((await restore(path.join(dest,'test.sbk'),path.join(dest,'private.pem'),restored)).verified,true);
 const b=await billingStatus(restored,'payer');assert.equal(b.balance,19877);assert.equal(b.reserved,500);assert.equal(b.available,19377);
 assert.deepEqual((await billingHistory(restored,'payer')).items,(await billingHistory(dir,'payer')).items);
});
test('다른 응답 모델·불일치 캐시·확인하지 못한 추가 호출 사용량은 추정 청구하지 않는다',async()=>{
 const {dir}=await fixture();
 for(const result of [
  {model:'unknown-model',usage:{input_tokens:1000,output_tokens:1000}},
  {model:'claude-sonnet-5-5',usage:{input_tokens:1000,output_tokens:1000,cache_creation_input_tokens:5,cache_creation:{ephemeral_5m_input_tokens:3,ephemeral_1h_input_tokens:1}}},
  {model:'claude-sonnet-5-5',usage:{input_tokens:1000,output_tokens:1000,iterations:[{type:'fallback_message'}]}}
 ])await billingContext({dir,user:'payer',ref:'unconfirmed',kind:'summary'},()=>meteredCall({model:'claude-sonnet-5-5',maxTokens:1000,count:async()=>1000,run:async()=>result}));
 const b=await billingStatus(dir,'payer');assert.equal(b.balance,20000);assert.equal(b.reserved,0);
});

test('거래 후 잔액은 기록 순서대로 일치하며 100건 이후 조회에 신규 입금이 끼어도 누락·중복하지 않는다',async()=>{
 const {dir}=await fixture();
 for(let i=0;i<105;i++)await registerPayment(dir,'owner',{name:'payer',amount:1,month:false,reference:'PAGE-'+i,key:randomUUID()});
 const first=await billingHistory(dir,'payer');assert.equal(first.total,108);assert.equal(first.items.length,100);assert.ok(first.next);assert.equal(first.balance,20105);assert.equal(first.items[0].balanceAfter,first.balance);
 await registerPayment(dir,'owner',{name:'payer',amount:7,month:false,reference:'AFTER-PAGE',key:randomUUID()});
 const second=await billingHistory(dir,'payer',first.next!);assert.equal(second.items.length,8);assert.equal(second.next,null);assert.equal(second.balance,20112);
 const rows=[...first.items,...second.items].reverse();assert.equal(new Set(rows.map(e=>e.id)).size,108);let sum=0;
 for(const [i,e] of rows.entries()){sum+=e.amount;assert.equal(e.sequence,i+1);assert.equal(e.balanceAfter,sum);assert.equal(e.user,'payer');assert.ok(e.operator);}
 assert.equal(rows[0].balanceAfter,29900);assert.equal(rows[1].balanceAfter,20000);
 await assert.rejects(billingHistory(dir,'other',first.next!),/이전 거래/);
 assert.equal((await billingHistory(dir,'other')).total,0);
});
test('전체 CSV는 본인 기록·입출금·잔액·등록자를 보존하고 입력 문자열의 스프레드시트 수식을 막는다',async()=>{
 const {dir}=await fixture();
 await registerPayment(dir,'owner',{name:'other',amount:10,month:false,reference:'OTHER-ONLY',key:randomUUID()});
 await registerPayment(dir,'owner',{name:'payer',amount:20,month:false,reference:'=HYPERLINK("https://example.com")',key:randomUUID()},new Date('2026-10-13T00:00:00Z'));
 await registerRefund(dir,'owner',{name:'payer',amount:5,reference:'REFUND-TEST',key:randomUUID()});
 const csv=await billingCsv(dir,'payer');assert.equal(csv.charCodeAt(0),0xFEFF);assert.equal(csv.split('\r\n').length,7);
 assert.match(csv,/거래후잔액/);assert.match(csv,/"2026-10-13 09:00:00"/);assert.match(csv,/"'\=HYPERLINK\(""https:\/\/example.com""\)"/);
 assert.match(csv,/-5,20015,"owner"/);assert.ok(!csv.includes('OTHER-ONLY'));assert.ok(!csv.includes('"other"'));
 assert.equal((await billingStatus(dir,'payer')).balance,20015);
});

// ── 2026-10-17 교차 점검 결함 수정 회귀 검사 ──────────────────────────
const ledgerJson=(dir:string)=>{const db=new DatabaseSync(path.join(dir,'billing','ledger.sqlite'));try{return String(db.prepare('SELECT json FROM wallet_state WHERE id=1').get()!.json);}finally{db.close();}};
const setLedgerJson=(dir:string,json:string)=>{const db=new DatabaseSync(path.join(dir,'billing','ledger.sqlite'));try{db.prepare('UPDATE wallet_state SET json=? WHERE id=1').run(json);}finally{db.close();}};
test('가격 변경 뒤 구 장부·이용기간·AI 잔액을 보존하고 새 입금은 확인한 가격으로만 등록한다',async()=>{
 const {dir,payment}=await fixture();
 const oldVersion='2026-10-13.1';
 const state=JSON.parse(ledgerJson(dir));
 const [deposit,month,accept]=state.entries;
 deposit.amount=24900;
 month.amount=-4900;
 month.details.policy=oldVersion;
 accept.details.version=oldVersion;
 state.accounts.payer.accepted=oldVersion;
 setLedgerJson(dir,JSON.stringify(state));

 const before=await billingHistory(dir,'payer');
 assert.equal(before.active,true);
 assert.equal(before.accepted,false);
 assert.equal(before.balance,20000);
 assert.equal(before.policy.monthlyKrw,9900);
 assert.match(before.notice[0],/1개월 9,900원/);
 await assert.rejects(requireMembership(dir,'payer'),/요금 안내/);
 await assert.rejects(acceptBilling(dir,'payer',oldVersion),/최신/);
 // 구 화면의 전송이 성공한 뒤 다시 들어온 경우에는 당시 입금으로 응답한다.
 assert.equal((await registerPayment(dir,'owner',{...payment,amount:24900,policyVersion:undefined})).duplicate,true);
 const renewal={...payment,reference:'NEW-MONTH',key:randomUUID()};
 for(const policyVersion of [oldVersion,undefined]){
   await assert.rejects(registerPayment(dir,'owner',{...renewal,policyVersion}),/정책이 변경/);
 }
 // 기존 AI 잔액이 충분해도 적게 입금한 차액을 그 잔액에서 가져오지 않는다.
 await assert.rejects(registerPayment(dir,'owner',{...renewal,amount:4900}),/입금액이 월 이용료보다 적/);
 assert.deepEqual(await billingHistory(dir,'payer'),before);
 await acceptBilling(dir,'payer',BILLING_POLICY.version);
 const accepted=await requireMembership(dir,'payer');
 assert.equal(accepted.paidThrough,before.paidThrough);
 assert.equal(accepted.balance,20000);
 await registerPayment(dir,'owner',{...renewal,amount:9900});
 const after=await billingHistory(dir,'payer');
 assert.equal(after.items[0].amount,-9900);
 assert.equal(after.items[0].details?.policy,BILLING_POLICY.version);
 assert.equal(after.balance,20000);
 assert.equal(after.paidThrough,nextMonth(before.paidThrough!));
 assert.deepEqual(after.items.slice(-before.items.length),before.items);
});
test('정산을 장부에 쓰지 못하면 받은 답을 버리지 않고 정산 대기로 남겼다가 다음 예약 전에 확정 사용량만 한 번 차감한다',async()=>{
 const {dir}=await fixture(BILLING_POLICY.monthlyKrw+1000);const usage={input_tokens:1000,output_tokens:1000};
 let good='';
 // 응답은 받았는데(사용량 확정) 그 사이 장부를 쓸 수 없게 된다
 const r=await billingContext({dir,user:'payer',ref:'Q-late',kind:'question'},()=>meteredCall({model:'claude-sonnet-5-5',maxTokens:1000,count:async()=>1000,run:async()=>{good=ledgerJson(dir);setLedgerJson(dir,'{broken');return {model:'claude-sonnet-5-5',usage,id:'late'};}}));
 assert.equal(r.id,'late'); // 성공한 응답은 돌려준다
 const [p]=pendingSettlements(dir);assert.equal(pendingSettlements(dir).length,1);assert.equal(p.charge,26);assert.equal(p.hold.user,'payer');assert.match(p.error,/장부/);
 setLedgerJson(dir,good); // 장부 복구(다른 프로세스가 고쳐 쓴 것과 같은 경로 — 캐시가 바뀐 파일을 알아본다)
 let b=await billingStatus(dir,'payer');assert.equal(b.balance,1000);assert.equal(b.reserved,p.hold.amount);assert.equal(b.pending,1);assert.ok(b.available<1000);
 // 다음 예약은 먼저 대기 정산을 쓴다 — 이중 차감 없이 확정 사용량 26원만
 const h=await reserve(dir,'payer',100,{model:'fake',ref:'next',kind:'question'});
 const hist=await billingHistory(dir,'payer');assert.equal(hist.balance,974);assert.equal(hist.reserved,100);assert.equal(hist.pending,0);assert.equal(pendingSettlements(dir).length,0);
 const ai=hist.items.filter(e=>e.kind==='ai');assert.equal(ai.length,1);assert.equal(ai[0].key,p.hold.id);assert.ok(ai[0].details?.settledLate);
 assert.deepEqual(await settlePending(dir),{settled:0,remaining:0});
 await settle(dir,p.hold,26);await settle(dir,h,0);
 b=await billingStatus(dir,'payer');assert.equal(b.balance,974);assert.equal(b.reserved,0);
});
test('API 오류 뒤 예약 해제를 장부에 못 써도 원래 오류를 던지고 해제는 대기로 남는다',async()=>{
 const {dir}=await fixture(BILLING_POLICY.monthlyKrw+1000);let good='';
 await assert.rejects(billingContext({dir,user:'payer',ref:'Q-fail',kind:'summary'},()=>meteredCall({model:'claude-sonnet-5-5',maxTokens:100,count:async()=>100,run:async()=>{good=ledgerJson(dir);setLedgerJson(dir,'{broken');throw Error('disconnect');}})),/disconnect/);
 const [p]=pendingSettlements(dir);assert.equal(p.charge,0);
 setLedgerJson(dir,good);
 assert.deepEqual(await settlePending(dir),{settled:1,remaining:0});
 const b=await billingHistory(dir,'payer');assert.equal(b.balance,1000);assert.equal(b.reserved,0);assert.equal(b.items[0].kind,'release');
 assert.deepEqual(await settlePending(dir),{settled:0,remaining:0});
});
test('입금 이력이 없는 계정의 환불은 저장소 오류가 아니라 400으로 거절한다',async()=>{
 const {dir}=await fixture();
 await assert.rejects(registerRefund(dir,'owner',{name:'other',amount:1000,reference:'R-NONE',key:randomUUID()}),(e:unknown)=>e instanceof AccountError&&e.status===400&&/선불 장부가 없는/.test(e.message));
 assert.equal((await billingStatus(dir,'other')).mode,'internal');
});
test('읽기 캐시: 같은 파일이면 다시 파싱하지 않고, 이 프로세스의 쓰기·같은 크기의 직접 수정·다른 프로세스의 입금 뒤에는 새로 읽는다',async()=>{
 const {dir}=await fixture();
 const before=ledgerCacheStats();await billingStatus(dir,'payer');await billingStatus(dir,'other');await billingHistory(dir,'payer');
 const after=ledgerCacheStats();assert.ok(after.hits-before.hits>=2);
 // 이 프로세스의 쓰기 → 바로 반영
 await registerPayment(dir,'owner',{name:'payer',amount:10,month:false,reference:'CACHE-1',key:randomUUID()});
 assert.equal((await billingStatus(dir,'payer')).balance,20010);
 // 같은 크기로 내용만 바꾼 직접 수정(수정 시각 단위가 거친 파일 시스템 가정) → SQLite 변경 횟수로 알아본다
 const json=ledgerJson(dir),old=(await billingStatus(dir,'payer')).paidThrough!;const edited=json.replace(old,'2099'+old.slice(4));assert.equal(edited.length,json.length);
 setLedgerJson(dir,edited);assert.equal((await billingStatus(dir,'payer')).paidThrough,'2099'+old.slice(4));
 // 다른 프로세스의 입금 → 반영
 const source=`import {registerPayment} from ${JSON.stringify(new URL('../src/billing/wallet.ts',import.meta.url).href)};
 await registerPayment(process.argv[1],'owner',{name:'payer',amount:5,month:false,reference:'CACHE-2',key:'cross_process_cache_key'});`;
 const w=spawn(process.execPath,['--input-type=module','-e',source,dir],{stdio:['ignore','ignore','pipe']});let errors='';w.stderr!.on('data',b=>errors+=b);
 const [code]=await once(w,'exit');assert.equal(code,0,errors);
 assert.equal((await billingStatus(dir,'payer')).balance,20015);
 assert.deepEqual([...prepaidAccounts(dir)],['payer']);
});
