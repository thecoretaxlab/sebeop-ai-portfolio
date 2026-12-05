import assert from 'node:assert/strict';
import {test} from 'node:test';
import {calcDeemedDividend,dividendInput,type DividendInput} from '../src/calc/deemedDividend.ts';
import {mkdtemp,mkdir,readFile,writeFile,copyFile,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DATA_DIR} from '../src/corpus/paths.ts';
const base:DividendInput={shareholder:'individual',event:'redemption',incomeDate:'2025-07-01',domesticIssuer:true,basisReview:'ordinary',factsConfirmed:true,cash:150_000_000,propertyValue:0,taxBasis:100_000_000,withholdingTreatment:'standard',withholdingSettlement:'single',withholdingConfirmed:true};
async function result(patch:Partial<DividendInput>={}){const r=await calcDeemedDividend({...base,...patch});assert.equal(r.status,'found');return r;}
test('W1 개인 감자: 의제배당 5천만원, 14% 국세와 국세의10% 지방세, 징수일은 귀속일',async()=>{
 const r=await result(),w=r.withholding!;assert.equal(w.status,'found');if(w.status!=='found')throw Error('withholding');
 assert.deepEqual([w.taxBase,w.incomeTax,w.localTax,w.total],[50_000_000,7_000_000,700_000,7_700_000]);assert.equal(w.withholdingDate,'2025-07-01');assert.ok(w.cites.some(c=>c.article==='제191조제1호'));assert.equal(r.summary.deemedDividend,50_000_000);
});
test('W2 평균 취득가액을 공제한 의제배당에만 원천징수',async()=>{const r=await result({basisMethod:'average',specialFactsConfirmed:true,affectedShares:300,cash:5_400_000,acquisitionLots:[{date:'2023-01-10',shares:2000,amount:20_000_000},{date:'2024-06-20',shares:1000,amount:20_000_000}]});assert.equal(r.summary.taxBasis,4_000_000);assert.equal(r.withholding?.status,'found');if(r.withholding?.status==='found')assert.equal(r.withholding.total,215_600);});
test('W3 자본전입·현물·청산도 원천징수 금액과 실수령 현금을 혼동하지 않음',async()=>{
 for(const patch of [{event:'capitalization',capitalizationType:'reserve',capitalSource:'earnings',shareKind:'par',receivedShares:1000,parValue:5000,specialFactsConfirmed:true},{event:'liquidation',cash:105_000_000},{cash:0,propertyValue:105_000_000}] as Partial<DividendInput>[]){const r=await result(patch);assert.equal(r.withholding?.status,'found');if(r.withholding?.status==='found'){assert.equal(r.withholding.total,770_000);assert.equal('netCash' in r.withholding,false);}}
});
test('W4 직접 내국법인 의제배당은 14% 계산 대신 원천징수 비대상',async()=>{const w=(await result({shareholder:'corporate'})).withholding!;assert.equal(w.status,'not_subject');if(w.status==='not_subject'){assert.deepEqual([w.incomeTax,w.localTax,w.total,w.rate,w.withholdingDate],[0,0,0,null,null]);assert.match(w.notes.join(' '),/법인세.*비과세.*아닙니다/);}});
test('W5~W8 소액부징수 경계·세목별10원절사·배당0원',async()=>{
 for(const [taxBase,incomeTax,localTax,total,small] of [[7142,0,0,0,true],[7143,1000,100,1100,false],[123456,17280,1720,19000,false],[0,0,0,0,false]] as const){const w=(await result({cash:taxBase,taxBasis:0})).withholding!;assert.equal(w.status,'found');if(w.status==='found')assert.deepEqual([w.incomeTax,w.localTax,w.total,w.smallAmountExempt],[incomeTax,localTax,total,small]);}
});
test('특례·분할·기징수·대납·미확인일 때 배당금은 유지하고 세액만 보류',async()=>{
 for(const patch of [{withholdingTreatment:'special'},{withholdingTreatment:'unexpected'},{withholdingConfirmed:undefined},{withholdingConfirmed:false},{withholdingConfirmed:'true'},...['prior','split','company_borne','unknown',undefined].map(withholdingSettlement=>({withholdingSettlement}))]){const r=await result(patch as Partial<DividendInput>);assert.equal(r.summary.deemedDividend,50_000_000);assert.equal(r.withholding?.status,'not_available');assert.equal('total' in r.withholding!,false);}
});
test('기존 주소와 금액만 선택은 원천징수 생략, URL 참거짓은 엄격히 해석',async()=>{
 for(const withholdingTreatment of [undefined,'skip'] as const)assert.equal((await result({withholdingTreatment})).withholding?.status,'not_requested');
 const p=dividendInput(new URLSearchParams({withholdingTreatment:'standard',withholdingSettlement:'single',withholdingConfirmed:'maybe'}));assert.equal(p.withholdingTreatment,'standard');assert.equal((await result({withholdingConfirmed:p.withholdingConfirmed})).withholding?.status,'not_available');
});
test('지원 기간 경계와 개정 전후의 원천징수 근거 확인',async()=>{for(const incomeDate of ['2025-01-01','2026-01-01','2026-01-02','2026-07-01','2026-10-02']){const w=(await result({incomeDate})).withholding!;assert.equal(w.status,'found');if(w.status==='found'){assert.equal(w.total,7_700_000);assert.ok(w.cites.every(c=>c.effectiveDate<=incomeDate));}}});
test('큰 정수 원금에도 중간 곱셈을 부동소수점으로 반올림하지 않음',async()=>{const w=(await result({cash:9_000_000_000_000_001,taxBasis:0})).withholding!;assert.equal(w.status,'found');if(w.status==='found')assert.deepEqual([w.incomeTax,w.localTax],[1_260_000_000_000_000,126_000_000_000_000]);});
test('지방세 근거가 없으면 배당 금액은 유지하고 원천징수 합계를 만들지 않음',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'dividend-withholding-law-'));
 try{
  const manifest=JSON.parse(await readFile(path.join(DATA_DIR,'eflaw/manifest.json'),'utf8')).filter((v:any)=>['소득세법','소득세법 시행령'].includes(v.name)&&v.effectiveDate>='20240101');
  await mkdir(path.join(dir,'eflaw'),{recursive:true});await writeFile(path.join(dir,'eflaw/manifest.json'),JSON.stringify(manifest));
  for(const v of manifest){const dest=path.join(dir,'eflaw',v.file);await mkdir(path.dirname(dest),{recursive:true});await copyFile(path.join(DATA_DIR,'eflaw',v.file),dest);}
  const code="import {calcDeemedDividend} from './src/calc/deemedDividend.ts';console.log(JSON.stringify(await calcDeemedDividend("+JSON.stringify(base)+")));";
  const r=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',code],{cwd:path.resolve(import.meta.dirname,'..'),env:{...process.env,LAW_DATA_DIR:dir,ANTHROPIC_API_KEY:'',SEMANTIC:'off'},encoding:'utf8'}));
  assert.equal(r.summary.deemedDividend,50_000_000);assert.equal(r.withholding.reason,'article_missing');assert.equal('total' in r.withholding,false);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('국고금 법·시행령 중 하나라도 보유 시행본이 없으면 외부 링크로 대신 확정하지 않음',async()=>{
 const all=JSON.parse(await readFile(path.join(DATA_DIR,'eflaw/manifest.json'),'utf8'));
 for(const missing of ['국고금 관리법','국고금 관리법 시행령']){
  const dir=await mkdtemp(path.join(tmpdir(),'dividend-treasury-missing-'));
  try{
   const laws=['소득세법','소득세법 시행령','지방세법','지방세기본법','국고금 관리법','국고금 관리법 시행령'].filter(n=>n!==missing);
   const manifest=all.filter((v:any)=>laws.includes(v.name)&&v.effectiveDate>='20200101');
   await mkdir(path.join(dir,'eflaw'),{recursive:true});await writeFile(path.join(dir,'eflaw/manifest.json'),JSON.stringify(manifest));
   for(const v of manifest){const dest=path.join(dir,'eflaw',v.file);await mkdir(path.dirname(dest),{recursive:true});await copyFile(path.join(DATA_DIR,'eflaw',v.file),dest);}
   const code="import {calcDeemedDividend} from './src/calc/deemedDividend.ts';console.log(JSON.stringify(await calcDeemedDividend("+JSON.stringify(base)+")));";
   const r=JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',code],{cwd:path.resolve(import.meta.dirname,'..'),env:{...process.env,LAW_DATA_DIR:dir,ANTHROPIC_API_KEY:'',SEMANTIC:'off'},encoding:'utf8'}));
   assert.equal(r.summary.deemedDividend,50_000_000);assert.equal(r.withholding.reason,'article_missing');assert.equal('total' in r.withholding,false);
  }finally{await rm(dir,{recursive:true,force:true});}
 }
});
