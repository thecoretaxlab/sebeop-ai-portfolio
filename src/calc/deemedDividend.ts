// 의제배당 금액. 확인된 사실·평가액만 입력받고 귀속일 시행본의 초과액 문언을 검증한다.
// 개인 취득가액 보조·이익잉여금 자본전입·일반 원천징수를 지원한다. 확정세액·합병·분할은 별도다.
import type {ShareHistoryRow,DividendHistoryResult} from './dividendHistory.ts';
import { normalizeDate } from '../corpus/corpus.ts';
import { getArticle } from '../corpus/lookup.ts';
import { booleanInput, numberInput } from './input.ts';
import {prepareDividend, dividendChecklist, type DividendSource, type DividendChecklist} from './dividendSupport.ts';
import {calcDividendWithholding,type DividendWithholding} from './dividendWithholding.ts';

export interface DividendInput {
  shareholder: 'individual' | 'corporate' | 'nonresident';
  event: 'redemption' | 'liquidation' | 'capitalization' | 'merger' | 'split' | 'reserve_reduction' | 'sale' | 'conversion';
  /** 입금일이 아닌 시행령상 귀속일. 법인 감자의 주주 변경 시 기준일 예외도 검토한 값. */
  incomeDate: string;
  domesticIssuer?: boolean;
  basisReview?: 'ordinary' | 'unknown' | 'bonus' | 'gift_inheritance' | 'option' | 'reorganization';
  factsConfirmed?: boolean;
  /** 세금 공제 전, 해당 주주가 받는 금전. 청산은 중간 분배 포함 최종 총액. */
  cash?: number;
  /** 시행령상 금전 외 재산 평가액. 장부가액을 임의로 대입하지 않는다. */
  propertyValue?: number;
  /** 감자: 소각·감소 대상분, 청산: 전체 보유분의 확인된 세무상 취득가액. */
  taxBasis?: number;
  /** 생략은 종전 직접 입력 요청과 호환한다. */
  basisMethod?: 'direct' | 'average' | 'par' | 'history';
  shareHistory?: ShareHistoryRow[] | null;
  valuationMethod?: 'total_average';
  bookGain?: number;
  specialFactsConfirmed?: boolean;
  acquisitionLots?: {date:string; shares:number; amount:number}[];
  affectedShares?: number;
  shareKind?: 'par' | 'no_par';
  parValue?: number;
  acquiredOn?: string;
  capitalAtAcquisition?: number;
  issuedSharesAtAcquisition?: number;
  capitalizationType?: 'reserve' | 'stock_dividend';
  capitalSource?: 'earnings' | 'capital_reserve' | 'revaluation' | 'mixed' | 'unknown';
  corporateKind?: 'ordinary' | 'investment' | 'unknown';
  receivedShares?: number;
  capitalTransferred?: number;
  totalNewShares?: number;
  withholdingTreatment?: 'standard'|'special'|'skip';
  withholdingSettlement?: 'single'|'prior'|'split'|'company_borne'|'unknown';
  withholdingConfirmed?: boolean;
}
export interface Cite { asOf?:string; law: string; article: string; effectiveDate: string; cite: string; used: string }
export interface Step { key: string; label: string; amount: number; formula: string; cite?: string }
export type DividendResult = {
  status: 'found'; asOf: string; input: DividendInput;
  summary: { proceeds: number; taxBasis: number | null; difference: number | null; deemedDividend: number };
  steps: Step[]; cites: Cite[]; notes: string[]; sources: DividendSource[]; checklist: DividendChecklist[];
  withholding?: DividendWithholding; history?:DividendHistoryResult;
} | {
  status: 'not_available'; reason: 'invalid_input' | 'unsupported_period' | 'unsupported_case' | 'article_missing' | 'text_mismatch'; message: string; fields?: string[];
};
const won = (n: number) => n.toLocaleString('ko-KR');
const date = (d: string) => `${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)}`;
const compact = (s: string) => s.replace(/\s/g,'');

