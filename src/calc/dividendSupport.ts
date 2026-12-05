// 의제배당의 제한된 취득가액·자본전입 보조. 적격/실질 판단을 숫자로 추정하지 않는다.
import {prepareDividendHistory,type DividendHistoryResult} from './dividendHistory.ts';
import {normalizeDate} from '../corpus/corpus.ts';
import type {DividendInput, DividendResult, Step} from './deemedDividend.ts';
export interface DividendRef {law:string; article:string; used:string; words:string[]; asOf?:string}
export interface DividendSource {title:string; url:string; used:string}
export interface DividendChecklist {title:string; items:string[]}
type Missing = Extract<DividendResult,{status:'not_available'}>;
export interface Prepared {history?:DividendHistoryResult;status:'prepared'; taxBasis:number; shareValue?:number; steps:Step[]; notes:string[]; refs:DividendRef[]; sources:DividendSource[]}
const won=(n:number)=>n.toLocaleString('ko-KR');
const safe=(v:unknown,min=0):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min;
const fail=(message:string,fields?:string[],reason:Missing['reason']='invalid_input'):Missing=>({status:'not_available',reason,message,...(fields&&{fields})});
const unsupported=(message:string):Missing=>fail(message,undefined,'unsupported_case');
const source:DividendSource={title:'국세청 서면인터넷방문상담1팀-711 (2008.5.26.)',url:'https://taxlaw.nts.go.kr/qt/USEQTA002P.do?ntstDcmId=010000000000048568',used:'매매·단기투자 사업자가 아닌 개인의 감자 주식 취득가액 산정방법. 특례 주식은 제외'};
function exact(n:bigint,d:bigint):number|Missing {
  if(n%d!==0n)return unsupported(`대상 금액에 원 미만이 남습니다(${n.toString()} ÷ ${d.toString()}원). 이번 계산기는 이를 임의로 절사하거나 반올림하지 않습니다. 원 미만 처리 기준을 확인해 별도 계산명세에 반영해 주세요.`);
  const amount=n/d;
  return amount>BigInt(Number.MAX_SAFE_INTEGER)?fail('계산 금액이 정확히 표시할 수 있는 정수 범위를 넘습니다.'):Number(amount);
}

