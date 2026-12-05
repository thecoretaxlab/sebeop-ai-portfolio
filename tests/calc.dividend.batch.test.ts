// 보유 법령·집행기준의 주주별 계산과 독립 검산값. 합계에 세율을 재적용하지 않는다.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {calcDividendBatch,parseDividendBatch,type DividendBatchInput} from '../src/calc/dividendBatch.ts';
import {dividendCsv,dividendPrint} from '../src/calc/dividendStatement.ts';
const one:DividendBatchInput['rows'][number]={code:'S001',shareholder:'individual',basisReview:'ordinary',cash:123456,propertyValue:0,taxBasis:0,withholdingTreatment:'standard',withholdingSettlement:'single',withholdingConfirmed:true};
export const batch:DividendBatchInput={shared:{event:'redemption',incomeDate:'2025-07-01',domesticIssuer:true,factsConfirmed:true,uniqueShareholdersConfirmed:true},rows:[one,{...one,code:'S002'}]};
async function found(input:DividendBatchInput=batch){const r=await calcDividendBatch(input);assert.equal(r.status,'found');return r;}
test('B1 소액부징수는 서로 다른 주주별로: 7,142원 2명의 합계 세액0',async()=>{
 const r=await found({...batch,rows:batch.rows.map(x=>({...x,cash:7142}))});assert.deepEqual([r.summary.deemedDividend,r.summary.incomeTax,r.summary.localTax,r.summary.total],[14284,0,0,0]);
});
test('B2 끝수는 주주별로: 123,456원 2명은 38,000원 (합계 재계산38,010원 금지)',async()=>{
 const r=await found();assert.deepEqual([r.summary.deemedDividend,r.summary.incomeTax,r.summary.localTax,r.summary.total],[246912,34560,3440,38000]);assert.equal(r.summary.heldCount,0);
 for(const x of r.rows){assert.equal(x.result.status,'found');const w=x.result.withholding;assert.equal(w?.status,'found');if(w?.status==='found'){assert.ok(w.cites.some(c=>c.law==='국고금 관리법'));assert.ok(w.cites.some(c=>c.law==='국고금 관리법 시행령'));}}
});
test('B3 소각 손실 주주를 다른 주주와 상계하지 않음',async()=>{
 const r=await found({...batch,rows:[{...one,cash:100000,taxBasis:200000},{...one,code:'S002',cash:200000,taxBasis:100000}]});assert.equal(r.summary.deemedDividend,100000);assert.equal(r.summary.total,15400);
});
test('B4 개인·법인 혼합, 현물, 최종 청산은 단건의 기준을 유지',async()=>{
 const r=await found({...batch,shared:{...batch.shared,event:'liquidation'},rows:[{...one,cash:0,propertyValue:105000000,taxBasis:100000000},{...one,code:'S002',shareholder:'corporate',cash:30000000,taxBasis:10000000}]});assert.deepEqual([r.summary.deemedDividend,r.summary.total,r.summary.withholdingCount],[25000000,770000,2]);
 assert.equal(r.rows[1].result.status,'found');assert.equal(r.rows[1].result.withholding?.status,'not_subject');assert.equal('netCash' in r.summary,false);
});
test('B5 기징수·분할·특례·미계산은 배당 합계 유지, 전체 세액null과 계산 가능 소계 구분',async()=>{
 for(const patch of [{withholdingSettlement:'prior'},{withholdingSettlement:'split'},{withholdingSettlement:'company_borne'},{withholdingTreatment:'special'},{withholdingTreatment:'skip'},{withholdingConfirmed:false}] as Partial<typeof one>[]){
  const r=await found({...batch,rows:[one,{...one,...patch,code:'S002'}]});assert.equal(r.summary.deemedDividend,246912);assert.deepEqual([r.summary.incomeTax,r.summary.localTax,r.summary.total],[null,null,null]);assert.equal(r.partial.total,19000);assert.equal(r.summary.heldCount,1);
 }
});
test('B6 취득가액 특례·비거주자 보류는 배당 전체합계도 null, 0원 주주는 유효',async()=>{
 for(const patch of [{basisReview:'bonus'},{shareholder:'nonresident'}] as Partial<typeof one>[]){const r=await found({...batch,rows:[one,{...one,...patch,code:'S002'}]});assert.equal(r.summary.deemedDividend,null);assert.equal(r.partial.deemedDividend,123456);assert.equal(r.summary.calculatedCount,1);}
 const r=await found({...batch,rows:[{...one,cash:0}]});assert.deepEqual([r.summary.deemedDividend,r.summary.total,r.summary.heldCount],[0,0,0]);
});
test('B7 중복 코드·다중 사건·민감 여분 항목·누락/문자/소수/음수/unsafe 금액·가짜 확인 거부',()=>{
 const cases:unknown[]=[{...batch,rows:[]},{...batch,rows:[one,one]},{...batch,rows:[{...one,code:'실명'}]},{...batch,rows:[{...one,name:'가상 이름'}]},{...batch,shared:{...batch.shared,event:'capitalization'}},{...batch,shared:{...batch.shared,uniqueShareholdersConfirmed:'true'}}];
 for(const cash of [undefined,null,'0',-1,0.1,Number.MAX_SAFE_INTEGER+1])cases.push({...batch,rows:[{...one,cash}]});
 for(const value of cases)assert.equal(typeof parseDividendBatch(value),'string');
 for(const key of ['shareholder','basisReview','withholdingTreatment','withholdingSettlement'] as const)assert.equal(typeof parseDividendBatch({...batch,rows:[{...one,[key]:[one[key]]}]}),'string');
 assert.equal(typeof parseDividendBatch(batch),'object');
});
test('B8 최대50명·합계 안전정수 경계, 날짜 미확인은 금액으로 확정하지 않음',async()=>{
 const rows=Array.from({length:50},(_,i)=>({...one,code:'S'+String(i+1).padStart(3,'0')}));assert.equal((await found({...batch,rows})).summary.total,950000);assert.equal(typeof parseDividendBatch({...batch,rows:[...rows,{...one,code:'S051'}]}),'string');
 assert.equal((await calcDividendBatch({...batch,rows:batch.rows.map(x=>({...x,cash:9_000_000_000_000_000}))})).status,'not_available');
 // 모양만 맞는 날짜(2025-02-30 · 2025-13-01)는 공통 입력 오류 — found(합계 null)로 저장하지 않는다
 for(const incomeDate of ['2025-02-30','2025-13-01']){const r=await calcDividendBatch({...batch,shared:{...batch.shared,incomeDate}});assert.equal(r.status,'not_available');if(r.status==='not_available')assert.equal(r.reason,'invalid_input');}
 assert.equal(typeof parseDividendBatch({...batch,shared:{...batch.shared,incomeDate:'2025-7-1'}}),'string');
});
test('B10 모든 행이 보류면 not_available(첫 행 사유 포함), 한 행이라도 계산되면 found',async()=>{
 const r=await calcDividendBatch({...batch,rows:[{...one,basisReview:'bonus'},{...one,code:'S002',shareholder:'nonresident'}]});assert.equal(r.status,'not_available');
 if(r.status==='not_available'){assert.equal(r.reason,'unsupported_case');assert.match(r.message,/2명 모두/);assert.match(r.message,/S001/);}
 const s=await found({...batch,rows:[one,{...one,code:'S002',basisReview:'bonus'}]});assert.equal(s.summary.calculatedCount,1);
});
test('B9 CSV·인쇄는 주주별 원본값·보류·기록판·근거를 보존하며 수식과 HTML을 실행하지 않음',async()=>{
 const r={...await found({...batch,rows:[one,{...one,code:'S002',withholdingSettlement:'prior'}]}),resultId:'20261014-120000-abc123',meta:{calcVersion:'test-version',syncedAt:'test-snapshot'}};
 r.notes.push('=HYPERLINK("x")','<img src=x onerror=alert(1)>');const csv=dividendCsv(r),html=dividendPrint(r);
 assert.ok(csv.startsWith('\uFEFF'));assert.ok(csv.includes('"19000"'));assert.ok(csv.includes('"미확정"'));assert.ok(csv.includes('"보류"'));assert.ok(csv.includes('"\'=HYPERLINK(""x"")"'));assert.ok(!html.includes('<img'));assert.ok(html.includes('&lt;img'));
 for(const s of ['test-version','test-snapshot',r.resultId,'국고금 관리법','검토용','미확정']){assert.ok(csv.includes(s));assert.ok(html.includes(s));}
 assert.ok(html.includes('19,000'));assert.match(html,/전자신고 파일이 아닙니다/);
});