export function dividendInput(p: URLSearchParams): DividendInput {
  let acquisitionLots,shareHistory;
  try { acquisitionLots=p.has('acquisitionLots')?JSON.parse(p.get('acquisitionLots')!):undefined; } catch { acquisitionLots=null; }
  try { shareHistory=p.has('shareHistory')?JSON.parse(p.get('shareHistory')!):undefined; } catch { shareHistory=null; }
  return {
    shareHistory,bookGain:numberInput(p.get('bookGain')),valuationMethod:p.get('valuationMethod') as DividendInput['valuationMethod']??undefined,
    shareholder: (p.get('shareholder') ?? '') as DividendInput['shareholder'], event: (p.get('event') ?? '') as DividendInput['event'],
    incomeDate: p.get('incomeDate') ?? '', domesticIssuer: booleanInput(p.get('domesticIssuer')), factsConfirmed: booleanInput(p.get('factsConfirmed')),
    basisReview: (p.get('basisReview') ?? undefined) as DividendInput['basisReview'],
    cash: numberInput(p.get('cash')), propertyValue: numberInput(p.get('propertyValue')), taxBasis: numberInput(p.get('taxBasis')),
    basisMethod:p.has('basisMethod')?p.get('basisMethod') as DividendInput['basisMethod']:undefined,
    specialFactsConfirmed:booleanInput(p.get('specialFactsConfirmed')), acquisitionLots,
    affectedShares:numberInput(p.get('affectedShares')), shareKind:(p.get('shareKind')??undefined) as DividendInput['shareKind'], parValue:numberInput(p.get('parValue')),
    acquiredOn:p.get('acquiredOn')??undefined, capitalAtAcquisition:numberInput(p.get('capitalAtAcquisition')), issuedSharesAtAcquisition:numberInput(p.get('issuedSharesAtAcquisition')),
    capitalizationType:(p.get('capitalizationType')??undefined) as DividendInput['capitalizationType'], capitalSource:(p.get('capitalSource')??undefined) as DividendInput['capitalSource'], corporateKind:(p.get('corporateKind')??undefined) as DividendInput['corporateKind'],
    receivedShares:numberInput(p.get('receivedShares')), capitalTransferred:numberInput(p.get('capitalTransferred')), totalNewShares:numberInput(p.get('totalNewShares')),
    withholdingTreatment:(p.get('withholdingTreatment')??undefined) as DividendInput['withholdingTreatment'], withholdingSettlement:(p.get('withholdingSettlement')??undefined) as DividendInput['withholdingSettlement'], withholdingConfirmed:booleanInput(p.get('withholdingConfirmed')),
  };
}

