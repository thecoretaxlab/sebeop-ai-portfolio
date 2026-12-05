// 원화 선불 장부. 입금·이용료·AI 차감·환불·예약은 한 파일에 원자적으로 반영한다.
import { randomUUID } from 'node:crypto';
import { mkdirSync, existsSync, chmodSync, statSync, openSync, readSync, closeSync, readdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { AccountError, listUsers } from '../web/auth.ts';

export const BILLING_POLICY = { version: '2026-11-17.1', monthlyKrw: 9_900, multiplier: 1.5, krwPerUsd: 1400 } as const;
export const BILLING_NOTICE = [
  `일반 검색·계산기 이용료는 1개월 ${BILLING_POLICY.monthlyKrw.toLocaleString('ko-KR')}원입니다. 관리자가 입금을 확인하고 이용 기간을 등록합니다. 자동 결제·자동 갱신은 없습니다. 이미 등록한 이용 기간과 AI 잔액은 유지됩니다.`,
  'AI 질문·검색·요약은 별도 선불 잔액에서 차감합니다. API가 반환한 사용량에 공개 단가, 정산 환율 1달러당 1,400원, 1.5배를 적용하고 호출당 원 미만은 올림합니다. 표시 금액은 부가세 포함 최종 이용료입니다. 카드 청구 환율과 수수료를 그대로 전가하는 방식은 아닙니다.',
  'AI 질문 한 건은 여러 호출로 처리됩니다. 호출 전 비용을 임시로 확보하고 완료 후 사용량에 따라 정산합니다. 잔액이 부족하면 다음 호출은 시작하지 않습니다. 미완성 답변에서도 이미 확인된 사용량은 차감될 수 있습니다.',
  '사용량을 확인할 수 없는 중단·실패 호출은 청구하지 않습니다. 예약액을 초과한 비용은 운영자가 부담합니다. 저장된 질문·계산 결과와 같은 저장 요약을 다시 여는 데에는 AI 이용료가 들지 않습니다.',
  '미사용 AI 잔액은 자동으로 소멸하지 않습니다. 환불과 이용료 관련 문의는 관리자에게 요청해 주세요. 이용 기간이 끝나도 계정 설정·잔액·기존 질문과 계산 내역은 열람할 수 있습니다.',
] as const;

type Entry = { id: string; at: string; user: string; operator: string; kind: 'deposit'|'membership'|'ai'|'refund'|'release'; amount: number; note: string; reference?: string; key?: string; details?: Record<string,unknown> };
type Account = { mode: 'prepaid'; balance: number; paidThrough?: string; accepted?: string };
type Hold = { id: string; user: string; amount: number; at: string; owner: string; ref: string; kind: string; model: string };
type State = { v: 1; accounts: Record<string,Account>; entries: Entry[]; holds: Record<string,Hold> };
/** 확정 사용량은 받았지만 장부에 쓰지 못한 정산. 파일로 남겨 다음 예약·관리자 해제·재시작 뒤에 다시 쓴다. */
type Pending = { v: 1; hold: Hold; charge: number; details: Record<string,unknown>; at: string; attempts: number; error: string };
const session = `${process.pid}:${randomUUID()}`;
const active = new Set<string>();
const integer = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n);
const fileOf=(dir:string)=>path.join(dir,'billing','ledger.sqlite');
const empty=():State=>({v:1,accounts:{},entries:[],holds:{}});
const LEDGER_ERROR='충전 장부를 확인하지 못했습니다. 새 이용을 시작하지 않고 관리자에게 확인을 요청합니다.';
const SCHEMA_ERROR='충전 장부 구조를 확인하지 못했습니다. 관리자에게 확인을 요청해 주세요.';
function database(dir:string){
  mkdirSync(path.join(dir,'billing'),{recursive:true,mode:0o700});
  const existed=existsSync(fileOf(dir));
  const db=new DatabaseSync(fileOf(dir));
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE; BEGIN IMMEDIATE');
    if(!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='wallet_state'").get()){
      if(existed)throw new AccountError(SCHEMA_ERROR,503);
      db.exec('CREATE TABLE wallet_state (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL)');
      db.prepare('INSERT INTO wallet_state(id,json) VALUES(1,?)').run(JSON.stringify(empty()));
    }
    db.exec('COMMIT');chmodSync(fileOf(dir),0o600);return db;
  }catch(e){try{db.exec('ROLLBACK');}catch{}db.close();throw e;}
}
const own=<T>(obj:Record<string,T>,key:string):T|undefined=>Object.hasOwn(obj,key)?obj[key]:undefined;
/** 계정별 합계·예약을 한 번에 모아 검사한다(계정 수 × 거래 수로 늘지 않게). */
function validate(raw:string):State{
  try {
    const s=JSON.parse(raw) as State;
    if(s.v!==1||!s.accounts||!s.holds||!Array.isArray(s.entries)||Array.isArray(s.accounts)||Array.isArray(s.holds))throw Error('shape');
    const totals=new Map<string,number>(),heldBy=new Map<string,number>();
    for(const e of s.entries){if(!integer(e.amount)||!e.id||!e.user||!own(s.accounts,e.user))throw Error('entry');totals.set(e.user,(totals.get(e.user)??0)+e.amount);}
    for(const h of Object.values(s.holds)){if(!integer(h.amount)||h.amount<0||!own(s.accounts,h.user)||!h.owner)throw Error('hold');heldBy.set(h.user,(heldBy.get(h.user)??0)+h.amount);}
    for(const [name,a] of Object.entries(s.accounts)) {
      if(a.mode!=='prepaid'||!integer(a.balance)||a.balance<0||(a.paidThrough&&!Number.isFinite(Date.parse(a.paidThrough))))throw Error('account');
      if((totals.get(name)??0)!==a.balance)throw Error('balance');
      if((heldBy.get(name)??0)>a.balance)throw Error('held');
    }
    return s;
  }catch(e){throw new AccountError(LEDGER_ERROR,503);}
}
function load(db:DatabaseSync):State{const row=db.prepare('SELECT json FROM wallet_state WHERE id=1').get();return validate(String(row?.json??''));}

