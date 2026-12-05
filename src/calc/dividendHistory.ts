// 제한된 감자 이력: 같은 종류 액면주식의 매입/출자 → 무상주 → 양도 → 이번 감자.
// 분수는 끝까지 유지한다. 원 단위 반올림은 검토 화면의 표시이며 신고 끝수 규칙이 아니다.
import {normalizeDate} from '../corpus/corpus.ts';
import type {DividendInput,DividendResult} from './deemedDividend.ts';
import type {Prepared,DividendRef} from './dividendSupport.ts';

export interface ShareHistoryRow {date:string; kind:'purchase'|'earnings_bonus'|'premium_bonus'|'sale'; shares:number; amount?:number}
export interface ExactValue {numerator:string; denominator:string; rounded:number; exact:boolean}
export interface DividendHistoryResult {
 beforeShares:number; remainingShares:number; shortShares:ExactValue; shortRedeemed:ExactValue; allocationShares:ExactValue;
 beforeBasis:ExactValue; redeemedBasis:ExactValue; remainingBasis:ExactValue; difference:ExactValue; deemedDividend:ExactValue;
 displayRounding:'nearest_won_only';
 adjustment?:{account:'주식';direction:'익금산입'|'손금산입'|'조정 없음';disposition:'유보'|'△유보'|'없음';amount:ExactValue;formula:string};
}
type Q={n:bigint;d:bigint};
const gcd=(a:bigint,b:bigint):bigint=>{a=a<0n?-a:a;while(b){[a,b]=[b,a%b];}return a;};
const q=(n:bigint,d=1n):Q=>{if(d<=0n)throw Error('invalid denominator');const g=gcd(n,d);return {n:n/g,d:d/g};};
const add=(a:Q,b:Q)=>q(a.n*b.d+b.n*a.d,a.d*b.d);
const sub=(a:Q,b:Q)=>q(a.n*b.d-b.n*a.d,a.d*b.d);
const mul=(a:Q,b:Q)=>q(a.n*b.n,a.d*b.d);
const div=(a:Q,b:Q)=>q(a.n*b.d,a.d*b.n);
const cmp=(a:Q,b:Q)=>a.n*b.d-b.n*a.d;
const min=(a:Q,b:Q)=>cmp(a,b)<=0n?a:b;
const zero=q(0n),limit=BigInt(Number.MAX_SAFE_INTEGER);
const safe=(x:unknown,min=0):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=min;
function view(a:Q):ExactValue {
 const abs=a.n<0n?-a.n:a.n,rounded=(2n*abs+a.d)/(2n*a.d)*(a.n<0n?-1n:1n);
 return {numerator:String(a.n),denominator:String(a.d),rounded:Number(rounded),exact:a.d===1n};
}
const expr=(a:Q)=>a.d===1n?Number(a.n).toLocaleString('ko-KR'):`${a.n} ÷ ${a.d}`;
function anniversary(date:string){const [y,m,d]=date.split('-').map(Number),last=new Date(Date.UTC(y+2,m,0)).getUTCDate();return `${y+2}-${String(m).padStart(2,'0')}-${String(Math.min(d,last)).padStart(2,'0')}`;}

