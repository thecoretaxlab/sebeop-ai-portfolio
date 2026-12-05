// 한 거래의 확인된 주주별 금액을 기존 1인 계산기에 넘긴다. 지분율 배분이나 총액 재계산은 하지 않는다.
import {calcDeemedDividend,dividendInput,type DividendInput,type DividendResult} from './deemedDividend.ts';
import {normalizeDate} from '../corpus/corpus.ts';
export interface DividendBatchInput {
  shared:{event:'redemption'|'liquidation';incomeDate:string;domesticIssuer:boolean;factsConfirmed:boolean;uniqueShareholdersConfirmed:boolean};
  rows:{code:string;shareholder:DividendInput['shareholder'];basisReview:DividendInput['basisReview'];cash:number;propertyValue:number;taxBasis:number;withholdingTreatment:DividendInput['withholdingTreatment'];withholdingSettlement:DividendInput['withholdingSettlement'];withholdingConfirmed:boolean}[];
}
export type BatchRow={code:string;input:DividendInput;result:DividendResult};
type Money={deemedDividend:number;incomeTax:number;localTax:number;total:number};
export type DividendBatchResult={status:'found';batch:true;asOf:string;input:DividendBatchInput;rows:BatchRow[];summary:{participantCount:number;calculatedCount:number;withholdingCount:number;heldCount:number;deemedDividend:number|null;incomeTax:number|null;localTax:number|null;total:number|null};partial:Money;notes:string[];cites:[]}|{status:'not_available';reason:'invalid_input'|'unsupported_case';message:string};
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const moneyFields=['cash','propertyValue','taxBasis'] as const;
const isChoice=(v:unknown,choices:string[])=>typeof v==='string'&&choices.includes(v);
/** 허용한 구조화 항목만 받는다. 자유 메모·실명·여분 속성은 받지 않는다. */
export function parseDividendBatch(raw:unknown):DividendBatchInput|string{
  if(!object(raw)||!object(raw.shared)||!Array.isArray(raw.rows)||raw.rows.length<1||raw.rows.length>50)return '같은 거래의 주주를 1~50행으로 입력해 주세요.';
  if(Object.keys(raw).some(k=>!['shared','rows'].includes(k)))return '일괄 계산 요청에 허용되지 않은 항목이 있습니다.';
  const s=raw.shared,sharedKeys=['event','incomeDate','domesticIssuer','factsConfirmed','uniqueShareholdersConfirmed'];
  if(Object.keys(s).some(k=>!sharedKeys.includes(k)))return '공통 조건에 허용되지 않은 항목이 있습니다.';
  if(!isChoice(s.event,['redemption','liquidation']))return '일괄 계산은 감자·소각과 확정된 청산의 확인한 취득가액 직접 입력만 지원합니다.';
  // 귀속일은 모양(YYYY-MM-DD)만이 아니라 실제 있는 날짜여야 한다(2025-02-30 · 2025-13-01 거부) — 정규화한 값을 asOf · 각 행에 쓴다
  const incomeDate=typeof s.incomeDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s.incomeDate)?normalizeDate(s.incomeDate):undefined;
  if(!incomeDate||![s.domesticIssuer,s.factsConfirmed,s.uniqueShareholdersConfirmed].every(x=>x===true))return '귀속일(실제 있는 날짜)·내국법인 지급·증빙 확인·한 주주 한 행 여부를 확인해 주세요.';
  const rows:DividendBatchInput['rows']=[],codes=new Set<string>();
  const allowed=['code','shareholder','basisReview',...moneyFields,'withholdingTreatment','withholdingSettlement','withholdingConfirmed'];
  for(const [i,v]of raw.rows.entries()){
    if(!object(v)||Object.keys(v).some(k=>!allowed.includes(k)))return `${i+1}행의 입력 항목을 확인해 주세요.`;
    if(typeof v.code!=='string'||!/^S[0-9]{3}$/.test(v.code)||codes.has(v.code))return `${i+1}행의 주주코드는 S001 형식의 서로 다른 코드여야 합니다. 같은 주주는 한 행에 합쳐 주세요.`;
    codes.add(v.code);
    if(!isChoice(v.shareholder,['individual','corporate','nonresident'])||!isChoice(v.basisReview,['ordinary','unknown','bonus','gift_inheritance','option','reorganization']))return `${v.code}: 주주 구분·취득 이력을 선택해 주세요.`;
    if(moneyFields.some(k=>typeof v[k]!=='number'||!Number.isSafeInteger(v[k])||Number(v[k])<0))return `${v.code}: 현금·현물·취득가액은 빠짐없이 0 이상 정수 원으로 입력해 주세요.`;
    if(!isChoice(v.withholdingTreatment,['standard','special','skip'])||!isChoice(v.withholdingSettlement,['single','prior','split','company_borne','unknown'])||typeof v.withholdingConfirmed!=='boolean')return `${v.code}: 원천징수 조건을 확인해 주세요.`;
    rows.push(v as unknown as DividendBatchInput['rows'][number]);
  }
  return {shared:{...(s as unknown as DividendBatchInput['shared']),incomeDate},rows};
}
export async function calcDividendBatch(input:DividendBatchInput):Promise<DividendBatchResult>{
  const valid=parseDividendBatch(input);if(typeof valid==='string')return {status:'not_available',reason:'invalid_input',message:valid};
  const rows:BatchRow[]=[],sum={deemedDividend:0n,incomeTax:0n,localTax:0n,total:0n};let calculatedCount=0,withholdingCount=0;
  for(const r of valid.rows){
    const p=new URLSearchParams(Object.entries({...valid.shared,...r,basisMethod:'direct'}).filter(([,v])=>v!==undefined).map(([k,v])=>[k,String(v)]));
    const one=dividendInput(p),result=await calcDeemedDividend(one);rows.push({code:r.code,input:one,result});
    if(result.status==='found'){
      calculatedCount++;sum.deemedDividend+=BigInt(result.summary.deemedDividend);
      const w=result.withholding;if(w?.status==='found'||w?.status==='not_subject'){withholdingCount++;sum.incomeTax+=BigInt(w.incomeTax);sum.localTax+=BigInt(w.localTax);sum.total+=BigInt(w.total);}
    }
  }
  if(Object.values(sum).some(v=>v>BigInt(Number.MAX_SAFE_INTEGER)))return {status:'not_available',reason:'unsupported_case',message:'합계가 정확하게 표현할 수 있는 금액 범위를 넘었습니다. 거래 자료를 별도로 검토해 주세요.'};
  // 모든 행이 보류면 "계산한 것 없음"이다 — 합계 null의 found로 저장하지 않고 첫 행의 사유를 돌려준다
  if(calculatedCount===0){
    const held=rows.map(r=>r.result).filter(r=>r.status==='not_available');
    return {status:'not_available',reason:held.every(r=>r.reason==='invalid_input')?'invalid_input':'unsupported_case',message:`입력한 주주 ${rows.length}명 모두 계산을 보류했습니다. ${rows[0].code}: ${held[0]?.message??''}`};
  }
  const partial=Object.fromEntries(Object.entries(sum).map(([k,v])=>[k,Number(v)])) as Money,all=valid.rows.length;
  return {status:'found',batch:true,asOf:valid.shared.incomeDate,input:valid,rows,partial,summary:{participantCount:all,calculatedCount,withholdingCount,heldCount:all-withholdingCount,deemedDividend:calculatedCount===all?partial.deemedDividend:null,incomeTax:withholdingCount===all?partial.incomeTax:null,localTax:withholdingCount===all?partial.localTax:null,total:withholdingCount===all?partial.total:null},cites:[],notes:[
    '의제배당 계산명세서(검토용)입니다. 지급명세서·원천징수영수증·홈택스/위택스 전자신고 파일이 아닙니다.',
    '입력한 주주만의 합계입니다. 주주 전원을 입력했는지 주주명부·결의서·지급 내역과 대조하세요. 같은 주주는 코드를 달리해 여러 행으로 나누지 마세요.',
    '의제배당과 소액부징수·끝수는 주주별로 계산한 뒤 합산했습니다. 다른 주주의 음수 차액과 상계하지 않습니다.',
    '보류 또는 원천징수 미계산 행이 있으면 해당 전체 합계는 미확정입니다. 계산된 주주의 소계만으로 전체 신고 금액을 정하지 마세요.',
    '감자·소각은 대상분 취득가액, 청산은 중간 분배를 포함한 최종 분배총액과 전체 보유분 취득가액을 사용합니다. 세무상 확인한 취득가액을 입력하며 지분율로 자동 배분하지 않습니다.',
    '현물 지급 등으로 현금이 부족하면 세액 수납 방법을 별도로 확인하세요. 현금 실수령액이나 회사 대납액은 계산하지 않습니다.',
  ]};
}
