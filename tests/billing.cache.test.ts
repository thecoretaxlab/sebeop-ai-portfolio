// 비용 기록(ai-usage.jsonl) 증분 합계 · 선불 요청의 내부 예산 게이트 면제 · AI 검색의 한도 거절 사유(2026-10-17 교차 점검 결함 수정).
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { monthSpentUsd, monthSpentByUser, recordUsage, usageCacheStats, kstMonth } from '../src/ai/budget.ts';
import { aiAcquire, aiGate, aiHeldUsd, aiMinimumKrw, aiSearch, monthKrw } from '../src/ai/search.ts';
import { AccountError, addUser } from '../src/web/auth.ts';
import { BILLING_POLICY, acceptBilling, registerPayment } from '../src/billing/wallet.ts';
import { billingContext, reserveCeiling } from '../src/billing/meter.ts';
import { MODELS } from '../src/answer/config.ts';
import { firstTurnReserveKrw } from '../src/answer/answer.ts';

const tmp=()=>mkdtempSync(path.join(tmpdir(),'sebeop-usage-'));
const month=kstMonth(new Date().toISOString());
const row=(usd:number,user?:string)=>JSON.stringify({at:new Date().toISOString(),kind:'search',model:MODELS.search,input:1,output:1,usd,...(user&&{user})});

test('월 지출 합계는 덧붙은 만큼만 이어 읽고, 줄바꿈 없는 꼬리는 다음에 다시 읽으며, 파일이 줄거나 교체되면 처음부터 다시 읽는다',async()=>{
 const dir=tmp(),file=path.join(dir,'logs','ai-usage.jsonl');
 assert.equal(monthSpentUsd(dir,month),0);
 await recordUsage(dir,{at:new Date().toISOString(),kind:'search',model:MODELS.search,input:1,output:1,usd:1});
 await recordUsage(dir,{at:new Date().toISOString(),kind:'search',model:MODELS.search,input:1,output:1,usd:2,user:'payer'});
 const s0=usageCacheStats();assert.equal(monthSpentUsd(dir,month),3);assert.equal(monthSpentUsd(dir,month),3);
 let s1=usageCacheStats();assert.equal(s1.full-s0.full,1);assert.equal(s1.hits-s0.hits,1);
 // 덧붙이기 → 증분
 appendFileSync(file,row(4,'payer')+'\n');
 assert.equal(monthSpentUsd(dir,month),7);s1=usageCacheStats();assert.equal(s1.incremental-s0.incremental,1);
 assert.deepEqual([...monthSpentByUser(dir,month)],[['',1],['payer',6]]);
 assert.equal(monthSpentUsd(dir,month,u=>u==='payer'),1);
 // 쓰는 도중의 꼬리(줄바꿈 없음): 반쪽은 세지 않고, 완성되면 그 기록을 센다 — 두 번 세지 않는다
 const half=row(8);appendFileSync(file,half.slice(0,10));assert.equal(monthSpentUsd(dir,month),7);
 appendFileSync(file,half.slice(10));assert.equal(monthSpentUsd(dir,month),15);
 appendFileSync(file,'\n'+row(16)+'\n');assert.equal(monthSpentUsd(dir,month),31);
 // 잘린 기록 뒤에 같은 줄로 이어 붙은 다음 기록도 센다(기존 규칙)
 appendFileSync(file,'{"at":"2026-'+row(32)+'\n');assert.equal(monthSpentUsd(dir,month),63);
 // 파일 교체(작아짐) → 전체 다시 읽기
 const before=usageCacheStats();writeFileSync(file,row(5)+'\n');assert.equal(monthSpentUsd(dir,month),5);assert.equal(usageCacheStats().full-before.full,1);
 // 다른 달 기록은 세지 않는다
 appendFileSync(file,JSON.stringify({at:'2000-01-01T00:00:00Z',kind:'search',model:MODELS.search,input:1,output:1,usd:100})+'\n');assert.equal(monthSpentUsd(dir,month),5);
 // 음수 · 깨진 줄은 무시
 appendFileSync(file,row(-3)+'\n{broken\n');assert.equal(monthSpentUsd(dir,month),5);
 // 기록 폴더가 없는 자료 폴더
 const none=tmp();mkdirSync(path.join(none,'logs'));assert.equal(monthSpentUsd(none,month),0);
});