export function prepareDividend(input:DividendInput,asOf:string):Prepared|Missing {
  const out:Prepared={status:'prepared',taxBasis:0,steps:[],notes:[],refs:[],sources:[]};
  const personal=input.shareholder==='individual';
  if(input.event==='capitalization') {
    if(input.capitalizationType!=='reserve')return unsupported('이번 자본전입 계산은 이익잉여금의 자본전입만 지원합니다. 상법 제462조의2에 따른 주식배당은 발행금액과 수입시기 규정을 별도로 적용해야 합니다. 결의서에서 거래 방식을 먼저 확인해 주세요.');
    if(input.capitalSource!=='earnings')return unsupported('재무제표와 자본전입 결의서에서 재원을 확인해 주세요. 자본준비금·재평가적립금·혼합 재원은 과세 예외와 자기주식 관련 지분 증가를 나누어 검토해야 하므로 이번에는 계산을 보류합니다.');
    if(!personal && input.corporateKind!=='ordinary')return unsupported('주주 법인이 법인세법 제51조의2제1항제2호의 투자회사등이면 주식가액을 0으로 평가하는 특례가 있습니다. 일반 내국법인인지 확인되지 않아 기본 계산을 보류합니다.');
    if(input.specialFactsConfirmed!==true)return fail('결의서·재원 명세·주주명부로 이익잉여금 단일 재원, 자기주식 없음, 같은 종류 주식의 지분비례 배정을 확인해 주세요.',['specialFactsConfirmed']);
    if(!safe(input.receivedShares,1))return fail('본인이 배정받는 주식 수를 1 이상의 정수로 입력해 주세요.',['receivedShares']);
    const decree=personal?'소득세법 시행령':'법인세법 시행령';
    let value:number|Missing;
    if(input.shareKind==='par'){
      if(!safe(input.parValue,1))return fail('1주당 액면가액을 1원 이상의 정수로 입력해 주세요.',['parValue']);
      value=exact(BigInt(input.receivedShares)*BigInt(input.parValue),1n);
      if(typeof value!=='number')return value;
      out.steps.push({key:'shareValue',label:'배정 주식 평가액',amount:value,formula:`${won(input.receivedShares)}주 × 액면 ${won(input.parValue)}원`});
    }else if(input.shareKind==='no_par'){
      if(!safe(input.capitalTransferred,1)||!safe(input.totalNewShares,1)||input.receivedShares>input.totalNewShares)return fail('이번 자본전입액과 신규발행 총수를 확인해 주세요. 본인 배정 수는 신규발행 총수를 초과할 수 없습니다.',['capitalTransferred','totalNewShares','receivedShares']);
      value=exact(BigInt(input.capitalTransferred)*BigInt(input.receivedShares),BigInt(input.totalNewShares));
      if(typeof value!=='number')return value;
      out.steps.push({key:'shareValue',label:'배정 무액면주식 평가액',amount:value,formula:`이번 전입액 ${won(input.capitalTransferred)}원 × 본인 ${won(input.receivedShares)}주 ÷ 신규 총 ${won(input.totalNewShares)}주`});
      out.refs.push({law:decree,article:personal?'제27조제6항':'제14조제4항',used:'무액면주식의 이번 자본전입액·신규발행 수 기준 평가',words:['자본금','전입한금액','신규로발행한주식수']});
    }else return fail('액면주식인지 무액면주식인지 선택해 주세요.',['shareKind']);
    out.shareValue=value;
    out.notes.push('이익잉여금만 자본전입하고 자기주식 없이 같은 종류 주식을 지분비례 배정한 경우입니다. 상법상 주식배당·혼합 재원·불균등 배정은 이 결과를 적용하지 않습니다.');
    out.notes.push('이번에 받은 주식의 평가액이 의제배당 금액입니다. 종전 보유 주식의 취득가액을 공제하지 않습니다. 향후 이 주식을 처분·소각할 때의 취득가액은 별도로 관리해야 합니다.');
    return out;
  }
  if(!['ordinary','unknown','bonus','gift_inheritance','option','reorganization'].includes(input.basisReview??''))return fail('주식 취득가액의 별도 검토 사유를 선택해 주세요.',['basisReview']);
  const method=input.basisMethod===undefined?'direct':input.basisMethod;
  if(method==='history')return prepareDividendHistory(input,asOf);
  if(!['direct','average','par'].includes(method))return fail('취득가액 계산 방식을 선택해 주세요.',['basisMethod']);
  if(method==='direct'){
    if(input.basisReview!=='ordinary'){
      const messages:Record<string,string>={
        unknown:'취득가액을 확인하지 못한 경우 0원으로 계산하지 않습니다. 개인 주주는 취득가액 계산 방식에서 액면가액 적용을 선택하고 적용 요건을 확인해 주세요.',
        bonus:'무상주 배정 결의서·재원 명세·배정일·이후 양도 내역이 필요합니다. 2년 이내 단기소각 여부와 취득가액 배분을 확인하기 전에는 일반 매입분과 합산하지 않습니다.',
        gift_inheritance:'증여·상속 당시 평가자료와 신고서, 이후 매입·소각 결의 및 대금 흐름을 확인해 주세요. 특히 증여 후 소각은 거래 실질과 취득가액을 함께 검토해야 합니다.',
        option:'주식매수선택권 약정·행사일·행사가액·행사 당시 시가·특례 적용 내역을 확인해 주세요. 벤처기업 특례 여부를 확인하지 않고 실제 납입액만 차감하지 않습니다.',
        reorganization:'합병·분할 계약, 교부 주식·금전 명세, 종전 취득가액과 적격 여부를 확인해 주세요. 재편 후 취득가액을 별도로 검증해야 합니다.',
      };
      return unsupported(messages[input.basisReview!]);
    }
    if(!safe(input.taxBasis))return fail('확인한 취득가액을 0 이상의 원 단위 정수로 입력해 주세요. 모르면 0을 쓰지 마세요.',['taxBasis']);
    out.taxBasis=input.taxBasis;return out;
  }
  if(!personal)return unsupported('총평균 보조와 취득가액 불분명 시 액면 대체는 이번 버전에서 개인 주주만 지원합니다. 법인은 신고 평가방법과 세무조정을 확인한 취득가액을 직접 입력해 주세요.');
  if(input.specialFactsConfirmed!==true)return fail('취득자료와 주식변동 내역을 확인한 뒤 선택한 계산 방식의 적용 조건에 체크해 주세요.',['specialFactsConfirmed']);
  if(!safe(input.affectedShares,1))return fail('소각·감소 대상 수 또는 청산 시 전체 보유 수를 1 이상의 정수로 입력해 주세요.',['affectedShares']);
  if(method==='average') {
    if(input.basisReview!=='ordinary'||input.event!=='redemption')return unsupported('총평균 보조는 중간 처분·수량 변동이 없는 일반 개인의 매입·출자 주식 감자만 지원합니다. 청산 또는 무상주·증여·상속·옵션·재편 취득분은 별도 검토해 주세요.');
    const lots=input.acquisitionLots;
    if(!Array.isArray(lots)||lots.length<1||lots.length>50)return fail('취득 내역을 1~50건 입력해 주세요. 각 건의 취득일·주식 수·취득금액이 필요합니다.',['acquisitionLots']);
    let shares=0n,amount=0n;
    for(let i=0;i<lots.length;i++){
      const lot=lots[i], d=typeof lot?.date==='string'?normalizeDate(lot.date):undefined;
      // shareHistory · 일괄 입력과 같이 허용 항목 밖(실명 · 메모 등)은 거부한다 — 결과 · 계산 원본 저장에 그대로 남기 때문
      if(!lot||typeof lot!=='object'||Object.keys(lot).some(k=>!['date','shares','amount'].includes(k)))return fail(`${i+1}번째 취득 내역에 허용되지 않은 항목이 있습니다. 취득일 · 주식 수 · 취득금액만 입력해 주세요.`,['acquisitionLots']);
      if(!d||d>asOf||!safe(lot.shares,1)||!safe(lot.amount))return fail(`${i+1}번째 취득 내역을 확인해 주세요. 취득일은 귀속일 이하여야 하며 주식 수는 양의 정수, 취득금액은 0 이상의 원 단위 정수입니다.`,['acquisitionLots']);
      shares+=BigInt(lot.shares);amount+=BigInt(lot.amount);
    }
    if(shares>BigInt(Number.MAX_SAFE_INTEGER)||amount>BigInt(Number.MAX_SAFE_INTEGER))return fail('취득 내역 합계가 정확히 표시할 수 있는 정수 범위를 넘습니다.',['acquisitionLots']);
    if(BigInt(input.affectedShares)>shares)return fail('소각할 주식 수가 취득 내역의 전체 주식 수보다 많습니다.',['affectedShares']);
    const basis=exact(amount*BigInt(input.affectedShares),shares);if(typeof basis!=='number')return basis;
    out.taxBasis=basis;
    out.steps.push({key:'acquisitionTotal',label:'취득 내역 금액 합계',amount:Number(amount),formula:`동일 종류 주식 ${won(Number(shares))}주의 실제 취득금액 합계`});
    out.notes.push('총평균 보조는 매매·단기투자 사업자가 아닌 개인이 같은 종류의 일반 매입·출자 주식만 보유하고 중간 양도·증여·감자·무상주 등 수량·가액 변동이 없음을 확인한 계산입니다. 주당 단가를 먼저 반올림하지 않았습니다.');
    out.sources.push(source);
    out.refs.push({law:'소득세법 시행령',article:'제27조제3항',used:'단기소각주식 특례를 일반 평균 계산에서 제외',words:['2년이내','먼저','취득가액']});
    out.steps.push({key:'basisCalculation',label:'총평균으로 계산한 소각분 취득가액',amount:basis,formula:`${won(Number(amount))}원 × 소각 ${won(input.affectedShares)}주 ÷ 전체 ${won(Number(shares))}주`});
    return out;
  }
  if(input.basisReview!=='unknown')return unsupported('액면가액 대체는 취득가액이 불분명한 개인 주주에게만 적용합니다. 실제 취득가액을 알거나 별도 취득 특례가 있으면 이 방식을 사용하지 않습니다.');
  out.refs.push({law:'소득세법',article:'제17조제4항',used:'취득가액이 불분명한 개인의 액면가액 또는 취득일 기준 무액면 가액',words:['불분명한경우','액면가액','취득일당시','발행주식총수']});
  let basis:number|Missing;
  if(input.shareKind==='par'){
    if(!safe(input.parValue,1))return fail('1주 액면가액을 1원 이상의 정수로 입력해 주세요.',['parValue']);
    basis=exact(BigInt(input.affectedShares)*BigInt(input.parValue),1n);if(typeof basis!=='number')return basis;
    out.steps.push({key:'basisCalculation',label:'액면가액으로 계산한 취득가액',amount:basis,formula:`대상 ${won(input.affectedShares)}주 × 액면 ${won(input.parValue)}원`});
  }else if(input.shareKind==='no_par'){
    const acquired=typeof input.acquiredOn==='string'?normalizeDate(input.acquiredOn):undefined;
    if(!acquired||acquired>asOf)return fail('같은 묶음 주식의 실제 취득일을 귀속일 이하로 입력해 주세요.',['acquiredOn']);
    if(!safe(input.capitalAtAcquisition,1)||!safe(input.issuedSharesAtAcquisition,1)||input.affectedShares>input.issuedSharesAtAcquisition)return fail('취득일 당시 자본금과 발행주식총수를 확인해 주세요. 대상 수는 발행 총수를 초과할 수 없습니다.',['capitalAtAcquisition','issuedSharesAtAcquisition']);
    basis=exact(BigInt(input.capitalAtAcquisition)*BigInt(input.affectedShares),BigInt(input.issuedSharesAtAcquisition));if(typeof basis!=='number')return basis;
    out.steps.push({key:'basisCalculation',label:'무액면주식 대체 취득가액',amount:basis,formula:`${acquired} 자본금 ${won(input.capitalAtAcquisition)}원 × 대상 ${won(input.affectedShares)}주 ÷ 당시 발행 ${won(input.issuedSharesAtAcquisition)}주`});
  }else return fail('액면주식인지 무액면주식인지 선택해 주세요.',['shareKind']);
  out.taxBasis=basis;
  out.notes.push('취득자료를 확인해도 가액이 불분명하고 무상주·증여·상속·옵션·재편 등 취득가액 특례가 없다는 확인에 따른 액면 대체입니다. 단순히 증빙을 아직 받지 못한 상태를 불분명으로 자동 판단하지 않습니다. 무액면은 취득일·당시 자본금/발행총수가 같은 묶음만 계산합니다.');
  return out;
}

