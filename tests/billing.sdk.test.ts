// 실제 SDK를 로컬 모의 HTTP/SSE 서버에만 연결한다. 공급자 호출·유료 토큰은 없다.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { addUser } from '../src/web/auth.ts';
import { registerPayment, acceptBilling, BILLING_POLICY, billingHistory } from '../src/billing/wallet.ts';
import { billingContext } from '../src/billing/meter.ts';

test('SDK 검색·질문 확정 사용량을 같은 요청에 정산하고 실패 응답·끊긴 스트림은 재시도하지 않는다',async t=>{
 const dir=mkdtempSync(path.join(tmpdir(),'sebeop-sdk-billing-'));
 await addUser(dir,'owner','fictional-test-password','admin');await addUser(dir,'payer','fictional-test-password','staff');
 await registerPayment(dir,'owner',{name:'payer',amount:BILLING_POLICY.monthlyKrw+20000,policyVersion:BILLING_POLICY.version,reference:'MOCK-001',month:true,key:'mock_payment_001'});
 await acceptBilling(dir,'payer',BILLING_POLICY.version);
 let calls=0,counts=0,fail=false,cut=false,countFail=false;
 const server=createServer(async(req,res)=>{
  const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(chunk);const b=JSON.parse(Buffer.concat(chunks).toString());
  if(req.url?.startsWith('/v1/messages/count_tokens')){counts++;if(countFail){countFail=false;res.writeHead(500,{'content-type':'application/json'});res.end('{"type":"error","error":{"type":"api_error","message":"mock count failure"}}');return;}res.setHeader('content-type','application/json');res.end('{"input_tokens":1000}');return;}
  calls++;assert.equal(b.fallbacks,undefined);assert.equal(b.service_tier,'standard_only');
  if(fail){res.writeHead(500,{'content-type':'application/json'});res.end('{"type":"error","error":{"type":"api_error","message":"mock failure"}}');return;}
  const message={id:'mock-message-'+calls,type:'message',role:'assistant',model:b.model,content:[{type:'text',text:b.stream?'모의 답변':'{}'}],stop_reason:'end_turn',stop_sequence:null,usage:{input_tokens:1000,output_tokens:1000,cache_read_input_tokens:0,cache_creation_input_tokens:0}};
  if(!b.stream){res.setHeader('content-type','application/json');res.end(JSON.stringify(message));return;}
  res.writeHead(200,{'content-type':'text/event-stream'});
  const event=(type:string,data:unknown)=>res.write(`event: ${type}\ndata: ${JSON.stringify({type,...data as object})}\n\n`);
  event('message_start',{message:{...message,content:[],stop_reason:null,usage:{...message.usage,output_tokens:0}}});
  if(cut){res.end();return;}
  event('content_block_start',{index:0,content_block:{type:'text',text:''}});
  event('content_block_delta',{index:0,delta:{type:'text_delta',text:'모의 답변'}});
  event('content_block_stop',{index:0});
  event('message_delta',{delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:1000}});
  event('message_stop',{});res.end();
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const oldKey=process.env.ANTHROPIC_API_KEY,oldBase=process.env.ANTHROPIC_BASE_URL;
 process.env.ANTHROPIC_API_KEY='fictional-local-only';process.env.ANTHROPIC_BASE_URL=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 t.after(()=>{server.closeAllConnections();server.close();if(oldKey===undefined)delete process.env.ANTHROPIC_API_KEY;else process.env.ANTHROPIC_API_KEY=oldKey;if(oldBase===undefined)delete process.env.ANTHROPIC_BASE_URL;else process.env.ANTHROPIC_BASE_URL=oldBase;});
 const {askClaude}=await import('../src/ai/ask.ts');const {answer}=await import('../src/answer/answer.ts');
 const scope={dir,user:'payer',ref:'same-question-and-postcheck',kind:'question'};
 const req={kind:'case' as const,system:'모의 검사',user:'모의 입력',schema:{type:'object',properties:{},additionalProperties:false},maxTokens:100};
 assert.equal((await billingContext(scope,()=>askClaude(req))).ok,true);
 assert.equal((await billingContext(scope,()=>answer('모의 질문',{model:'claude-opus-5',grounded:false}))).text,'모의 답변');
 let b=await billingHistory(dir,'payer');assert.equal(b.balance,19911);assert.equal(b.reserved,0);
 assert.ok(b.items.filter(e=>e.kind==='ai').every(e=>e.details?.ref===scope.ref));
 fail=true;assert.equal((await billingContext(scope,()=>askClaude(req))).ok,false);
 fail=false;cut=true;await assert.rejects(billingContext(scope,()=>answer('모의 질문',{model:'claude-opus-5',grounded:false})));
 b=await billingHistory(dir,'payer');assert.equal(b.balance,19911);assert.equal(b.reserved,0);assert.equal(calls,4);assert.equal(counts,4);
 // 무료인 countTokens의 일시 오류(5xx)는 선불이라도 SDK가 다시 시도한다 — 질문이 '입력량 확인 실패'로 끝나지 않는다. 유료 생성 호출은 여전히 1번만.
 cut=false;countFail=true;assert.equal((await billingContext(scope,()=>answer('모의 질문',{model:'claude-opus-5',grounded:false}))).text,'모의 답변');
 assert.equal(counts,6);assert.equal(calls,5);
 countFail=true;assert.equal((await billingContext(scope,()=>askClaude(req))).ok,true);assert.equal(counts,8);assert.equal(calls,6);
 b=await billingHistory(dir,'payer');assert.equal(b.reserved,0);assert.equal(b.items.filter(e=>e.kind==='ai').length,4);
});