test('선불 요청은 서비스 전체 월 예산에 막히지 않고 내부 예산 장부에 예약을 잡지 않으며, 선불 계정의 사용량은 내부 지출 합계에서 빠진다',async()=>{
 const dir=tmp();
 for(const [n,r] of [['owner','admin'],['payer','staff']] as const)await addUser(dir,n,'fictional-test-password',r);
 await registerPayment(dir,'owner',{name:'payer',amount:BILLING_POLICY.monthlyKrw+20000,policyVersion:BILLING_POLICY.version,reference:'T-1',month:true,key:randomUUID()});await acceptBilling(dir,'payer',BILLING_POLICY.version);
 await recordUsage(dir,{at:new Date().toISOString(),kind:'answer',model:MODELS.default,input:1,output:1,usd:30,user:'payer'});
 await recordUsage(dir,{at:new Date().toISOString(),kind:'answer',model:MODELS.default,input:1,output:1,usd:1,user:'owner'});
 const opts={dir,hasKey:true,budgetUsd:20};
 // 내부 계정: 선불 사용량 30달러는 빼고 1달러만 센다 → 열림
 assert.equal(aiGate(opts),undefined);assert.equal(monthKrw(dir),1400);
 await recordUsage(dir,{at:new Date().toISOString(),kind:'answer',model:MODELS.default,input:1,output:1,usd:25,user:'owner'});
 assert.equal(aiGate(opts)?.reason,'over_budget');
 // 선불 계정: 예산 게이트를 건너뛰고 예약도 잡지 않는다(명시 옵션 · billingContext 둘 다)
 assert.equal(aiGate({...opts,prepaid:true}),undefined);
 const hold=aiAcquire({...opts,prepaid:true},3);assert.ok(hold.ok);assert.equal(aiHeldUsd(dir),0);
 assert.equal(billingContext({dir,user:'payer',ref:'g',kind:'search'},()=>aiGate(opts)),undefined);
 assert.equal(billingContext({dir,user:'owner',ref:'g',kind:'search'},()=>aiGate(opts))?.reason,'over_budget');
 // 열쇠가 없으면 선불이라도 못 쓴다
 assert.equal(aiGate({...opts,hasKey:false,prepaid:true})?.reason,'no_key');
});

test('AI 검색: beforePaid의 한도 · 잔액 거절은 ai_failed가 아니라 over_budget과 원문 · HTTP 상태로 돌려주고 모델을 부르지 않는다',async()=>{
 let called=0;const ask=async()=>{called++;return {ok:false as const,message:'must not be called'};};
 const quota=await aiSearch('이월결손금',{today:'2026-10-17',dir:tmp(),ask,hasKey:true,budgetUsd:20,beforePaid:async()=>{throw new AccountError('이번 달 AI 검색·요약 한도(100회)에 도달했습니다.',429);}});
 assert.equal(quota.status,'not_available');assert.equal(quota.status==='not_available'&&quota.reason,'over_budget');assert.match(quota.message,/한도\(100회\)/);assert.equal((quota as {httpStatus?:number}).httpStatus,429);
 const plain=await aiSearch('이월결손금',{today:'2026-10-17',dir:tmp(),ask,hasKey:true,budgetUsd:20,beforePaid:async()=>{throw Error('백업을 준비 중입니다.');}});
 assert.equal(plain.status==='not_available'&&plain.reason,'over_budget');assert.equal((plain as {httpStatus?:number}).httpStatus,undefined);
 assert.equal(called,0);
});

test('첫 호출 최소 잔액은 예약 상한과 같은 식이며 모델 · 출력 상한 · 질문 길이에 따라 커진다',()=>{
 assert.equal(reserveCeiling('claude-sonnet-5-5',1000,1000),Math.ceil(((1100+1024)*2*1.25+1000*10)/1e6*1400*1.5));
 assert.ok(aiMinimumKrw('search')>=reserveCeiling(MODELS.search,0,300+12_000));assert.ok(aiMinimumKrw('summary')>aiMinimumKrw('search'));
 const opus=firstTurnReserveKrw(MODELS.default,''),fable=firstTurnReserveKrw(MODELS.deep,'');
 assert.ok(opus>reserveCeiling(MODELS.default,0,64000)&&opus<4000,String(opus));assert.ok(fable>opus&&fable<8000,String(fable));
 assert.ok(firstTurnReserveKrw(MODELS.default,'가'.repeat(5000))>opus);
});