// ── 읽기 캐시 ──────────────────────────────────────────────────────
// 읽기(잔액 조회·이용 자격 확인)는 요청마다 온다. 파일이 바뀌지 않았으면 파싱한 상태를 다시 쓴다.
// 열쇠는 크기·수정 시각(ns)·SQLite 머리글의 변경 횟수(24~27바이트, 롤백 저널 방식에서 쓰기 트랜잭션마다 1 증가)다 —
// 다른 프로세스가 같은 크기로 같은 시각 단위 안에 고쳐 써도 변경 횟수가 다르다. 이 프로세스의 쓰기는 캐시를 지운다(쓴 뒤 다시 읽는다).
// 캐시한 상태는 읽기 전용으로만 다룬다. 쓰기는 늘 트랜잭션 안에서 새로 읽는다(change).
const cache=new Map<string,{key:string;state:State}>();
const cacheStats={hits:0,misses:0};
/** 테스트용: 캐시 적중 횟수 */
export const ledgerCacheStats=()=>({...cacheStats});
function ledgerKey(file:string){
  const st=statSync(file,{bigint:true});
  const head=Buffer.alloc(28);let n=0;
  const fd=openSync(file,'r');try{n=readSync(fd,head,0,28,0);}finally{closeSync(fd);}
  return {key:`${st.size}:${st.mtimeNs}:${n>=28?head.readUInt32BE(24):0}`,size:Number(st.size)};
}
function readState(dir:string):State{
  const file=fileOf(dir);
  let k:{key:string;size:number};
  try{k=ledgerKey(file);}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT'){cache.delete(file);return empty();}throw e;}
  const hit=cache.get(file);
  if(hit&&hit.key===k.key){cacheStats.hits++;return hit.state;}
  cacheStats.misses++;
  // 읽기는 쓰기 잠금을 잡지 않는다. 쓰는 중이면 busy_timeout만큼 기다린다.
  const db=new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=5000');
    if(!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='wallet_state'").get()){
      if(k.size===0)return empty(); // 다른 프로세스가 막 만든 빈 파일 — 첫 커밋 전
      throw new AccountError(SCHEMA_ERROR,503);
    }
    const state=load(db);cache.set(file,{key:k.key,state});return state;
  }finally{db.close();}
}
async function read(dir:string):Promise<State>{return readState(dir);}
function held(s:State,name:string){return Object.values(s.holds).filter(h=>h.user===name).reduce((n,h)=>n+h.amount,0);}
function entry(s:State,e:Omit<Entry,'id'|'at'>,now=new Date()){
  const a=own(s.accounts,e.user);if(!a)throw new AccountError('선불 장부가 없는 계정입니다. 입금 기록이 있는 계정만 등록할 수 있습니다.',400);
  if(!integer(e.amount)||!Number.isSafeInteger(a.balance+e.amount)||a.balance+e.amount<held(s,e.user))throw new AccountError('사용 가능한 잔액이 부족합니다.',402);
  const row={...e,id:randomUUID(),at:now.toISOString()};s.entries.push(row);a.balance+=e.amount;return row;
}
async function change<T>(dir:string,fn:(s:State)=>T):Promise<T>{
  const db=database(dir);
  try {
    db.exec('BEGIN IMMEDIATE');
    const s=load(db),result=fn(s);
    db.prepare('INSERT INTO wallet_state(id,json) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(JSON.stringify(s));
    db.exec('COMMIT');return result;
  }catch(e){try{db.exec('ROLLBACK');}catch{}throw e;}finally{db.close();cache.delete(fileOf(dir));}
}
function userExists(dir:string,name:string){const u=listUsers(dir).find(u=>u.name===name&&!u.disabledAt);if(!u)throw new AccountError('이용 가능한 계정이 없습니다.',403);return u;}
function requireAdmin(dir:string,name:string){if(userExists(dir,name).role!=='admin')throw new AccountError('관리자만 입금·환불을 등록할 수 있습니다.',403);}
export function nextMonth(iso:string){const t=new Date(Date.parse(iso)+9*3600_000),day=t.getUTCDate();t.setUTCDate(1);t.setUTCMonth(t.getUTCMonth()+1);const end=new Date(Date.UTC(t.getUTCFullYear(),t.getUTCMonth()+1,0)).getUTCDate();t.setUTCDate(Math.min(day,end));return new Date(t.getTime()-9*3600_000).toISOString();}
export async function billingStatus(dir:string,name:string,now=new Date()){
  return billingStatusSync(dir,name,now);
}
/** 장부 읽기는 동기다(내장 SQLite). 동기 호출부(예산 게이트)용. */
export function billingStatusSync(dir:string,name:string,now=new Date()){
  return statusOf(readState(dir),dir,name,now);
}
/** 선불 장부가 있는 계정 이름들(내부 원가 예산에서 선불 사용량을 빼는 데 쓴다). 장부를 읽지 못하면 빈 집합이 아니라 예외다. */
export function prepaidAccounts(dir:string):Set<string>{return new Set(Object.keys(readState(dir).accounts));}
function statusOf(s:State,dir:string,name:string,now=new Date()){
  const a=own(s.accounts,name)??(listUsers(dir).find(u=>u.name===name)?.role==='ext'?{mode:'prepaid' as const,balance:0}:undefined),reserved=held(s,name);
  return {mode:a?'prepaid' as const:'internal' as const,balance:a?.balance??0,reserved,available:(a?.balance??0)-reserved,paidThrough:a?.paidThrough??null,active:!a||!!a.paidThrough&&Date.parse(a.paidThrough)>now.getTime(),accepted:!a||a.accepted===BILLING_POLICY.version,pending:a?pendingSettlements(dir).filter(p=>p.hold.user===name).length:0,policy:BILLING_POLICY,notice:BILLING_NOTICE};
}
function interrupted(h:Hold){
  if(active.has(h.id)||h.owner===session)return false;
  const pid=Number(h.owner.split(':')[0]);if(!Number.isSafeInteger(pid)||pid<1)return false;
  // 다른 웹 프로세스의 실행 중 예약을 관리자가 풀 수 없다. PID 재사용도 안전하게 보류한다.
  try{process.kill(pid,0);return false;}catch(e){return (e as NodeJS.ErrnoException).code==='ESRCH';}
}
function rowsOf(s:State,name:string){
  let balance=0,sequence=0;
  return s.entries.filter(e=>e.user===name).map(e=>({...e,sequence:++sequence,balanceAfter:balance+=e.amount}));
}
export async function billingHistory(dir:string,name:string,before?:string){
  const s=await read(dir),rows=rowsOf(s,name),end=before?rows.findIndex(e=>e.id===before):rows.length;
  if(end<0)throw new AccountError('이전 거래 위치를 확인하지 못했습니다. 내역을 새로 열어 주세요.',400);
  const start=Math.max(0,end-100),items=rows.slice(start,end).reverse();
  return {...statusOf(s,dir,name),items,total:rows.length,next:start>0?items.at(-1)!.id:null,holds:Object.values(s.holds).filter(h=>h.user===name).map(h=>({...h,releasable:interrupted(h)}))};
}
/** 조회와 같은 저장 시점의 전체 거래. 문자열은 Excel 수식으로 실행되지 않게 저장한다. */
export async function billingCsv(dir:string,name:string){
  const rows=rowsOf(await read(dir),name);
  const cell=(v:unknown)=>{if(typeof v==='number')return String(v);let s=String(v??'');if(/^[\s﻿]*[=+@-]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
  const names={deposit:'입금·충전',membership:'월 이용료',ai:'AI 이용료',refund:'환불',release:'확인·예약 해제'};
  const lines:unknown[][]=[['기록순번','기록시각(KST)','계정','구분','증감액(원)','거래후잔액(원)','등록자','거래번호','입금·환불 확인번호','내용','AI 요청번호','API 응답번호','API 비용(USD)','정산환율','배수']];
  for(const e of rows){const policy=e.details?.policy as {krwPerUsd?:number;multiplier?:number}|undefined;lines.push([e.sequence,new Date(Date.parse(e.at)+9*3600_000).toISOString().slice(0,19).replace('T',' '),name,names[e.kind],e.amount,e.balanceAfter,e.operator,e.id,e.reference,e.note,e.details?.ref,e.details?.responseId,e.details?.usd,policy?.krwPerUsd,policy?.multiplier]);}
  return '﻿'+lines.map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';
}
export async function requireMembership(dir:string,name:string,now=new Date()){
  const u=userExists(dir,name),b=await billingStatus(dir,name,now);if(u.role==='admin'&&!b.active)throw new AccountError('관리자 계정은 유료 이용자로 등록할 수 없습니다.',503);
  if(!b.accepted)throw new AccountError('계정 설정에서 월 이용료와 AI 요금 안내를 확인해 주세요.',402);
  if(!b.active)throw new AccountError('월 이용 기간이 끝났습니다. 관리자에게 입금 확인·기간 연장을 요청해 주세요. 기존 내역은 계속 열람할 수 있습니다.',402);
  return b;
}
export async function acceptBilling(dir:string,name:string,version:string){userExists(dir,name);if(version!==BILLING_POLICY.version)throw new AccountError('최신 요금 안내를 확인해 주세요.');await change(dir,s=>{let a=own(s.accounts,name);if(!a&&userExists(dir,name).role==='ext'){a={mode:'prepaid',balance:0};Object.defineProperty(s.accounts,name,{value:a,enumerable:true,writable:true,configurable:true});}if(!a)throw new AccountError('유료 이용 계정이 아닙니다.');a.accepted=version;entry(s,{user:name,operator:name,kind:'release',amount:0,note:'요금 안내 확인',details:{version}});});}

export async function registerPayment(dir:string,operator:string,b:{name:string;amount:number;reference:string;month:boolean;key:string;policyVersion?:string},now=new Date()){
  requireAdmin(dir,operator);const user=userExists(dir,b.name);if(user.role==='admin')throw new AccountError('관리자 계정은 내부 이용으로 유지합니다.');
  if(!integer(b.amount)||b.amount<1||b.amount>2_000_000||!b.reference.trim()||b.reference.length>100||!/^[a-zA-Z0-9_-]{12,80}$/.test(b.key)||typeof b.month!=='boolean')throw new AccountError('입금액(1~2,000,000원)과 중복되지 않는 입금 확인 번호를 입력해 주세요.');
  return change(dir,s=>{
    const duplicate=s.entries.find(e=>e.key===b.key||e.kind==='deposit'&&e.reference===b.reference.trim());
    if(duplicate){if(duplicate.user===b.name&&duplicate.amount===b.amount&&duplicate.details?.month===b.month)return {duplicate:true};throw new AccountError('이미 다른 내용으로 등록한 입금 확인 번호입니다.',409);}
    // 이전 화면에서 제출된 입금에 새 이용료를 차감하지 않는다. 이미 등록한 거래의 재시도는 위에서 처리한다.
    if (b.month && b.policyVersion !== BILLING_POLICY.version)
      throw new AccountError('월 이용료 정책이 변경되었습니다. 화면을 다시 열어 입금액과 새 이용료를 확인해 주세요.', 409);
    if (b.month && b.amount < BILLING_POLICY.monthlyKrw)
      throw new AccountError('입금액이 월 이용료보다 적습니다. 입금액과 1개월 등록 여부를 확인해 주세요.', 400);
    let a=own(s.accounts,b.name);if(!a){a={mode:'prepaid',balance:0};Object.defineProperty(s.accounts,b.name,{value:a,enumerable:true,writable:true,configurable:true});}
    entry(s,{user:b.name,operator,kind:'deposit',amount:b.amount,reference:b.reference.trim(),key:b.key,note:'관리자 입금 확인',details:{month:b.month}},now);
    if(b.month){const start=a.paidThrough&&Date.parse(a.paidThrough)>now.getTime()?a.paidThrough:now.toISOString();const until=nextMonth(start);entry(s,{user:b.name,operator,kind:'membership',amount:-BILLING_POLICY.monthlyKrw,note:'일반 기능 1개월 이용료',details:{from:start,to:until,policy:BILLING_POLICY.version}},now);a.paidThrough=until;}
    return {duplicate:false};
  });
}
export async function registerRefund(dir:string,operator:string,b:{name:string;amount:number;reference:string;key:string}){
  requireAdmin(dir,operator);if(!listUsers(dir).some(u=>u.name===b.name))throw new AccountError('계정이 없습니다.',404);if(!integer(b.amount)||b.amount<1||!b.reference.trim()||b.reference.length>100||!/^[a-zA-Z0-9_-]{12,80}$/.test(b.key))throw new AccountError('환불액과 실제 환불 이체의 확인 번호를 입력해 주세요.');
  return change(dir,s=>{
    // 입금 이력이 없는 계정(내부 계정)은 환불할 잔액 자체가 없다 — 저장소 오류가 아니라 입력 거절이다.
    if(!own(s.accounts,b.name))throw new AccountError('선불 장부가 없는 계정입니다. 입금 기록이 있는 계정만 환불을 등록할 수 있습니다.',400);
    const prior=s.entries.find(e=>e.key===b.key||e.kind==='refund'&&e.reference===b.reference.trim());if(prior){if(prior.user===b.name&&prior.amount===-b.amount)return {duplicate:true};throw new AccountError('이미 등록한 환불 확인 번호입니다.',409);}entry(s,{user:b.name,operator,kind:'refund',amount:-b.amount,note:'관리자 환불 이체 확인',reference:b.reference.trim(),key:b.key});return {duplicate:false};});
}
export async function reserve(dir:string,name:string,amount:number,meta:{model:string;ref:string;kind:string}):Promise<Hold>{
  // 새 예약 전에 쓰지 못한 정산부터 반영한다 — 가용 잔액이 확정 사용량을 반영한 뒤에 다음 호출을 시작한다.
  await settlePending(dir);
  await requireMembership(dir,name);if(!integer(amount)||amount<1)throw new AccountError('AI 비용을 확인하지 못했습니다.',503);
  const result=await change(dir,s=>{const a=own(s.accounts,name);if(!a)throw new AccountError('유료 계정을 확인하지 못했습니다.',503);if(a.accepted!==BILLING_POLICY.version||!a.paidThrough||Date.parse(a.paidThrough)<=Date.now())throw new AccountError('요금 안내와 이용 기간을 확인해 주세요.',402);if(a.balance-held(s,name)<amount)throw new AccountError(`다음 AI 호출에는 최대 ${amount.toLocaleString()}원을 임시로 확보해야 합니다. 사용 가능한 잔액이 부족해 시작하지 않았습니다.`,402);const h:Hold={id:randomUUID(),user:name,amount,at:new Date().toISOString(),owner:session,...meta};s.holds[h.id]=h;return h;});active.add(result.id);return result;
}
/** 장부에 한 번만 쓴다: 예약을 지우고 확정 사용량(또는 0원 해제)을 적는다. 같은 예약을 두 번 정산해도 기록은 하나다. */
async function settleNow(dir:string,h:Hold,charge:number,details:Record<string,unknown>){
  await change(dir,s=>{const saved=own(s.holds,h.id);if(!saved){if(s.entries.some(e=>e.key===h.id))return;throw new AccountError('AI 비용 예약을 확인하지 못했습니다.',503);}if(saved.user!==h.user||saved.amount!==h.amount)throw new AccountError('비용 예약 정보가 다릅니다.',503);delete s.holds[h.id];entry(s,{user:h.user,operator:'system',kind:charge?'ai':'release',amount:-Math.min(charge,h.amount),key:h.id,note:charge?'AI 사용량 정산':'사용량 미확인·미청구 예약 해제',details:{...details,ref:h.ref,kind:h.kind,model:h.model,reserved:h.amount,policy:BILLING_POLICY,...(charge>h.amount&&{operatorAbsorbed:charge-h.amount})}});});active.delete(h.id);
}
/**
 * 확정 사용량을 정산한다. 장부에 쓰지 못하면(잠금·손상) 예외를 내지 않고 '정산 대기'로 남긴 뒤 뒤에서 다시 쓴다 —
 * 이미 받은 답을 버리지 않고, 사용량을 두 번 차감하지 않으며, 예약은 정산될 때까지 가용 잔액에서 빠져 있다.
 */
export async function settle(dir:string,h:Hold,charge:number,details:Record<string,unknown>={}){
  if(!integer(charge)||charge<0)throw new AccountError('AI 차감 금액을 확인하지 못했습니다.',503);
  let error:unknown;
  for(let attempt=0;attempt<2;attempt++){
    if(attempt)await new Promise(r=>setTimeout(r,250));
    try{await settleNow(dir,h,charge,details);return;}
    catch(e){error=e;}
  }
  const why=error instanceof Error?error.message:String(error);
  savePending(dir,{v:1,hold:h,charge,details,at:new Date().toISOString(),attempts:2,error:why});
  console.error(`[선불 장부] 정산을 쓰지 못해 대기로 남김: 예약 ${h.id} ${charge}원 (${why})`);
  scheduleRetry(dir,1000);
}

// ── 정산 대기 ──────────────────────────────────────────────────────
const pendingDir=(dir:string)=>path.join(dir,'billing','pending');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function savePending(dir:string,p:Pending){
  mkdirSync(pendingDir(dir),{recursive:true,mode:0o700});
  const file=path.join(pendingDir(dir),`${p.hold.id}.json`),tmp=`${file}.${process.pid}.tmp`;
  writeFileSync(tmp,JSON.stringify(p),{mode:0o600});renameSync(tmp,file);
}
/** 아직 장부에 쓰지 못한 정산들. 깨진 파일은 건너뛰고 알린다(관리자가 billing/pending에서 확인). */
export function pendingSettlements(dir:string):Pending[]{
  if(!existsSync(pendingDir(dir)))return [];
  const out:Pending[]=[];
  for(const f of readdirSync(pendingDir(dir))){
    if(!f.endsWith('.json'))continue;
    try{const p=JSON.parse(readFileSync(path.join(pendingDir(dir),f),'utf8')) as Pending;if(p?.v===1&&p.hold&&UUID.test(p.hold.id)&&f===`${p.hold.id}.json`&&integer(p.charge)&&p.charge>=0)out.push(p);else console.error(`[선불 장부] 정산 대기 파일을 읽지 못함: ${f}`);}
    catch{console.error(`[선불 장부] 정산 대기 파일을 읽지 못함: ${f}`);}
  }
  return out;
}
const retrying=new Map<string,Promise<{settled:number;remaining:number}>>();
const timers=new Map<string,NodeJS.Timeout>();
/** 정산 대기를 장부에 다시 쓴다. 성공한 것은 파일을 지우고, 실패한 것은 횟수·이유를 적어 남긴다. 겹쳐 불려도 한 번만 돈다. */
export function settlePending(dir:string):Promise<{settled:number;remaining:number}>{
  const key=path.resolve(dir);
  const inflight=retrying.get(key);if(inflight)return inflight;
  const job=(async()=>{
    let settled=0,remaining=0;
    for(const p of pendingSettlements(dir)){
      const file=path.join(pendingDir(dir),`${p.hold.id}.json`);
      try{await settleNow(dir,p.hold,p.charge,{...p.details,settledLate:{firstAttemptAt:p.at,attempts:p.attempts}});try{unlinkSync(file);}catch{}settled++;}
      catch(e){remaining++;try{savePending(dir,{...p,attempts:p.attempts+1,error:e instanceof Error?e.message:String(e)});}catch{}}
    }
    return {settled,remaining};
  })().finally(()=>retrying.delete(key));
  retrying.set(key,job);return job;
}
function scheduleRetry(dir:string,delay:number){
  const key=path.resolve(dir);if(timers.has(key))return;
  const t=setTimeout(async()=>{timers.delete(key);let r;try{r=await settlePending(dir);}catch{r={settled:0,remaining:1};}if(r.remaining>0)scheduleRetry(dir,Math.min(delay*5,300_000));},delay);
  t.unref();timers.set(key,t);
}
/** 관리자 해제. 정산 대기가 있는 예약은 0원 해제가 아니라 확정 사용량으로 먼저 정산한다. 장부에 못 쓰면 대기로 돌리지 않고 관리자에게 오류로 알린다. */
export async function releaseInterrupted(dir:string,operator:string,id:string){requireAdmin(dir,operator);await settlePending(dir);const s=await read(dir),h=own(s.holds,id);if(!h)return;if(!interrupted(h))throw new AccountError('현재 처리 중이거나 종료를 확인하지 못한 AI 요청입니다.',409);await settleNow(dir,h,0,{releasedBy:operator,reason:'서버 재시작 후 사용량 미확인'});}

export async function billedAmount(dir:string,name:string,ref:string){const s=await read(dir);return -s.entries.filter(e=>e.user===name&&e.kind==='ai'&&e.details?.ref===ref).reduce((n,e)=>n+e.amount,0);}