export function dividendChecklist(input:DividendInput):DividendChecklist[]{
  const documents=input.event==='capitalization'?['자본전입 결의서: 주식배당 여부·결의일·상법상 기준일','재무제표와 이익잉여금 처분·전입 명세: 다른 재원 혼합 여부','주주명부와 신주배정표: 자기주식·주식 종류·배정 수·액면/무액면 구분']:input.event==='liquidation'?['잔여재산 분배계산서: 가액 확정일과 본인 최종 분배총액','중간 분배·최종 분배 지급명세와 현물 평가자료','전체 보유 주식의 취득자료와 조직변경 해당 여부']:['주식 매매계약서·소각/감자 결의서: 단순 매매인지 소각 절차인지 확인','주주명부·주식변동 내역·매입/출자 증빙: 대상 수와 취득가액 대조','대가 지급명세·현물 평가자료: 세금 공제 전 금액과 귀속일 확인'];
  if(input.basisMethod==='history')documents.push('무상증자 결의서·재원 명세·신주배정표와 전기 세무조정·유보 명세: 배정일·재원·액면가액·중간 양도 내역 대조');
  return [{title:'검토 기록에 붙일 자료',items:documents},{title:'신고 전에 이어서 확인할 사항',items:input.shareholder==='individual'?['지급자의 원천징수 의무·지급시기 특례·원천세와 지방소득세 신고납부·지급명세서 제출 여부','해당 연도의 다른 금융소득, 종합과세 및 배당가산·배당세액공제 적용 여부']:['세무상 유가증권 취득가액 및 관련 세무조정 내역',input.basisMethod==='history'?'자본 감소에 따른 이번 의제배당은 수입배당금 익금불산입 배제 대상이며, 다른 배당과 구분하여 신고':'수입배당금 익금불산입의 지분율·보유기간·차입금 이자 및 제외 대상 여부']}];
}
