import { AsyncLocalStorage } from 'node:async_hooks';
import { PRICING, type ModelId } from '../answer/config.ts';
import { costUsd, type ApiUsage } from '../ai/budget.ts';
import { AccountError } from '../web/auth.ts';
import { BILLING_POLICY, billingStatusSync, reserve, settle } from './wallet.ts';

type Scope={dir:string;user:string;ref:string;kind:string};
type Iteration=ApiUsage&{type:string;model:string};
const scope=new AsyncLocalStorage<Scope>();
export const billingContext=<T>(s:Scope,fn:()=>T):T=>scope.run(s,fn);
/** 지금 요청이 선불 계정의 것인지(billingContext 안에서만 참). 장부 읽기는 동기라 예산 게이트 같은 동기 호출부도 쓴다. */
export function prepaidNow(){const s=scope.getStore();return !!s&&billingStatusSync(s.dir,s.user).mode==='prepaid';}
export async function prepaidCall(){return prepaidNow();}
export const chargeKrw=(usd:number)=>Math.ceil(Number((usd*BILLING_POLICY.krwPerUsd*BILLING_POLICY.multiplier).toFixed(6)));
/**
 * 호출 전 확보하는 예약 상한(원). countTokens도 추정값이라 입력에 10%+1,024토큰·캐시 쓰기 1.25배의 여유를 두고 출력은 상한 전체를 잡는다.
 * 실제 비용이 예약보다 크면 운영자가 부담한다. 호출 전 최소 잔액 안내(server.ts)도 같은 식을 쓴다.
 */
export function reserveCeiling(model:ModelId,inputTokens:number,maxTokens:number){
  const p=PRICING[model];
  return Math.max(1,chargeKrw(((Math.ceil(inputTokens*1.1)+1024)*p.input*1.25+maxTokens*p.output)/1e6));
}

/** 사용자 잔액을 사전에 확보한다. 전송 실패·사용량 미확인분은 고객에게 추정 청구하지 않는다. */
export async function meteredCall<T extends {model:string;usage:ApiUsage;id?:string}>(opts:{model:ModelId;maxTokens:number;count:()=>Promise<number>;run:()=>Promise<T>}):Promise<T>{
  const s=scope.getStore();if(!s||!prepaidNow())return opts.run();
  let tokens:number;try{tokens=await opts.count();}catch{throw new AccountError('AI 입력량을 확인하지 못해 유료 요청을 시작하지 않았습니다.',503);}
  if(!Number.isSafeInteger(tokens)||tokens<0)throw new AccountError('AI 입력량을 확인하지 못했습니다.',503);
  const p=PRICING[opts.model];
  const h=await reserve(s.dir,s.user,reserveCeiling(opts.model,tokens,opts.maxTokens),{ref:s.ref,kind:s.kind,model:opts.model});
  // 정산(settle)은 장부에 못 써도 던지지 않고 '정산 대기'로 남긴다(wallet.ts). 받은 응답은 그대로 돌려주고, API 오류는 원래 오류를 던진다.
  const release=async(details:Record<string,unknown>)=>{try{await settle(s.dir,h,0,details);}catch(e){console.error(`[선불 장부] 예약 해제 실패: ${h.id} (${e instanceof Error?e.message:e})`);}};
  let result:T;
  try{result=await opts.run();}catch(e){await release({reason:'응답 사용량 미확인'});throw e;}
  const u=result.usage;
  if(!u){await release({reason:'응답 사용량 누락'});return result;}
  // 예상하지 못한 응답 모델·잘못된 사용량을 요청 모델 단가로 청구하지 않는다.
  const counts=[u.input_tokens,u.output_tokens,u.cache_read_input_tokens??0,u.cache_creation_input_tokens??0,...(u.cache_creation?[u.cache_creation.ephemeral_5m_input_tokens,u.cache_creation.ephemeral_1h_input_tokens]:[])];
  const iterations=(u as ApiUsage&{iterations?:Iteration[]|null}).iterations;
  const fields=['input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens'] as const;
  // 같은 모델의 일반 처리 내역은 최상위 사용량에 포함된다. 합계를 대조하고 두 번 더하지 않는다.
  const unconfirmedIterations=iterations!=null&&(!Array.isArray(iterations)||iterations.length>0&&(
    iterations.some(it=>!it||it.type!=='message'||it.model!==opts.model||fields.some(k=>!Number.isSafeInteger(it[k]??0)||(it[k]??0)<0))||
    fields.some(k=>iterations.reduce((sum,it)=>sum+(it[k]??0),0)!==(u[k]??0))));
  const inconsistentCache=u.cache_creation&&u.cache_creation_input_tokens!==u.cache_creation.ephemeral_5m_input_tokens+u.cache_creation.ephemeral_1h_input_tokens;
  if(result.model!==opts.model||counts.some(n=>!Number.isSafeInteger(n)||n<0)||inconsistentCache||unconfirmedIterations){
    await release({reason:'응답 모델 또는 사용량 확인 필요',responseModel:result.model});
    return result;
  }
  const usd=costUsd(opts.model,u);
  await settle(s.dir,h,chargeKrw(usd),{usd,usage:u,responseId:result.id??null,pricing:p});
  return result;
}
