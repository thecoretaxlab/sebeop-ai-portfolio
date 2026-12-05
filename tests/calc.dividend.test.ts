// 구현 전에 정한 법률 초과액 산식의 가상 골든. docs/의제배당-계산기-검증.md.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calcDeemedDividend, dividendInput, type DividendInput, type DividendResult } from '../src/calc/deemedDividend.ts';
const base: DividendInput = { shareholder: 'individual', event: 'redemption', incomeDate: '2025-07-01', domesticIssuer: true, basisReview: 'ordinary', factsConfirmed: true, cash: 150_000_000, propertyValue: 0, taxBasis: 100_000_000 };
function found(r: DividendResult) { assert.equal(r.status, 'found', r.status==='not_available'?r.message:''); if(r.status!=='found') throw Error('missing'); return r; }
test('D1 개인 감자: 1억5천만 - 소각분 1억 = 5천만, 세액과 구분', async()=>{
  const r=found(await calcDeemedDividend(base)); assert.equal(r.summary.deemedDividend,50_000_000);
  assert.equal(r.summary.proceeds,150_000_000); assert.equal('payable' in r.summary,false);
  assert.ok(r.cites.some(c=>c.law==='소득세법'&&c.article==='제17조제2항제1호'));
  assert.ok(r.cites.every(c=>c.effectiveDate<=r.asOf));
});
test('D2 법인 감자: 현금8천만 + 현물4천만 - 세무상9천만 = 3천만',async()=>{
  const r=found(await calcDeemedDividend({...base,shareholder:'corporate',incomeDate:'2026-07-01',cash:80_000_000,propertyValue:40_000_000,taxBasis:90_000_000}));
  assert.equal(r.summary.deemedDividend,30_000_000); assert.ok(r.cites.some(c=>c.law==='법인세법'&&c.article==='제16조제1항제1호'));
});
test('D3 개인 해산: 최종분배2억5천만 - 전체취득1억6천만 = 9천만',async()=>{
  const r=found(await calcDeemedDividend({...base,event:'liquidation',incomeDate:'2025-12-31',cash:200_000_000,propertyValue:50_000_000,taxBasis:160_000_000}));
  assert.equal(r.summary.deemedDividend,90_000_000);assert.ok(r.cites.some(c=>c.article==='제17조제2항제3호'));
});
test('D4 법인 해산: 7천만 - 1억은 의제배당0, 음수 손실을 세액으로 내지 않음',async()=>{
  const r=found(await calcDeemedDividend({...base,shareholder:'corporate',event:'liquidation',incomeDate:'2026-07-01',cash:70_000_000}));
  assert.equal(r.summary.difference,-30_000_000);assert.equal(r.summary.deemedDividend,0);assert.match(r.notes.join(' '),/손실/);
  assert.ok(r.cites.some(c=>c.article==='제16조제1항제4호'));
});
test('지원 시작일과 2025년 7월 개정 경계: 개인·법인 감자·해산 초과액 유지',async()=>{
  // 소득령46조의 2025-07-01 변경은 조각투자9호다. 본 계산의4·5호는 동일.
  for(const incomeDate of ['2025-01-01','2025-06-30','2025-07-01']) for(const shareholder of ['individual','corporate'] as const) for(const event of ['redemption','liquidation'] as const){
    const r=found(await calcDeemedDividend({...base,incomeDate,shareholder,event}));
    assert.equal(r.summary.deemedDividend,50_000_000);assert.ok(r.cites.every(c=>c.effectiveDate<=incomeDate));
  }
});
test('경계: 동일금액·확인된 취득가액0·1원 초과를 구분',async()=>{
  for(const [cash,taxBasis,want] of [[1,1,0],[100,0,100],[101,100,1],[0,0,0]]) assert.equal(found(await calcDeemedDividend({...base,cash,taxBasis})).summary.deemedDividend,want);
});
test('빈칸·틀린 금액·합계 정수 범위 초과는 0원이나 반올림으로 넘기지 않음',async()=>{
  for(const key of ['cash','propertyValue','taxBasis']) for(const value of [undefined,NaN,Infinity,-1,1.1,Number.MAX_SAFE_INTEGER+1]){
    const r=await calcDeemedDividend({...base,[key]:value} as DividendInput);assert.equal(r.status,'not_available');if(r.status==='not_available')assert.equal(r.reason,'invalid_input');
  }
  assert.equal((await calcDeemedDividend({...base,cash:Number.MAX_SAFE_INTEGER,propertyValue:1})).status,'not_available');
});
test('미확인 사실과 잘못된 구분·참거짓은 계산하지 않음',async()=>{
  for(const patch of [{factsConfirmed:false},{factsConfirmed:undefined},{factsConfirmed:'maybe'},{domesticIssuer:undefined},{domesticIssuer:'maybe'},{shareholder:'other'},{event:'other'},{basisReview:undefined}]) assert.equal((await calcDeemedDividend({...base,...patch} as DividendInput)).status,'not_available');
});
test('취득 이력 특례와 비지원 거래를 기본 산식으로 계산하지 않음',async()=>{
  for(const patch of [{domesticIssuer:false},{shareholder:'nonresident'},{event:'capitalization'},{event:'merger'},{event:'split'},{event:'reserve_reduction'},{event:'sale'},{event:'conversion'},{basisReview:'unknown'},{basisReview:'bonus'},{basisReview:'gift_inheritance'},{basisReview:'option'},{basisReview:'reorganization'}]){
    const r=await calcDeemedDividend({...base,...patch} as DividendInput);assert.equal(r.status,'not_available');if(r.status==='not_available') assert.equal(r.reason,'unsupported_case');
  }
});
test('귀속일 누락·존재하지 않는 날짜·검증 시작 전 기간은 거부',async()=>{
  for(const incomeDate of ['','2025-02-30','2024-12-31','9999-01-01']) assert.equal((await calcDeemedDividend({...base,incomeDate})).status,'not_available');
});
test('HTTP 입력 변환에서 숫자와 참거짓만 해석하고 판단 기본값을 만들지 않음',()=>{
  const p=new URLSearchParams({cash:'150,000,000',propertyValue:'0',taxBasis:'100,000,000',domesticIssuer:'1',factsConfirmed:'maybe'});
  const r=dividendInput(p);assert.equal(r.cash,150_000_000);assert.equal(r.propertyValue,0);assert.equal(r.domesticIssuer,true);assert.equal(r.factsConfirmed as unknown,'maybe');
  assert.equal(dividendInput(new URLSearchParams()).taxBasis,undefined);assert.equal(dividendInput(new URLSearchParams()).domesticIssuer,undefined);
});