export async function calcDeemedDividend(input: DividendInput): Promise<DividendResult> {
  const miss = (reason: 'invalid_input' | 'unsupported_period' | 'unsupported_case' | 'article_missing' | 'text_mismatch', message: string, fields?: string[]): DividendResult => ({status:'not_available',reason,message,...(fields && {fields})});
  if (!['individual','corporate','nonresident'].includes(input.shareholder)) return miss('invalid_input','주주 구분을 선택해 주세요.',['shareholder']);
  if (!['redemption','liquidation','capitalization','merger','split','reserve_reduction','sale','conversion'].includes(input.event)) return miss('invalid_input','거래 구분을 선택해 주세요.',['event']);
  for(const k of ['domesticIssuer','factsConfirmed'] as const) if(typeof input[k] !== 'boolean') return miss('invalid_input','지급 법인과 사실관계 확인 여부를 선택해 주세요.',[k]);
  if (input.shareholder==='nonresident' || !input.domesticIssuer) return miss('unsupported_case','이번 계산은 국내 거주자 개인·내국법인 주주가 내국법인에서 받는 대가만 지원합니다. 비거주자·외국법인·국외 지급은 조세조약과 환산 기준 등을 별도로 검토해야 합니다.');
  const unsupported: Partial<Record<DividendInput['event'],string>> = {
    merger:'합병은 적격 요건·주주별 주식 평가·금전 병합을 검증한 뒤 지원할 예정입니다.',
    split:'분할은 적격 요건·주식 평가·감소분 취득가액 배분을 검증한 뒤 지원할 예정입니다.',
    reserve_reduction:'자본준비금 감액배당은 감자와 다른 규정입니다. 준비금의 재원과 취득가액 조정부터 검토해야 합니다.',
    sale:'단순 자기주식 매매를 의제배당으로 계산하지 않습니다. 소각·감자 절차의 일부인지 계약과 결의 내용을 먼저 확인해 주세요.',
    conversion:'법인 조직변경은 해산 잔여재산 분배와 구분해야 합니다. 조직변경의 근거 법률과 예외부터 검토해 주세요.',
  };
  if(unsupported[input.event]) return miss('unsupported_case',unsupported[input.event]!);
  if(!input.factsConfirmed) return miss('invalid_input','거래 구분·귀속일·대상 취득가액·현물 평가액을 자료로 확인한 뒤 계산해 주세요.',['factsConfirmed']);
  const asOf=normalizeDate(input.incomeDate ?? '');
  if(!asOf) return miss('invalid_input','의제배당 귀속일을 실제 존재하는 날짜로 입력해 주세요.',['incomeDate']);
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul'}).format(new Date());
  if(asOf<'2025-01-01' || asOf>today) return miss('unsupported_period','이번 계산은 2025년 이후부터 오늘까지의 확정된 귀속일을 지원합니다. 이전 기간·미래 거래는 해당 시행본과 부칙을 별도로 검토해야 합니다.');
  const prepared=prepareDividend(input,asOf);if(prepared.status!=='prepared')return prepared;
  const capitalization=input.event==='capitalization';
  const amounts=capitalization?[] as const:['cash','propertyValue'] as const;
  const bad=amounts.filter(k=>!Number.isSafeInteger(input[k]) || input[k]! < 0);
  if(bad.length) return miss('invalid_input','금액은 0 이상의 정확한 원 단위 정수로 입력해 주세요. 해당 금액이 없으면 0을 적고, 모르면 계산을 보류해 주세요.',bad);
  const proceeds=capitalization?prepared.shareValue!:input.cash!+input.propertyValue!;
  if(!Number.isSafeInteger(proceeds)) return miss('invalid_input','대가 합계가 정확히 계산할 수 있는 정수 범위를 넘습니다.',['cash','propertyValue']);

  const personal=input.shareholder==='individual', liquidation=input.event==='liquidation';
  const law=personal?'소득세법':'법인세법', decree=law+' 시행령';
  const article=capitalization?(personal?'제17조제2항제2호':'제16조제1항제2호'):personal ? `제17조제2항제${liquidation?3:1}호` : `제16조제1항제${liquidation?4:1}호`;
  const refs: import('./dividendSupport.ts').DividendRef[]=[
    {law,article,used:capitalization?'잉여금 자본전입으로 취득하는 주식의 가액':'대가에서 대상 주식의 취득가액을 뺀 초과액',words:capitalization?['잉여금','전입','주식']:['취득하기위하여사용','초과하는금액',liquidation?'잔여재산':'소각']},
    {law:decree,article:personal?'제27조제1항':'제14조제1항',used:capitalization?'자본전입 주식의 액면가액 평가 및 예외':'금전 외 재산의 법령상 평가 기준',words:capitalization?['액면가액','출자금액']:['금전외의재산','취득당시','시가']},
    {law:decree,article:personal?'제46조':'제13조',used:'입금일과 구분한 의제배당 귀속일',words:capitalization?['전입','상법','제461조']:liquidation?['잔여재산의가액이확정된날']:personal?['소각','결정한날']:['소각','결의한날','기준일']},
    ...prepared.refs,
  ];
  const results=await Promise.all(refs.map(r=>getArticle(r.law,r.article,r.asOf??asOf)));
  const cites:Cite[]=[], notes:string[]=[];
  for(let i=0;i<results.length;i++) {
    const r=results[i], spec=refs[i];
    if(r.status!=='found') return miss('article_missing',`${spec.law} ${spec.article}의 ${spec.asOf??asOf} 적용 시행본을 확인하지 못해 계산을 보류합니다. ${r.message}`);
    const text=compact(r.focus?.text ?? r.text);
    if(!spec.words.every(w=>text.includes(w))) return miss('text_mismatch',`${spec.law} ${spec.article}의 계산에 필요한 문언을 확인하지 못했습니다. 시행본 검토 후 계산해야 합니다.`);
    const effectiveDate=date(r.version.effectiveDate);
    cites.push({law:spec.law,article:spec.article,effectiveDate,...(spec.asOf&&{asOf:spec.asOf}),cite:`${spec.law} ${spec.article} (${effectiveDate} 시행)`,used:spec.used});
    for(const n of r.notes) if(!notes.includes(n.message)) notes.push(n.message);
  }
  const difference=prepared.history?.difference.rounded??(proceeds-prepared.taxBasis), deemedDividend=prepared.history?.deemedDividend.rounded??Math.max(0,difference);
  const hasExcess=prepared.history?BigInt(prepared.history.difference.numerator)>0n:difference>0;
  notes.push(...prepared.notes);
  const basisLabel=liquidation?'전체 보유분의 세무상 취득가액':'소각·감소 대상분의 세무상 취득가액';
  notes.push('의제배당 금액과 원천징수 결과를 구분해 확인하세요. 종합소득세·법인세 최종 세액·배당가산·배당세액공제·수입배당금 익금불산입은 포함하지 않습니다.');
  notes.push(capitalization?'자본전입의 귀속일은 원칙적으로 전입 결정/결의일입니다. 이사회 결의에 따른 상법 제461조제3항 기준일을 따로 확인합니다.':liquidation?'잔여재산 가액 확정일과 해당 주주의 최종 분배총액(이미 받은 중간 분배 포함)을 입력한 계산입니다. 조직변경·중간 분배 단계의 과세는 별도 검토 대상입니다.':personal?'귀속일은 원칙적으로 소각·감자를 결정한 날입니다. 대가는 세금 공제 전 금액, 취득가액은 소각·감소 대상분만 사용합니다.':'귀속일은 원칙적으로 소각·감자 결의일입니다. 결의일 주주와 상법상 기준일 주주가 다르면 기준일 예외를 확인해야 합니다. 회계상 장부가액과 세무상 취득가액을 구분해 주세요.');
  if(!capitalization)notes.push(input.basisMethod&&input.basisMethod!=='direct'?'이 보조 계산은 입력 자료의 누락·평가 적정성까지 판정하지 않습니다. 취득 내역과 실제 주식변동 내역이 일치하는지 확인해 주세요.':'취득가액과 현물 평가액의 적정성은 자동 판정하지 않습니다. 여러 번 취득한 주식의 세무상 단가·소각분 안분과 현물 평가를 확인한 금액만 사용합니다.');
  if(!hasExcess) notes.push('대가가 취득가액을 초과하지 않아 의제배당은 0원입니다. 차액의 손실 공제나 다른 세목의 과세 여부를 판단한 것은 아닙니다.');
  const steps:Step[]=capitalization?[...prepared.steps,{key:'deemedDividend',label:'의제배당 금액',amount:deemedDividend,formula:'이번에 배정받은 주식의 평가액 전액',cite:cites[0].cite}]:[
    ...prepared.steps,
    {key:'cash',label:liquidation?'현금 분배총액(중간 분배 포함)':'현금 대가',amount:input.cash!,formula:'세금 공제 전 입력 금액'},
    {key:'propertyValue',label:'금전 외 재산 평가액',amount:input.propertyValue!,formula:'귀속일 적용 시행령에 따라 확인한 금액',cite:cites[1].cite},
    {key:'proceeds',label:'대가 합계',amount:proceeds,formula:`${won(input.cash!)} + ${won(input.propertyValue!)}`},
    {key:'taxBasis',label:basisLabel,amount:prepared.taxBasis,formula:input.basisMethod&&input.basisMethod!=='direct'?'위 보조 산식으로 계산한 대상분의 취득가액':'확인한 대상분의 취득가액'},
    {key:'difference',label:'대가와 취득가액의 차액',amount:difference,formula:prepared.history?`대가 ${won(proceeds)}원 − 정확한 취득가액 (${prepared.history.redeemedBasis.numerator} ÷ ${prepared.history.redeemedBasis.denominator})원`:`${won(proceeds)} − ${won(prepared.taxBasis)}`},
    {key:'deemedDividend',label:'의제배당 금액',amount:deemedDividend,formula:hasExcess?'취득가액을 초과하는 금액':'초과하는 금액이 없어 0원',cite:cites[0].cite},
  ];
  const withholding:DividendWithholding=prepared.history&&!prepared.history.deemedDividend.exact&&personal&&input.withholdingTreatment==='standard'
    ?{status:'not_available',reason:'unsupported_case',message:'의제배당에 원 미만 금액이 남습니다. 반올림 표시값으로 원천징수하지 않았습니다. 정확한 과세표준의 끝수 처리부터 확인해 주세요.'}
    :await calcDividendWithholding(input,deemedDividend,asOf);
  return {status:'found',asOf,input,summary:{proceeds,taxBasis:capitalization?null:prepared.taxBasis,difference:capitalization?null:difference,deemedDividend},steps,cites,notes,sources:prepared.sources,checklist:dividendChecklist(input),withholding,...(prepared.history&&{history:prepared.history})};
}
