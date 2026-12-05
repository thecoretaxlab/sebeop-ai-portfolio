// 독립 금액: 3억 × 1% = 300만. 일반 한도 200만 / 해당 특례 300만.
// 지방교육세는 관할 확인 입력을 흉내 낸 값이며 감면 해석을 정답으로 확정하는 검사가 아니다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { calcAcquisitionTax, acqInputFromTool, type AcqInput } from "../src/calc/acquisitionTax.ts";
const base: AcqInput = { acquisitionDate: "2026-10-12", cause: "purchase", property: "house", value: 300_000_000, houseCount: 1, exclusiveArea: 60, firstHome: true, firstHomeType: "nonapartment", depopulationArea: false, firstHomeEducationTax: 0 };
async function reduction(changes: Partial<AcqInput>, expected: number) {
  const r=await calcAcquisitionTax({...base,...changes}); assert.equal(r.status,"found",JSON.stringify(r));
  if(r.status==="found") { assert.equal(r.summary.reduction,expected); assert.ok(r.notes.some(n=>n.includes('입력한 금액'))); } return r;
}
test("소형주택: 면적·가액 경계, 수도권, 아파트 제외", async()=>{
  await reduction({},3_000_000);
  await reduction({exclusiveArea:60.01},2_000_000);
  await reduction({firstHomeType:"apartment"},2_000_000);
  await reduction({value:600_000_000,metropolitan:true},3_000_000);
  await reduction({value:600_000_001,metropolitan:true},2_000_000);
  await reduction({value:300_000_001,metropolitan:false},2_000_000);
  await reduction({firstHomeType:"urban"},3_000_000);
  await reduction({firstHomeType:"multifamily",unitRegistered:true},3_000_000);
  await reduction({firstHomeType:"multifamily",unitRegistered:false},2_000_000);
});
test("인구감소지역 특례는 기준일 시행본에 있을 때만, 취득세 산출액 한도",async()=>{
  await reduction({firstHomeType:"apartment",exclusiveArea:84,depopulationArea:true},3_000_000);
  await reduction({acquisitionDate:"2025-06-01",firstHomeType:"apartment",exclusiveArea:84,depopulationArea:true},2_000_000);
  await reduction({value:200_000_000},2_000_000);
});
test("미확인 필수 조건·공동취득·모순 입력은 합계를 단정하지 않는다",async()=>{
  for(const change of [{depopulationArea:undefined},{firstHomeType:undefined},{firstHomeEducationTax:undefined},{firstHomeType:"multifamily",unitRegistered:undefined},{value:400_000_000,metropolitan:undefined},{wholeHouseValue:600_000_000},{wholeHouseValue:200_000_000},{firstHomeEducationTax:300_001},{firstHomeEducationTax:-1},{unitRegistered:"false"},{depopulationArea:"false"}]) {
    const r=await calcAcquisitionTax({...base,...change} as AcqInput); assert.equal(r.status,"not_available",JSON.stringify(change));
  }
});
test("공제(산출세액 > 한도) 사례는 확인값 없이 본문 산식으로 교육세를 계산하고, 면제(산출세액 ≤ 한도) 사례만 확인값을 요구한다",async()=>{
  const credit=await calcAcquisitionTax({...base,exclusiveArea:60.01,firstHomeEducationTax:undefined}); assert.equal(credit.status,"found",JSON.stringify(credit));
  if(credit.status==="found"){ assert.equal(credit.summary.reduction,2_000_000); assert.equal(credit.summary.educationTax,300_000); assert.equal(credit.summary.total,1_300_000); assert.ok(credit.notes.some(n=>n.includes("정액 공제"))); }
  const exempt=await calcAcquisitionTax({...base,firstHomeEducationTax:undefined}); assert.equal(exempt.status,"not_available"); if(exempt.status==="not_available"){ assert.deepEqual(exempt.fields,["firstHomeEducationTax"]); assert.match(exempt.message,/면제/); }
});
test("2026년 변경된 요건과 도구 입력 연결",async()=>{
  const r=await reduction({exclusiveArea:84},2_000_000);
  if(r.status==='found')assert.ok(r.notes.some(n=>n.includes('대한민국 국적')&&n.includes('종전')));
  const i=acqInputFromTool({first_home_type:'urban',unit_registered:false,depopulation_area:true,first_home_education_tax:0});
  assert.equal(i.firstHomeType,'urban');assert.equal(i.unitRegistered,false);assert.equal(i.depopulationArea,true);assert.equal(i.firstHomeEducationTax,0);
});
