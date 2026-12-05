import assert from 'node:assert/strict';
import {test} from 'node:test';
import {calcDeemedDividend,dividendInput,type DividendInput} from '../src/calc/deemedDividend.ts';

// 사용자 정정 답을 구현 전에 고정한다. 회사·개인 식별정보 없는 교재 사례.
const rows=[{date:'2023-07-10',kind:'purchase',shares:10000,amount:160000000},{date:'2024-01-25',kind:'earnings_bonus',shares:3000},{date:'2024-08-10',kind:'premium_bonus',shares:7000}];
const sale={date:'2025-11-10',kind:'sale',shares:6000};
const base={shareholder:'corporate',event:'redemption',incomeDate:'2026-07-01',domesticIssuer:true,basisReview:'bonus',factsConfirmed:true,basisMethod:'history',specialFactsConfirmed:true,corporateKind:'ordinary',valuationMethod:'total_average',shareKind:'par',parValue:5000,cash:90000000,propertyValue:0,affectedShares:8000,shareHistory:rows} as unknown as DividendInput;
async function found(p:Partial<DividendInput>={}){const r=await calcDeemedDividend({...base,...p});assert.equal(r.status,'found',r.status==='not_available'?r.message:'');if(r.status!=='found')throw Error('missing');return r;}
test('H1/H2 법인: 2년 경과2천만원 / 단기소각76,538,462원 — 사용자 정답',async()=>{
 assert.equal((await found({incomeDate:'2026-10-01'})).summary.deemedDividend,20000000);
 const r=await found();assert.equal(r.summary.deemedDividend,76538462);assert.equal(r.history!.allocationShares.rounded,13000);
 assert.equal(r.history!.remainingBasis.rounded,161538462);assert.equal(r.history!.deemedDividend.numerator,'995000000');assert.equal(r.history!.deemedDividend.denominator,'13');
 assert.ok(r.cites.some(c=>c.article==='제14조제3항'));assert.ok(r.cites.some(c=>c.asOf==='2024-01-25'));
});
test('H3 중간 매각: 4,900주 / 의제배당48,269,231 / 주식22,269,231 유보',async()=>{
 const r=await found({shareHistory:[...rows,sale],bookGain:26000000} as Partial<DividendInput>);
 assert.equal(r.summary.deemedDividend,48269231);assert.equal(r.history!.shortShares.rounded,4900);assert.equal(r.history!.allocationShares.rounded,9100);
 assert.equal(r.history!.remainingBasis.rounded,80769231);assert.equal(r.history!.adjustment!.amount.rounded,22269231);assert.equal(r.history!.adjustment!.disposition,'유보');assert.equal(r.history!.adjustment!.account,'주식');
 const h=r.history!,b=h.redeemedBasis,z=h.remainingBasis,t=h.beforeBasis;
 assert.equal(BigInt(b.numerator)*BigInt(z.denominator)*BigInt(t.denominator)+BigInt(z.numerator)*BigInt(b.denominator)*BigInt(t.denominator),BigInt(t.numerator)*BigInt(b.denominator)*BigInt(z.denominator));
});
test('H4 개인의 일반 발행초과금 무상주는 단기소각 제외, 원천징수 연결',async()=>{
 const r=await found({shareholder:'individual',withholdingTreatment:'standard',withholdingSettlement:'single',withholdingConfirmed:true});assert.equal(r.summary.deemedDividend,20000000);assert.equal(r.history!.shortShares.rounded,0);assert.equal(r.withholding!.status,'found');if(r.withholding!.status==='found')assert.equal(r.withholding!.total,3080000);
});
test('일반 법인 원천징수 비대상, 장부 손실·음수 조정의 방향',async()=>{
 const r=await found({bookGain:85000000,withholdingTreatment:'standard',withholdingSettlement:'single',withholdingConfirmed:true});assert.equal(r.withholding!.status,'not_subject');assert.equal(r.history!.adjustment!.direction,'손금산입');assert.equal(r.history!.adjustment!.disposition,'△유보');
 const loss=await found({cash:1,bookGain:-100});assert.equal(loss.summary.deemedDividend,0);assert.equal(loss.history!.adjustment,undefined);assert.match(loss.notes.join(' '),/손실/);
});
test('단기소각 일부만·복수 매각·분수 주식 수와 원 미만 금액 보존',async()=>{
 const only=await found({affectedShares:2000});assert.equal(only.summary.deemedDividend,90000000);assert.equal(only.history!.redeemedBasis.rounded,0);assert.equal(only.history!.remainingBasis.rounded,175000000);
 const split=await found({shareHistory:[...rows,{...sale,shares:3000},{...sale,date:'2025-12-01',shares:3000}]} as Partial<DividendInput>);assert.equal(split.summary.deemedDividend,48269231);
 const fraction=await found({shareHistory:[...rows,{...sale,shares:1}]} as Partial<DividendInput>);assert.notEqual(fraction.history!.shortShares.denominator,'1');
});
test('기간 경계·역순·처분 후 취득·미지원 재원·추가 개인정보는 추정하지 않음',async()=>{
 const bad:Record<string,unknown>[]=[{incomeDate:'2026-08-10'},{event:'liquidation'},{basisReview:'gift_inheritance'},{specialFactsConfirmed:false},{corporateKind:'investment'},{valuationMethod:'unknown'},{shareKind:'no_par'},{shareHistory:[rows[1],rows[0],rows[2]]},{shareHistory:[...rows,sale,{...rows[0],date:'2026-01-01'}]},{shareHistory:[{...rows[0],customerName:'실명'}]},{shareHistory:[...rows,{...sale,shares:21000}]},{affectedShares:21000},{shareHistory:[rows[0],{...rows[1],kind:'revaluation_bonus'}]},{shareHistory:[rows[0],{...rows[1],date:'2023-12-01'}]},{shareHistory:[]},{shareHistory:[...rows,{...sale,date:'2026-08-01'}]},{shareHistory:[{...rows[0],shares:1.5}]},{parValue:0},{bookGain:90000001}];
 for(const p of bad){const r=await calcDeemedDividend({...base,...p} as DividendInput);assert.equal(r.status,'not_available',JSON.stringify(p));}
});
test('표시값 합계 보존: 정확히 .5가 남아도 대가 − 소각분 취득가액 = 차액(원 단위), 분수는 그대로',async()=>{
 // 매입 2주 1원 → 1주 소각: 취득가액 1/2, 대가 10 → 차액 19/2 = 9.5 → 10. 따로 반올림하면 1 · 10이 되어 10 − 1 ≠ 10
 const r=await found({shareHistory:[{date:'2023-01-01',kind:'purchase',shares:2,amount:1}],affectedShares:1,cash:10} as Partial<DividendInput>);
 assert.equal(r.summary.proceeds-r.summary.taxBasis!,r.summary.difference);assert.equal(r.summary.deemedDividend,10);assert.equal(r.summary.difference,10);assert.equal(r.summary.taxBasis,0);
 assert.deepEqual([r.history!.redeemedBasis.numerator,r.history!.redeemedBasis.denominator,r.history!.redeemedBasis.exact],['1','2',false]);
 assert.equal(r.steps.find(s=>s.key==='historyAllocation')!.amount,r.summary.taxBasis);assert.equal(r.steps.find(s=>s.key==='taxBasis')!.amount,r.summary.taxBasis);
 // .5가 아니면 종전과 같다(H2)
 const h2=await found();assert.equal(h2.summary.proceeds-h2.summary.taxBasis!,h2.summary.difference);assert.equal(h2.summary.taxBasis,13461538);
});
test('개인 원 미만 배당은 표시값으로 원천징수하지 않음; 깨진 JSON 거부',async()=>{
 const r=await found({shareholder:'individual',affectedShares:1,shareHistory:[{date:'2023-01-01',kind:'purchase',shares:3,amount:1}],withholdingTreatment:'standard',withholdingSettlement:'single',withholdingConfirmed:true} as Partial<DividendInput>);assert.equal(r.withholding!.status,'not_available');assert.notEqual(r.history!.deemedDividend.denominator,'1');
 const q=new URLSearchParams({shareHistory:'{broken',bookGain:'-26,000,000'});assert.equal(dividendInput(q).shareHistory,null);assert.equal(dividendInput(q).bookGain,-26000000);
 const tiny=await found({cash:1,affectedShares:1,shareHistory:[{date:'2023-01-01',kind:'purchase',shares:3,amount:2}]} as Partial<DividendInput>);assert.equal(tiny.summary.deemedDividend,0);assert.equal(tiny.history!.deemedDividend.numerator,'1');assert.equal(tiny.history!.deemedDividend.denominator,'3');assert.ok(!tiny.notes.some(n=>n.includes('초과하지 않아')));assert.equal(tiny.steps.find(s=>s.key==='deemedDividend')!.formula,'취득가액을 초과하는 금액');
});
