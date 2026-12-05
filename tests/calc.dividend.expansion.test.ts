// 실무확장.md의 E1~E6을 구현보다 먼저 정한다. 질의자의 반올림 예시를 정답으로 복제하지 않는다.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {calcDeemedDividend, dividendInput, type DividendInput, type DividendResult} from '../src/calc/deemedDividend.ts';
const base = {shareholder:'individual',event:'redemption',incomeDate:'2025-07-01',domesticIssuer:true,basisReview:'ordinary',factsConfirmed:true,cash:5_400_000,propertyValue:0,taxBasis:0} as DividendInput;
const average = {...base,basisMethod:'average',specialFactsConfirmed:true,affectedShares:300,acquisitionLots:[{date:'2023-01-10',shares:2000,amount:20_000_000},{date:'2024-06-20',shares:1000,amount:20_000_000}]} as DividendInput;
const par = {...base,cash:3_000_000,basisMethod:'par',basisReview:'unknown',specialFactsConfirmed:true,shareKind:'par',affectedShares:200,parValue:5000} as DividendInput;
const capital = {shareholder:'individual',event:'capitalization',incomeDate:'2025-07-01',domesticIssuer:true,factsConfirmed:true,specialFactsConfirmed:true,capitalizationType:'reserve',capitalSource:'earnings',shareKind:'par',receivedShares:1000,parValue:5000} as DividendInput;
function found(r:DividendResult){assert.equal(r.status,'found',r.status==='not_available'?r.message:'');if(r.status!=='found')throw Error('missing');return r;}
async function blocked(input:DividendInput){const r=await calcDeemedDividend(input);assert.equal(r.status,'not_available');assert.equal('summary' in r,false);return r;}