export function prepareDividendHistory(input:DividendInput,asOf:string):Prepared|Extract<DividendResult,{status:'not_available'}>{
 const fail=(message:string,unsupported=false):Extract<DividendResult,{status:'not_available'}>=>({status:'not_available',reason:unsupported?'unsupported_case':'invalid_input',message});
 const personal=input.shareholder==='individual';
 if(input.event!=='redemption'||!['ordinary','bonus'].includes(input.basisReview??''))return fail('취득·변동 내역 계산은 일반 매입·출자와 이익준비금·일반 주식발행초과금 무상주를 거친 감자만 지원합니다.',true);
 if(input.shareKind!=='par'||!safe(input.parValue,1))return fail('이력 계산은 액면주식만 지원합니다. 1주당 액면가액을 확인해 주세요.',true);
 if(input.specialFactsConfirmed!==true)return fail('같은 종류 주식의 전체 취득·양도 내역, 무상주 재원과 지분비례 배정, 다른 세무상 가액 조정이 없음을 확인해 주세요.');
 if(!personal&&(input.corporateKind!=='ordinary'||input.valuationMethod!=='total_average'))return fail('일반 내국법인의 총평균법 취득가액만 지원합니다. 투자회사등·다른 평가방법·평가손익 조정은 별도 검토해 주세요.',true);
 if(!safe(input.cash)||!safe(input.propertyValue)||!safe(input.affectedShares,1)||BigInt(input.cash)+BigInt(input.propertyValue)>limit)return fail('대가·현물 평가액과 소각 수를 정확한 정수로 입력해 주세요.');
 const proceeds=q(BigInt(input.cash)+BigInt(input.propertyValue));
 if(input.bookGain!==undefined&&(!safe(input.bookGain,-Number.MAX_SAFE_INTEGER)||personal||input.bookGain>Number(proceeds.n)))return fail('장부 처분손익은 법인만 입력합니다. 처분손실은 음수이며 이익이 감자 대가보다 클 수 없습니다.');
 const rows=input.shareHistory;
 if(!Array.isArray(rows)||!rows.length||rows.length>30)return fail('취득·변동 내역을 날짜순으로 1~30건 입력해 주세요.');
 let shares=0n,basis=zero,short=zero,previous='',sold=false;
 const refs:DividendRef[]=[],notes:string[]=[];
 const law=personal?'소득세법':'법인세법',decree=law+' 시행령';
 refs.push({law:decree,article:personal?'제27조제2항':'제14조제2항',used:'비과세 무상주와 구주식의 취득가액 배분',words:['신','구주식','장부가액']});
 refs.push({law:decree,article:personal?'제27조제3항':'제14조제3항',used:personal?'일반 발행초과금 무상주의 단기소각 제외':'단기소각 무상주 우선 소각·취득가액0·중간 처분 비례배분',words:personal?['주식발행액면초과액','제외']:['2년이내','0','비례','소각후']});
 for(let i=0;i<rows.length;i++){
  const row=rows[i],date=typeof row?.date==='string'?normalizeDate(row.date):undefined;
  if(!row||Object.keys(row).some(k=>!['date','kind','shares','amount'].includes(k))||!date||date>asOf||date<previous||!safe(row.shares,1))return fail(`${i+1}번째 내역의 날짜·수량·입력 항목을 확인해 주세요. 날짜순이며 감자일까지의 내역이어야 합니다.`);
  if(!['purchase','earnings_bonus','premium_bonus','sale'].includes(row.kind))return fail('재평가·합병·분할·자기주식 관련 무상주 등 다른 취득 경로는 이번 이력 계산에서 지원하지 않습니다.',true);
  previous=date;const count=BigInt(row.shares);
  if(row.kind==='sale'){
   if(row.amount!==undefined)return fail('중간 양도에는 수량만 입력합니다. 양도가액을 취득가액으로 사용하지 않습니다.');
   if(count>=shares)return fail('중간 양도 후 이번 감자에 사용할 주식이 남아 있어야 합니다. 양도 수량을 확인해 주세요.');
   const ratio=q(shares-count,shares);basis=mul(basis,ratio);short=mul(short,ratio);shares-=count;sold=true;continue;
  }
  if(sold)return fail('양도 후 다시 취득하거나 무상주를 받은 이력은 평가방법과 연도별 취득가액을 추가 검토해야 합니다. 이번에는 취득 완료 후 양도한 내역만 지원합니다.',true);
  if(row.kind==='purchase'){
   if(!safe(row.amount))return fail(`${i+1}번째 매입·출자의 실제 취득금액 합계를 입력해 주세요.`);
   basis=add(basis,q(BigInt(row.amount)));
  }else{
   if(!shares||row.amount!==undefined)return fail('무상주 이전의 보유 주식이 필요합니다. 무상주 취득금액은 재원·액면가액으로 계산하므로 별도로 넣지 않습니다.');
   if(date<'2024-01-01')return fail('이번 무상주 이력은 2024년 이후 배정분만 검증했습니다. 이전 배정은 당시 규정을 별도로 확인해 주세요.',true);
   refs.push({law,article:personal?'제17조제2항제2호':'제16조제1항제2호',asOf:date,used:`${date} 무상주 배정 당시 과세 재원 구분`,words:['잉여금','자본준비금']});
   if(row.kind==='earnings_bonus'){
    basis=add(basis,q(count*BigInt(input.parValue)));
    refs.push({law:decree,article:personal?'제27조제1항':'제14조제1항',asOf:date,used:`${date} 과세 무상주의 액면가액`,words:['액면가액']});
   }else{
    refs.push({law:'법인세법',article:'제17조제1항제1호',asOf:date,used:`${date} 일반 발행초과금; 채무 출자전환 등 예외 재원 제외`,words:['주식발행액면초과액','시가를초과']});
    refs.push({law:decree,article:personal?'제27조제4항':'제12조제1항',asOf:date,used:`${date} 비과세 자본준비금과 제외 재원`,words:['제17조제1항','제외']});
    if(!personal){const end=anniversary(date);if(asOf===end)return fail('무상주 취득일의 2주년과 감자일이 같습니다. 초일 산입 등 기간 계산을 별도로 확인해야 하므로 이 경계일은 자동 계산하지 않습니다.',true);if(asOf<end)short=add(short,q(count));}
   }
  }
  shares+=count;if(shares>limit||cmp(basis,q(limit))>0n)return fail('주식 수나 취득금액 합계가 정확히 표시할 수 있는 범위를 넘습니다.');
 }
 const cancelled=q(BigInt(input.affectedShares));if(BigInt(input.affectedShares)>shares)return fail('감자 수량이 중간 양도 후 보유 수량보다 많습니다.');
 const shortRedeemed=min(short,cancelled),regular=sub(cancelled,shortRedeemed),allocation=sub(q(shares),short);
 const redeemed=regular.n===0n?zero:mul(basis,div(regular,allocation));
 const remaining=sub(basis,redeemed),difference=sub(proceeds,redeemed),dividend=difference.n>0n?difference:zero;
 // 소각 전 배분 총액과 소각 후 이월 가액 보존. 같은 오답 단가를 재사용하지 않는다.
 if(allocation.n>0n&&cmp(mul(div(basis,allocation),allocation),basis)!==0n)throw Error('basis allocation mismatch');
 if(cmp(add(redeemed,remaining),basis)!==0n)throw Error('basis conservation mismatch');
 // 표시값은 "대가 − 소각분 취득가액 = 차액"이 원 단위에서도 맞아야 한다. 정확히 .5가 남으면 따로 반올림한 두 값이 1원 어긋나므로(0.5 → 1, 9.5 → 10),
 // 차액 · 의제배당을 반올림하고 소각분 취득가액 표시값은 대가 − 차액 표시값으로 둔다(분수는 그대로 보존).
 const differenceView=view(difference),redeemedView={...view(redeemed),rounded:Number(proceeds.n)-differenceView.rounded};
 const history:DividendHistoryResult={beforeShares:Number(shares),remainingShares:Number(shares)-input.affectedShares,shortShares:view(short),shortRedeemed:view(shortRedeemed),allocationShares:view(allocation),beforeBasis:view(basis),redeemedBasis:redeemedView,remainingBasis:view(remaining),difference:differenceView,deemedDividend:view(dividend),displayRounding:'nearest_won_only'};
 if(input.bookGain!==undefined){
  if(difference.n<0n)notes.push('감자 대가가 취득가액보다 작아 손실의 세무처리를 별도 검토해야 합니다. 장부손익과의 유보 조정액은 확정하지 않았습니다.');
  else{
   const signed=sub(dividend,q(BigInt(input.bookGain))),abs=q(signed.n<0n?-signed.n:signed.n,signed.d);
   if(cmp(abs,q(limit))>0n)return fail('조정 금액이 정확히 표시할 수 있는 범위를 넘습니다.');
   history.adjustment={account:'주식',direction:signed.n>0n?'익금산입':signed.n<0n?'손금산입':'조정 없음',disposition:signed.n>0n?'유보':signed.n<0n?'△유보':'없음',amount:view(abs),formula:`의제배당 (${expr(dividend)}) − 장부 처분손익 ${input.bookGain.toLocaleString('ko-KR')}원`};
  }
 }
 if(!personal){
  refs.push({law:'법인세법',article:'제18조의2제2항제8호',used:'자본 감소 의제배당의 수입배당금 익금불산입 배제',words:['자본의감소','수입배당금액']},{law:'법인세법 시행령',article:'제17조의2제5항제1호',used:'자본 감소에 따른 법16조1항1호 금액의 배제',words:['제16조제1항제1호','자본의감소']});
  notes.push('이번 거래는 자본 감소에 따른 감자로 확인한 계산입니다. 법인세법18조의2제2항8호·시행령17조의2제5항1호에 따라 수입배당금 익금불산입을 적용하지 않습니다. 자본 감소 없는 이익소각은 이력 계산 대상에서 제외합니다.');
 }
 notes.push('금액 표시는 최종 원 단위 반올림이며 정확한 분수값을 함께 보존합니다. 주당 단가를 먼저 반올림하지 않았습니다. 표시값을 신고의 법정 끝수 규칙으로 사용하지 마세요.');
 notes.push('같은 종류·액면가액 변동 없는 주식, 일반 매입·출자와 2024년 이후 이익준비금/일반 발행초과금 무상주, 모든 취득이 끝난 뒤의 양도만 반영했습니다. 다른 세무상 평가 조정·특정 주식 개별 입증·불균등 배정·자기주식 보유·혼합 재원은 제외합니다. 전기 세무조정은 적정하게 반영되었다는 확인이 필요합니다.');
 if(personal)notes.push('일반 주식발행초과금 자본전입 주식은 소득세법 시행령27조3항의 단기소각 대상에서 제외했습니다. 매매·단기투자 사업자가 아닌 개인을 대상으로 합니다.');
 const unique=refs.filter((v,i,a)=>a.findIndex(x=>x.law===v.law&&x.article===v.article&&x.asOf===v.asOf)===i);
 return {status:'prepared',taxBasis:history.redeemedBasis.rounded,history,notes,refs:unique,sources:[],steps:[
  {key:'historyBasis',label:'감자 직전 세무상 취득가액',amount:history.beforeBasis.rounded,formula:`${Number(shares).toLocaleString('ko-KR')}주 / 정확한 금액 ${expr(basis)}원`},
  {key:'historyAllocation',label:'소각분 취득가액 배분',amount:history.redeemedBasis.rounded,formula:`취득가액 (${expr(basis)}) × 일반 소각분 (${expr(regular)})주 ÷ 배분 대상 (${expr(allocation)})주. 우선 소각 (${expr(shortRedeemed)})주의 취득가액은 0원`},
  {key:'historyRemaining',label:'감자 후 남은 주식의 세무상 가액',amount:history.remainingBasis.rounded,formula:`잔존 ${history.remainingShares.toLocaleString('ko-KR')}주 / 정확한 금액 ${expr(remaining)}원`},
  ...(history.adjustment?[{key:'historyAdjustment',label:`${history.adjustment.direction} 주식 (${history.adjustment.disposition})`,amount:history.adjustment.amount.rounded,formula:history.adjustment.formula}]:[]),
 ]};
}
