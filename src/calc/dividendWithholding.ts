// 의제배당의 확인된 일반 과세·단일 정산만 지원한다. 기징수세액이나 회사 대납액을 추정하지 않는다.
import {getArticle} from '../corpus/lookup.ts';
import type {DividendInput,Cite,Step} from './deemedDividend.ts';
import type {DividendSource,DividendRef} from './dividendSupport.ts';

export type DividendWithholding = {status:'not_requested'} | {
  status:'not_available'; reason:'invalid_input'|'unsupported_case'|'article_missing'|'text_mismatch'; message:string;
} | {
  status:'found'|'not_subject'; taxBase:number; incomeTax:number; localTax:number; total:number;
  rate:number|null; withholdingDate:string|null; smallAmountExempt:boolean;
  steps:Step[]; cites:Cite[]; sources:DividendSource[]; notes:string[];
};
const won=(v:number)=>v.toLocaleString('ko-KR');
export async function calcDividendWithholding(input:DividendInput,taxBase:number,asOf:string):Promise<DividendWithholding>{
  const fail=(message:string,reason:'invalid_input'|'unsupported_case'='invalid_input'):DividendWithholding=>({status:'not_available',reason,message});
  if(input.withholdingTreatment===undefined||input.withholdingTreatment==='skip')return {status:'not_requested'};
  if(input.withholdingTreatment==='special')return fail('비실명·조세특례·감면·외국납부세액 공제 또는 신탁·조합을 통한 배분은 별도 검토가 필요합니다. 일반 원천징수세율을 적용하지 않았습니다.','unsupported_case');
  if(input.withholdingTreatment!=='standard')return fail('원천징수 계산 범위를 선택해 주세요.');
  const settlements:Record<string,string>={prior:'기징수 내역과 확정신고서를 확인해 중복 징수 여부부터 검토해 주세요.',split:'분할 지급·징수는 회차별 과세대상과 기존 징수액, 끝수 합산을 확인해야 합니다.',company_borne:'지급 법인이 세금을 부담하면 추가 소득과 세전 금액 역산을 별도로 검토해야 합니다.',unknown:'기존 징수·신고 여부와 세금 부담자를 먼저 확인해 주세요.'};
  if(input.withholdingSettlement!=='single')return fail(settlements[input.withholdingSettlement??'']??'한 명의 이번 의제배당 전액을 한 건으로 정산하는지 선택해 주세요.','unsupported_case');
  if(input.withholdingConfirmed!==true)return fail('직접 주주·실지명의·특례 적용 여부와 기징수/분할/회사 대납이 없는 정산 조건을 확인해 주세요.');
  const corporate=input.shareholder==='corporate';
  const refs:DividendRef[]=corporate?[
    {law:'법인세법',article:'제73조제1항',used:'내국법인 원천징수 대상은 이자와 열거된 투자신탁이익; 직접 의제배당은 비대상',words:['제16조제1항','제17조제1항제5호','투자신탁의이익']},
    {law:'지방세법',article:'제103조의29제1항',used:'법인세 원천징수에 연동하는 특별징수',words:['법인세를원천징수하는경우','100분의10']},
  ]:[
    {law:'소득세법',article:'제127조제1항제2호',used:'배당소득 원천징수 대상',words:['배당소득']},
    {law:'소득세법',article:'제129조제1항제2호',used:'특례가 없는 일반 배당소득 14%',words:['그밖의배당소득','100분의14']},
    {law:'소득세법',article:'제86조제1호',used:'배당소득 원천징수 소득세 1천원 미만 소액부징수',words:['1천원미만','제1호의이자소득']},
    {law:'소득세법 시행령',article:'제191조제1호',used:'의제배당은 제46조4·5호의 날에 지급한 것으로 보아 원천징수',words:['의제배당','제46조제4호또는제5호']},
    {law:'지방세법',article:'제103조의13제1항',used:'원천징수 소득세의 10% 특별징수',words:['소득세','100분의10']},
    {law:'지방세기본법',article:'제59조',used:'지방세 끝수 계산에 국고금 관리법47조 준용',words:['국고금관리법','제47조','준용']},
    {law:'국고금 관리법',article:'제47조제1항',used:'국세 수입의 10원 미만 끝수 계산',words:['10원미만','계산하지아니']},
    {law:'국고금 관리법 시행령',article:'제109조의2제1항',used:'분할 징수·수납의 합산 예외는 이번 단일 정산 범위에서 제외',words:['분할하여','최초의수입금또는지급금에합산']},
  ];
  const cites:Cite[]=[];
  for(const spec of refs){
    const r=await getArticle(spec.law,spec.article,asOf);
    if(r.status!=='found')return {status:'not_available',reason:'article_missing',message:`${spec.law} ${spec.article}의 해당 시행본을 확인하지 못해 원천징수 계산만 보류합니다.`};
    if(!spec.words.every(w=>(r.focus?.text??r.text).replace(/\s/g,'').includes(w)))return {status:'not_available',reason:'text_mismatch',message:`${spec.law} ${spec.article}의 원천징수 문언이 확인한 규칙과 달라 세액 계산을 보류합니다.`};
    const d=r.version.effectiveDate,effectiveDate=`${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)}`;
    cites.push({law:spec.law,article:spec.article,effectiveDate,cite:`${spec.law} ${spec.article} (${effectiveDate} 시행)`,used:spec.used});
  }
  if(corporate)return {status:'not_subject',taxBase,incomeTax:0,localTax:0,total:0,rate:null,withholdingDate:null,smallAmountExempt:false,steps:[],cites,sources:[],notes:['직접 주주인 내국법인의 이번 의제배당은 원천징수 대상이 아닙니다. 투자신탁·신탁재산·조합 등을 통한 배분과 구분한 결과입니다.','법인세가 비과세라는 뜻이 아닙니다. 익금 산입과 수입배당금 익금불산입, 법인세·법인지방소득세 신고는 별도로 검토해 주세요.']};
  // 소득세를 먼저 10원 단위로 처리한 후 지방소득세를 계산한다. 15.4% 일괄 적용 금지.
  const n=BigInt(taxBase),beforeSmall=Number(n*14n/1000n*10n);
  const smallAmountExempt=taxBase>0&&n*14n<100_000n;
  const incomeTax=smallAmountExempt?0:beforeSmall,localTax=Number(BigInt(incomeTax)/100n*10n),total=incomeTax+localTax;
  const notes=[
    '실지명의가 확인된 직접 주주의 일반 과세 의제배당 전액 한 건입니다. 비실명·비과세/감면·조세특례·외국납부세액 공제와 기징수·기신고·분할·회사 대납은 포함하지 않습니다.',
    '의제배당은 소득세법 시행령 제191조에 따라 확인한 귀속일에 지급한 것으로 보아 원천징수합니다. 실제 입금일이나 일반 이익처분 배당의 미지급 3개월 규칙으로 미루지 않습니다.',
    taxBase===0?'의제배당 금액이 0원이므로 원천징수세액도 0원입니다.':smallAmountExempt?'소득세 계산액이 1천원 미만으로 소액부징수입니다. 비과세 판정이나 지급명세서 제출 면제를 뜻하지 않습니다.':'소득세와 지방소득세 각각 10원 미만을 절사합니다. 소액부징수는 소득세에 먼저 적용합니다.',
    '원천징수는 최종 종합소득세가 아닙니다. 금융소득 합산, 배당가산·배당세액공제, 지급명세서 및 원천세·지방소득세 신고납부는 별도로 확인해 주세요.',
  ];
  if(input.event==='capitalization'||(input.propertyValue??0)>0)notes.push('주식·현물 지급으로 현금이 없거나 부족해도 원천징수 의무가 없어지는 것은 아닙니다. 주주에게 세액을 별도로 수납할 방법을 확인해 주세요. 현금 실수령액은 계산하지 않았습니다.');
  if(input.event==='liquidation')notes.push('청산의 중간 분배 때 이미 징수하거나 신고한 금액이 있으면 이 전액 계산을 다시 납부하지 마세요. 기징수·기신고 정산으로 바꾸어 별도 검토해야 합니다.');
  const steps:Step[]=[{key:'withholdingIncomeTax',label:'원천징수 소득세',amount:incomeTax,formula:`의제배당 ${won(taxBase)}원 × 14%, 10원 미만 절사${smallAmountExempt?' 후 1천원 미만 소액부징수':''}`},{key:'withholdingLocalTax',label:'특별징수 지방소득세',amount:localTax,formula:`원천징수 소득세 ${won(incomeTax)}원 × 10%, 10원 미만 절사`},{key:'withholdingTotal',label:'원천징수·특별징수 합계',amount:total,formula:`${won(incomeTax)} + ${won(localTax)}`}];
  return {status:'found',taxBase,incomeTax,localTax,total,rate:0.14,withholdingDate:asOf,smallAmountExempt,steps,cites,sources:[],notes};
}