test('E1 개인 총평균: 주당 단가를 먼저 자르지 않고 소각분 400만원·배당140만원',async()=>{
 const r=found(await calcDeemedDividend(average));assert.equal(r.summary.taxBasis,4_000_000);assert.equal(r.summary.deemedDividend,1_400_000);
 assert.ok(r.sources?.some(s=>s.title.includes('711')));assert.ok(r.checklist?.length);assert.equal(r.input.acquisitionLots?.length,2);
});
test('E2 취득가액 불분명한 개인 액면주식: 취득100만원·배당200만원',async()=>{
 const r=found(await calcDeemedDividend(par));assert.equal(r.summary.taxBasis,1_000_000);assert.equal(r.summary.deemedDividend,2_000_000);assert.ok(r.cites.some(c=>c.article==='제17조제4항'));
});
test('E3 무액면 불분명: 현재 자본금이 아니라 취득일 당시 자본금으로 계산',async()=>{
 const r=found(await calcDeemedDividend({...par,shareKind:'no_par',acquiredOn:'2024-01-01',capitalAtAcquisition:100_000_000,issuedSharesAtAcquisition:20_000,affectedShares:100,cash:1_500_000}));
 assert.equal(r.summary.taxBasis,500_000);assert.equal(r.summary.deemedDividend,1_000_000);
});
test('E4 이익잉여금 자본전입: 개인·일반 법인 액면500만원, 종전 취득가액 차감하지 않음',async()=>{
 for(const shareholder of ['individual','corporate'] as const){const r=found(await calcDeemedDividend({...capital,shareholder,corporateKind:'ordinary'}));assert.equal(r.summary.deemedDividend,5_000_000);assert.equal(r.summary.taxBasis,null);assert.equal(r.summary.difference,null);assert.ok(!r.steps.some(s=>s.key==='taxBasis'));}
});
test('E5 무액면 자본전입: 이번 전입액 / 이번 발행총수 * 본인 배정수',async()=>{
 for(const shareholder of ['individual','corporate'] as const){const r=found(await calcDeemedDividend({...capital,shareholder,corporateKind:'ordinary',shareKind:'no_par',capitalTransferred:100_000_000,totalNewShares:20_000,receivedShares:2000}));assert.equal(r.summary.deemedDividend,10_000_000);assert.ok(r.cites.some(c=>c.article=== (shareholder==='individual'?'제27조제6항':'제14조제4항')));}
});
test('E6 최종 원 미만은 임의 절사하지 않고 정확한 분수와 함께 보류',async()=>{
 const r=await blocked({...average,affectedShares:1,acquisitionLots:[{date:'2024-01-01',shares:3,amount:1}]});if(r.status==='not_available')assert.match(r.message,/1 ÷ 3/);
 await blocked({...capital,shareKind:'no_par',capitalTransferred:1,totalNewShares:3,receivedShares:1});
});
test('개인 평균·액면 특례를 법인/특례주식에 적용하지 않고 확인을 엄격히 요구',async()=>{
 for(const input of [average,par]) for(const patch of [{shareholder:'corporate'},{specialFactsConfirmed:false},{specialFactsConfirmed:undefined},{specialFactsConfirmed:'true'},{basisReview:'bonus'},{basisReview:'gift_inheritance'},{basisReview:'option'},{basisReview:'reorganization'}]) await blocked({...input,...patch} as DividendInput);
 await blocked({...average,event:'liquidation'});await blocked({...average,basisMethod:'invented'} as unknown as DividendInput);await blocked({...par,basisReview:'ordinary'});
});
test('평균 입력 경계: JSON 형식·수량·금액·날짜·한도·보유 수 초과',async()=>{
 for(const acquisitionLots of [undefined,null,{},[],[null],[{date:'2025-02-30',shares:3,amount:1}],[{date:'2026-01-01',shares:3,amount:1}],[{date:'2024-01-01',shares:0,amount:1}],[{date:'2024-01-01',shares:3,amount:1.1}],[{date:'2024-01-01',shares:'3',amount:1}],[{date:'2024-01-01',shares:Number.MAX_SAFE_INTEGER,amount:1},{date:'2024-01-01',shares:1,amount:1}],Array.from({length:51},()=>({date:'2024-01-01',shares:1,amount:1}))]) await blocked({...average,acquisitionLots} as DividendInput);
 for(const affectedShares of [0,-1,0.1,NaN,3001,undefined])await blocked({...average,affectedShares});
 const broken=dividendInput(new URLSearchParams({acquisitionLots:'{invalid'}));assert.equal((await calcDeemedDividend({...average,acquisitionLots:broken.acquisitionLots})).status,'not_available');
});
test('무액면 취득액: 날짜/발행수와 곱셈 한도 확인, 소수 또는 미래 취득 거부',async()=>{
 const noPar={...par,shareKind:'no_par',acquiredOn:'2024-01-01',capitalAtAcquisition:100_000_000,issuedSharesAtAcquisition:20_000} as DividendInput;
 for(const patch of [{acquiredOn:undefined},{acquiredOn:'2025-08-01'},{issuedSharesAtAcquisition:100},{capitalAtAcquisition:0},{issuedSharesAtAcquisition:0}])await blocked({...noPar,...patch});
 await blocked({...par,parValue:Number.MAX_SAFE_INTEGER,affectedShares:2});
 // 곱셈 중간값은 안전정수보다 크지만 몫은 정확하고 범위 내다.
 const r=found(await calcDeemedDividend({...noPar,capitalAtAcquisition:9_000_000_000_000_000,issuedSharesAtAcquisition:900_000,affectedShares:900_000,cash:0}));assert.equal(r.summary.taxBasis,9_000_000_000_000_000);
});
test('자본전입: 재원/주식배당/투자회사/미확인 조건을 0원 비과세로 만들지 않음',async()=>{
 for(const patch of [{capitalSource:undefined},{capitalSource:'capital_reserve'},{capitalSource:'revaluation'},{capitalSource:'mixed'},{capitalSource:'unknown'},{capitalizationType:'stock_dividend'},{capitalizationType:undefined},{specialFactsConfirmed:false},{specialFactsConfirmed:'true'},{shareKind:undefined},{receivedShares:0},{parValue:undefined},{shareholder:'corporate',corporateKind:'investment'},{shareholder:'corporate',corporateKind:undefined}])await blocked({...capital,...patch} as DividendInput);
 await blocked({...capital,shareKind:'no_par',capitalTransferred:100,totalNewShares:3,receivedShares:4});
});
test('2025년 시작 및 2026년 명칭 변경 전후에도 새 산식과 시행본을 확인',async()=>{
 for(const incomeDate of ['2025-01-01','2026-01-01','2026-01-02','2026-10-01'])for(const input of [average,par,capital]){const r=found(await calcDeemedDividend({...input,incomeDate}));assert.ok(r.cites.every(c=>c.effectiveDate<=incomeDate));}
});
test('총평균 취득 내역의 여분 항목(실명 · 메모)은 거부 — shareHistory · 일괄 입력과 같은 규칙, 결과 · 계산 원본에 남지 않게',async()=>{
 const r=await blocked({...average,acquisitionLots:[{date:'2023-01-10',shares:2000,amount:20_000_000,customerName:'가상 실명',memo:'000000-0000000'},{date:'2024-06-20',shares:1000,amount:20_000_000}]} as unknown as DividendInput);
 if(r.status==='not_available'){assert.equal(r.reason,'invalid_input');assert.deepEqual(r.fields,['acquisitionLots']);assert.match(r.message,/허용되지 않은 항목/);}
 const q=dividendInput(new URLSearchParams({...Object.fromEntries(Object.entries(average).filter(([k])=>k!=='acquisitionLots').map(([k,v])=>[k,String(v)])),acquisitionLots:JSON.stringify([{date:'2023-01-10',shares:1,amount:1,name:'x'}])}));
 assert.equal((await calcDeemedDividend(q)).status,'not_available');
});
