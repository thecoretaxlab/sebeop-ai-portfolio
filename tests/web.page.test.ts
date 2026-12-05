// 화면(src/web/public/index.html) 스크립트가 문법 오류 없이 읽히는지. 한 군데만 틀려도 화면 전체가 빈다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { runInNewContext, Script } from "node:vm";

const html = readFileSync(path.join(import.meta.dirname, "..", "src", "web", "public", "index.html"), "utf8").replaceAll("\r\n", "\n");

test("index.html 스크립트 문법", () => {
  const code = html.match(/<script>([\s\S]*)<\/script>/)?.[1];
  assert.ok(code, "<script> 블록이 있어야 한다");
  assert.doesNotThrow(() => new Script(code, { filename: "index.html" }));
});
test('계산기 메뉴는 하나이며 선택 목록 검색과 기존 주소를 유지한다',()=>{
  const pick=(re:RegExp)=>{const s=html.match(re)?.[0];assert.ok(s);return s;};
  const code=[pick(/^const esc = .*$/m),pick(/^const CALCULATORS = \[[\s\S]*?^\];/m),pick(/^function calculatorCards\(.*\n[\s\S]*?^\}/m),pick(/^function sideBar\(\) \{[\s\S]*?^\}/m)].join('\n');
  const context={URLSearchParams,location:{search:'?view=dividend'},ICON:{search:'',ask:'',cal:''}};
  const nav=runInNewContext(code+'\nsideBar()',context);
  assert.equal((nav.match(/href="\?view=calculators"/g)||[]).length,1);assert.ok(!nav.includes('href="?view=gift"'));assert.match(nav,/sitem on[^>]*href="\?view=calculators"/);
  const all=runInNewContext(code+'\ncalculatorCards()',{...context});for(const view of ['calc','gift','acq','dividend','compare'])assert.ok(all.includes('?view='+view));
  const filtered=runInNewContext(code+'\ncalculatorCards("의제 배당")',{...context});assert.ok(filtered.includes('?view=dividend'));assert.ok(!filtered.includes('?view=gift'));
  const route=pick(/^function route\(\) \{[\s\S]*?^\}/m);
  for(const [view,expected] of [['calc','renderCalc'],['gift','renderGift'],['acq','renderAcq'],['compare','renderCompare'],['dividend','renderDividend'],['calculators','renderCalculators']]){
    const callbacks=Object.fromEntries(['renderCalc','renderGift','renderAcq','renderCompare','renderDividend','renderCalculators'].map(n=>[n,()=>n]));
    assert.equal(runInNewContext(route+'\nroute()',{URLSearchParams,location:{search:'?view='+view},...callbacks}),expected);
  }
});
for (const file of ["admin.html", "account.html", "history.html"]) test(`${file} 스크립트 문법`, () => {
  const source = readFileSync(path.join(import.meta.dirname, "..", "src", "web", "public", file), "utf8");
  const code = source.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(code); assert.doesNotThrow(() => new Script(code, { filename: file }));
});

test('공용 이력 화면은 평가·검토를 분리하고 미검토 배지를 강요하지 않으며 입력 글을 이스케이프한다',()=>{
  const js=readFileSync(path.join(import.meta.dirname,'../src/web/public/activity-ui.js'),'utf8');
  const ui=runInNewContext(js+'\nActivityUI');
  const ev={id:'20261013-120000-aaaaaa',kind:'ask',preview:'<script>alert(1)</script>',at:'2026-10-13T03:00:00Z',payload:{},outcome:{status:'found'},review:'pending',feedback:{wrong:1}};
  const row=ui.row(ev,true);assert.ok(row.includes('&lt;script&gt;'));assert.ok(!row.includes('<script>'));assert.ok(!row.includes('미검토'));assert.ok(!row.includes('검토 표시 없음'));assert.ok(row.includes('이용자: 틀린 것 같음'));
  const verified=ui.row({...ev,review:'verified'},true);assert.ok(verified.includes('관리자: 내용 확인 완료'));
  assert.ok(!ui.row({...ev,review:'verified'}).includes('관리자:'));
  const dividend=ui.row({...ev,kind:'calc',payload:{calc:'dividend',summary:{deemedDividend:50000000}}});assert.ok(dividend.includes('의제배당 금액'));assert.ok(!dividend.includes('납부세액'));
});

test("사건 본문 칸이 '(내용없음)' · 틀 자리표시뿐이면 화면도 비어 있다고 알린다(질문 모드 get_document와 같은 기준)", () => {
  const pick = (re: RegExp) => html.match(re)?.[0];
  const parts = [/^const esc = .*$/m, /^const TABLE_ROW = .*$/m, /^const FORMULA_ROW = .*$/m, /^function blocksOf\(text\) \{[\s\S]*?\n\}/m, /^function missingTablesNote\(text, link\) \{[\s\S]*?\n\}/m].map(pick);
  assert.ok(parts.every(Boolean), "화면 파일에서 함수를 찾지 못함");
  const note = (text: string): string => runInNewContext(`${parts.join("\n")}\nmissingTablesNote(input, "")`, { input: text });
  assert.ok(note("@f_str2#").includes("비어 있습니다"));
  assert.ok(note(" (내용없음) ").includes("비어 있습니다"));
  assert.equal(note("이 건 심판청구는 심리결과 청구주장이 이유 없으므로 주문과 같이 결정한다."), "");
});

test('선불 충전 화면 스크립트 문법',()=>{const js=readFileSync(path.join(import.meta.dirname,'../src/web/public/billing-ui.js'),'utf8');assert.doesNotThrow(()=>new Script(js));});

test('주주별 결과와 저장 이력: 보류를0원으로 표시하지 않고 명세서 원본을 연결',()=>{
 const js=readFileSync(path.join(import.meta.dirname,'../src/web/public/dividend-batch.js'),'utf8');assert.doesNotThrow(()=>new Script(js));
 const ui=runInNewContext(readFileSync(path.join(import.meta.dirname,'../src/web/public/activity-ui.js'),'utf8')+'\nActivityUI');
 const r={batch:true,status:'found',asOf:'2025-07-01',resultId:'safe-record',summary:{participantCount:1,calculatedCount:1,withholdingCount:0,heldCount:1,deemedDividend:100000,total:null,incomeTax:null,localTax:null},partial:{deemedDividend:100000,total:0},rows:[{code:'S001',input:{shareholder:'individual'},result:{status:'found',summary:{deemedDividend:100000},withholding:{status:'not_available',message:'기징수 <img>'}}}],notes:[]};
 const h=ui.resultView(r);assert.match(h,/세액 미확정/);assert.match(h,/기징수 &lt;img&gt;/);assert.ok(!h.includes('<img>'));assert.match(h,/format=csv/);
 assert.ok(!ui.resultView({...r,historySaved:false}).includes('format=csv'));
 assert.equal(ui.title({kind:'calc',payload:{calc:'dividend',summary:r.summary}}),'의제배당 · 주주별 1명');
});

test('의제배당 화면은 개인 보조의 법인 적용·혼합재원·취득특례를 구체적으로 안내',()=>{
 const code=html.match(/^function dividendScope\(v\) \{[\s\S]*?^\}/m)?.[0];assert.ok(code);
 const scope=(v:object)=>runInNewContext(code+'\ndividendScope(v)',{v});
 assert.match(scope({event:'redemption',shareholder:'corporate',basisMethod:'average',basisReview:'ordinary'}),/신고한 유가증권/);
 assert.match(scope({event:'capitalization',capitalSource:'mixed'}),/재원별/);
 assert.match(scope({event:'capitalization',capitalizationType:'stock_dividend'}),/발행금액/);
 assert.match(scope({event:'redemption',basisReview:'bonus'}),/2년/);
 assert.equal(scope({event:'redemption',shareholder:'individual',basisMethod:'average',basisReview:'ordinary'}),'');
 assert.equal(scope({event:'capitalization',capitalizationType:'reserve',capitalSource:'earnings',shareholder:'corporate',corporateKind:'ordinary'}),'');
});
test('의제배당 메모는 세액과 구분하고 당시 근거·조건·판·기록 번호를 함께 복사',()=>{
 const code=html.match(/^function dividendMemo\(r\)\{[\s\S]*?^\}/m)?.[0];assert.ok(code);
 const r={input:{event:'capitalization',shareholder:'individual'},asOf:'2025-07-01',summary:{deemedDividend:5000000,taxBasis:null},steps:[{label:'의제배당 금액',amount:5000000,formula:'신주 평가액'}],cites:[{cite:'소득세법 제17조',used:'자본전입'}],notes:['이익잉여금 단일 재원'],sources:[],checklist:[{title:'준비할 자료',items:['신주배정표']}],meta:{calcVersion:'2026-10-14.1'},resultId:'test-original-id'};
 const memo=runInNewContext(code+'\ndividendMemo(r)',{r,won:(n:number)=>n.toLocaleString('ko-KR')});
 for(const text of ['5,000,000원 (납부세액 아님)','소득세법 제17조','이익잉여금 단일 재원','신주배정표','2026-10-14.1','test-original-id'])assert.ok(memo.includes(text));
 assert.ok(!memo.includes('취득가액: 0'));assert.ok(!memo.includes('undefined'));
});

test('개인·관리자 저장 결과에서도 의제배당의 새 입력명과 취득 내역·근거를 읽을 수 있음',()=>{
 const js=readFileSync(path.join(import.meta.dirname,'../src/web/public/activity-ui.js'),'utf8');assert.doesNotThrow(()=>new Script(js));const ui=runInNewContext(js+'\nActivityUI');
 const fields=ui.fields({basisMethod:'average',shareKind:'par',corporateKind:'ordinary',acquisitionLots:[{date:'2024-01-01',shares:1000,amount:20000000},{date:'<img onerror=x>',shares:10,amount:1}]});
 for(const text of ['개인 총평균 보조','액면주식','일반 내국법인','취득금액 합계(원)','20,000,000'])assert.ok(fields.includes(text));assert.ok(!fields.includes('<img'));
 const result=ui.resultView({status:'found',summary:{proceeds:5000000,taxBasis:null,difference:null,deemedDividend:5000000},sources:[{title:'서면1팀-711',used:'일반 개인'}],checklist:[{title:'검토 자료',items:['신주배정표','<script>']}]});assert.ok(result.includes('신주배정표'));assert.ok(result.includes('서면1팀-711'));assert.ok(!result.includes('<script>'));assert.ok(!result.includes('대상분 세무상 취득가액'));
});

test('원천징수 결과·보류·법인 비대상은 본인/관리자 이력과 복사 메모에서 구분',()=>{
 const js=readFileSync(path.join(import.meta.dirname,'../src/web/public/activity-ui.js'),'utf8'),ui=runInNewContext(js+'\nActivityUI');
 const w={status:'found',incomeTax:7000000,localTax:700000,total:7700000,withholdingDate:'2025-07-01',steps:[],cites:[],sources:[{title:'<script>',url:'javascript:alert(1)',used:'공식 근거'}],notes:['현금 없어도 원천징수 확인']};
 const shown=ui.resultView({status:'found',summary:{deemedDividend:50000000},withholding:w});for(const value of ['7,700,000','7,000,000','700,000','2025-07-01','최종 종합소득세·법인세는 별도'])assert.ok(shown.includes(value));assert.ok(!shown.includes('javascript:'));assert.ok(!shown.includes('<script>'));
 const held=ui.withholdingView({status:'not_available',message:'기징수 확인 <img>'});assert.ok(held.includes('계산 보류'));assert.ok(held.includes('&lt;img&gt;'));assert.ok(!held.includes('<b>0원'));
 const corp=ui.withholdingView({...w,status:'not_subject',incomeTax:0,localTax:0,total:0,withholdingDate:null});assert.ok(corp.includes('원천징수 비대상'));assert.ok(!corp.includes('원천징수 기준일'));
 assert.equal(ui.withholdingView(undefined),'');assert.match(ui.withholdingView({status:'not_requested'}),/계산하지 않았습니다/);
 const code=html.match(/^function dividendMemo\(r\)\{[\s\S]*?^\}/m)?.[0];assert.ok(code);
 const r={input:{event:'redemption',shareholder:'individual'},asOf:'2025-07-01',summary:{deemedDividend:50000000},steps:[],cites:[],notes:[],withholding:w};
 const memo=runInNewContext(code+'\ndividendMemo(r)',{r,ActivityUI:ui,won:(n:number)=>n.toLocaleString('ko-KR')});assert.ok(memo.includes('7,700,000원'));assert.ok(memo.includes('현금 없어도'));
 assert.ok(html.includes('<script src="/assets/activity-ui.js"></script>'),'메인 계산 화면도 같은 표시 함수를 로드');
});


test('무상주 이력 UI·저장본은 날짜순 입력과 분수 금액·주식 유보를 표시한다',()=>{
 const helper=readFileSync(path.join(import.meta.dirname,'../src/web/public/dividend-history.js'),'utf8');assert.doesNotThrow(()=>new Script(helper));assert.ok(html.includes('DividendHistoryUI.query()'));
 const ui=runInNewContext(readFileSync(path.join(import.meta.dirname,'../src/web/public/activity-ui.js'),'utf8')+'\nActivityUI');
 const amount={numerator:'627500000',denominator:'13',rounded:48269231,exact:false};
 const h={beforeShares:14000,remainingShares:6000,shortShares:{...amount,numerator:'4900',denominator:'1',rounded:4900,exact:true},allocationShares:{...amount,numerator:'9100',denominator:'1',rounded:9100,exact:true},beforeBasis:amount,redeemedBasis:amount,remainingBasis:{...amount,rounded:80769231},deemedDividend:amount,adjustment:{direction:'익금산입',account:'주식',disposition:'유보',amount:{...amount,rounded:22269231},formula:'<script>배분'}};
 const result=ui.resultView({status:'found',history:h,summary:{deemedDividend:48269231}});for(const value of ['22,269,231','주식','유보','반올림','627500000 ÷ 13','80,769,231'])assert.ok(result.includes(value));assert.ok(!result.includes('<script>'));
 assert.match(ui.historyText(h).join(' '),/627500000 ÷ 13/);
 const input=ui.fields({basisMethod:'history',shareHistory:[{date:'<img>',kind:'premium_bonus',shares:7000}]});assert.ok(input.includes('일반 발행초과금 무상주'));assert.ok(!input.includes('<img>'));
 const scope=html.match(/^function dividendScope\(v\) \{[\s\S]*?^\}/m)?.[0];assert.ok(scope);assert.equal(runInNewContext(scope+'\ndividendScope(v)',{v:{basisMethod:'history',basisReview:'bonus',event:'redemption',shareholder:'corporate',corporateKind:'ordinary',shareKind:'par'}}),'');
});

// ── 2026-10-17 화면 계약(docs/lessons.md 84~86) ──
const pub=(f:string)=>readFileSync(path.join(import.meta.dirname,'../src/web/public',f),'utf8').replaceAll('\r\n','\n');
const fn=(re:RegExp)=>{const s=html.match(re)?.[0];assert.ok(s,'화면 파일에서 찾지 못함: '+re);return s;};

test('84 모든 계산 결과 템플릿에는 피드백 단추(fbbox)와 이용 기록 고지(notice-rec)가 붙는다 — 주주별 일괄 포함',()=>{
  const boxes=[fn(/^const esc = .*$/m),fn(/^const NOTICE = .*$/m),fn(/^const noticeBox = .*$/m),fn(/^const FB_ISSUES = .*$/m),fn(/^function feedbackBox\(targetKind, target, inputHash\) \{[\s\S]*?^\}/m)].join('\n');
  assert.match(runInNewContext(boxes+'\nnoticeBox()'),/class="notice-rec"/);
  assert.match(runInNewContext(boxes+'\nfeedbackBox("calc","r1","h1")'),/class="fbbox" data-kind="calc" data-target="r1" data-hash="h1"/);
  for(const name of ['runCalc','runGift','runAcq']){const body=fn(new RegExp('^async function '+name+'\\(q\\) \\{[\\s\\S]*?^\\}','m'));assert.ok(body.includes('feedbackBox('),name);assert.ok(body.includes('noticeBox()'),name);}
  const dividend=fn(/^async function runDividend\(q\)\{[\s\S]*?^\}/m);assert.ok(dividend.includes('feedbackBox('));assert.ok(dividend.includes('noticeBox()'));
  assert.ok(fn(/^async function runCompare\(q\) \{[\s\S]*?^\}/m).includes('feedbackBox('));assert.ok(fn(/^async function renderCompare\(\) \{[\s\S]*?^\}/m).includes('noticeBox()'));
  const batch=pub('dividend-batch.js');assert.ok(batch.includes('feedbackBox('));assert.ok(batch.includes('noticeBox()'),'배치 결과에도 고지');
});

test('84 출처 링크는 공용 safeHref 허용 목록(https · law.go.kr · taxlaw.nts.go.kr)만 <a>로 — 1인 결과와 원천징수 근거가 같은 함수',()=>{
  const ui=runInNewContext(pub('activity-ui.js')+'\nActivityUI');
  for(const bad of ['javascript:alert(1)','http://law.go.kr/x','https://evil.example/law.go.kr/','https://law.go.kr.evil.example/','data:text/html,x',undefined])assert.equal(ui.safeHref(bad),'',String(bad));
  for(const ok of ['https://www.law.go.kr/LSW/x','https://law.go.kr/x','https://taxlaw.nts.go.kr/qt/USEQTA002P.do?ntstDcmId=1'])assert.equal(ui.safeHref(ok),ok);
  assert.equal(ui.sourceLink('<b>제목','javascript:alert(1)'),'&lt;b&gt;제목');
  assert.equal(ui.sourceLink('제목','https://taxlaw.nts.go.kr/a?b=1&c=2'),'<a href="https://taxlaw.nts.go.kr/a?b=1&amp;c=2" target="_blank" rel="noopener">제목</a>');
  const run=fn(/^async function runDividend\(q\)\{[\s\S]*?^\}/m);assert.ok(run.includes('ActivityUI.sourceLink(s.title,s.url)'));assert.ok(!run.includes('href="${esc(s.url)}"'));
  const w={status:'found',incomeTax:1,localTax:1,total:2,sources:[{title:'A',url:'https://taxlaw.nts.go.kr/a',used:'u'},{title:'B',url:'javascript:x',used:'u'}]};
  const shown=ui.withholdingView(w);assert.ok(shown.includes('href="https://taxlaw.nts.go.kr/a"'));assert.ok(!shown.includes('javascript:'));
});

test('85 종전 주소의 참/거짓 표기를 폼과 요청이 같은 뜻으로 읽고, 자동 계산은 그려진 폼으로 만든 쿼리를 보낸다',()=>{
  const code=[fn(/^const esc = .*$/m),fn(/^const isOn = .*$/m),fn(/^const boolOption = .*$/m),fn(/^function selectField\(.*$/m),fn(/^function checkField\(.*$/m),fn(/^function formQuery\(.*$/m),fn(/^const CALC_FIELDS = \[[\s\S]*?^\];/m),fn(/^const ACQ_FIELDS = \[[\s\S]*?^\];/m),fn(/^function renderCalc\(\) \{[\s\S]*?^\}/m),fn(/^function renderAcq\(\) \{[\s\S]*?^\}/m)].join('\n');
  class StubFormData{e:[string,string][];constructor(f:{entries:[string,string][]}){this.e=f.entries;}[Symbol.iterator](){return this.e[Symbol.iterator]();}}
  const render=(name:string,search:string,entries:[string,string][])=>{
    let shown='';const ran:URLSearchParams[]=[];const form={onsubmit:null,entries};
    const ctx={URLSearchParams,FormData:StubFormData,location:{search},document:{title:''},history:{replaceState(){}},$app:{set innerHTML(h:string){shown=h;},querySelector:()=>form},topBar:()=>'',calculatorNav:()=>'',runCalc:(q:URLSearchParams)=>ran.push(q),runAcq:(q:URLSearchParams)=>ran.push(q)};
    runInNewContext(code+'\n'+name+'()',ctx);return {shown,ran};
  };
  const checked=(h:string,k:string)=>{const m=h.match(new RegExp('<input type="checkbox" name="'+k+'" value="1" ?(checked)?>'));assert.ok(m,k);return !!m[1];};
  const selected=(h:string,k:string)=>h.match(new RegExp('<select name="'+k+'">[\\s\\S]*?</select>'))![0].match(/value="([^"]*)" selected/)?.[1];
  // 옛 체크박스 주소(adjustedArea=1)를 '해당'으로 그리고, 자동 계산은 주소가 아니라 그려진 폼(FormData)에서 만든다
  const acq=render('renderAcq','?view=acq&value=100000000&adjustedArea=1&temporaryTwo=1&corporate=false&metropolitan=1',[['value','100000000'],['adjustedArea','true'],['temporaryTwo','1']]);
  assert.equal(selected(acq.shown,'adjustedArea'),'true');assert.equal(selected(acq.shown,'metropolitan'),'1');
  assert.equal(checked(acq.shown,'temporaryTwo'),true);assert.equal(checked(acq.shown,'corporate'),false);
  assert.equal(acq.ran.length,1);assert.equal(acq.ran[0].get('adjustedArea'),'true');assert.equal(acq.ran[0].get('view'),'acq');assert.equal(acq.ran[0].has('corporate'),false);
  assert.equal(selected(render('renderAcq','?view=acq&adjustedArea=0',[]).shown,'adjustedArea'),'false');
  assert.equal(selected(render('renderAcq','?view=acq&adjustedArea=true',[]).shown,'adjustedArea'),'true');
  assert.equal(selected(render('renderAcq','?view=acq',[]).shown,'adjustedArea'),'');
  assert.equal(render('renderAcq','?view=acq&adjustedArea=1',[]).ran.length,0,'value 없이는 자동 계산하지 않음');
  // 'false' · '0'은 서버 booleanInput이 거짓으로 읽으므로 체크로 그리지 않는다. '1' · 'true' · 'on'만 체크
  const calc=render('renderCalc','?view=calc&transferPrice=1&oneHouse=false&nonBusinessLand=0&unregistered=on&basicDeductionUsed=true',[['transferPrice','1'],['unregistered','1'],['basicDeductionUsed','1']]);
  assert.equal(checked(calc.shown,'oneHouse'),false);assert.equal(checked(calc.shown,'nonBusinessLand'),false);assert.equal(checked(calc.shown,'unregistered'),true);assert.equal(checked(calc.shown,'basicDeductionUsed'),true);
  assert.equal(calc.ran[0].has('oneHouse'),false);assert.equal(calc.ran[0].get('unregistered'),'1');
});

test('85 계산기 선택은 방향키로 훑어도 옮기지 않고 이동 단추(Enter)로만 간다 — 이름이 두 번 읽히지 않음',()=>{
  const code=[fn(/^const esc = .*$/m),fn(/^const CALCULATORS = \[[\s\S]*?^\];/m),fn(/^function calculatorNav\(view\) \{[\s\S]*?^\}/m)].join('\n');
  const nav=runInNewContext(code+'\ncalculatorNav("dividend")');
  assert.ok(!nav.includes('onchange'));assert.match(nav,/<form onsubmit="[^"]*location\.href=/);assert.match(nav,/<button class="btn-soft">이동<\/button>/);
  assert.match(nav,/<select name="view">/);assert.ok(!/<select[^>]*aria-label/.test(nav));assert.match(nav,/<option value="dividend" selected>/);
  for(const view of ['calc','gift','acq','dividend','compare'])assert.ok(nav.includes('<option value="'+view+'"'));
});

test('85 배치 요청의 공통·행 키는 서버 parseDividendBatch 허용 목록과 1:1이고, 1인 폼의 입력명은 dividendInput이 읽는 이름이다',async()=>{
  const {parseDividendBatch}=await import('../src/calc/dividendBatch.ts');
  const batch=pub('dividend-batch.js');
  const keys=(re:RegExp)=>{const m=batch.match(re);assert.ok(m,String(re));return [...m[1].matchAll(/(?:\{|,)(\w+):/g)].map(x=>x[1]);};
  const shared=keys(/const shared=(\{[^}]*\})/),rows=keys(/return (\{code:[^}]*\})/);
  const sample:Record<string,unknown>={event:'redemption',incomeDate:'2025-07-01',domesticIssuer:true,factsConfirmed:true,uniqueShareholdersConfirmed:true,code:'S001',shareholder:'individual',basisReview:'ordinary',cash:1000,propertyValue:0,taxBasis:500,withholdingTreatment:'standard',withholdingSettlement:'single',withholdingConfirmed:true};
  const pick=(ks:string[])=>Object.fromEntries(ks.map(k=>{assert.ok(k in sample,'표본 값이 없는 새 키: '+k);return [k,sample[k]];}));
  assert.equal(typeof parseDividendBatch({shared:pick(shared),rows:[pick(rows)]}),'object',String(parseDividendBatch({shared:pick(shared),rows:[pick(rows)]})));
  // 키 하나를 더하거나 빼면 서버가 거부한다 — 화면 키 집합이 허용 목록과 양방향으로 같다는 뜻
  assert.equal(typeof parseDividendBatch({shared:pick(shared),rows:[{...pick(rows),memo:'x'}]}),'string');
  assert.equal(typeof parseDividendBatch({shared:{...pick(shared),note:'x'},rows:[pick(rows)]}),'string');
  for(const k of rows)assert.equal(typeof parseDividendBatch({shared:pick(shared),rows:[Object.fromEntries(Object.entries(pick(rows)).filter(([x])=>x!==k))]}),'string','행 키 누락: '+k);
  for(const k of shared)assert.equal(typeof parseDividendBatch({shared:Object.fromEntries(Object.entries(pick(shared)).filter(([x])=>x!==k)),rows:[pick(rows)]}),'string','공통 키 누락: '+k);
  const form=fn(/^function renderDividend\(\) \{[\s\S]*?^\}/m);
  const names=new Set([...form.matchAll(/(?:select|amount)\('(\w+)'|name="(\w+)"/g)].map(m=>m[1]||m[2]).filter(n=>!n.startsWith('lot_')));
  const server=readFileSync(path.join(import.meta.dirname,'../src/calc/deemedDividend.ts'),'utf8').match(/export function dividendInput\(p: URLSearchParams\)[\s\S]*?\n\}/)![0];
  const read=new Set([...server.matchAll(/p\.(?:get|has)\('(\w+)'\)/g)].map(m=>m[1]));
  assert.ok(names.size>=15,'폼 입력명을 읽지 못함');
  for(const n of names)assert.ok(read.has(n),'서버 dividendInput이 읽지 않는 폼 입력명: '+n);
});

test('86 화면은 월 이용료 상수를 갖지 않는다 — 서버 policy.monthlyKrw로 문구·미리보기를 만들고, 입금액이 이용료보다 적으면 안내하며 제출을 막는다',()=>{
  const js=pub('billing-ui.js');assert.ok(!/(?:4|9),?900/.test(js),'billing-ui.js에 금액 상수');
  assert.ok(!/(?:4|9),?900/.test(pub('admin.html').match(/<script>([\s\S]*?)<\/script>/)![1]),'admin.html 전달문에 금액 상수');assert.ok(pub('admin.html').includes('billing.policy.monthlyKrw'));
  const ui=runInNewContext(js+'\nBillingUI',{document:{getElementById:()=>null}});
  const d={balance:0,policy:{monthlyKrw:9900}};
  const low=ui.paymentPreview(d,1000,true);assert.equal(low.blocked,true);assert.match(low.text,/월 이용료 9,900원보다 적어/);assert.ok(!low.text.includes('-8,900'));
  const ok=ui.paymentPreview(d,29900,true);assert.equal(ok.blocked,false);assert.match(ok.text,/AI 잔액 20,000원 · 이용 기간 1개월 추가/);
  const exact=ui.paymentPreview(d,9900,true);assert.equal(exact.blocked,false);assert.match(exact.text,/AI 잔액 0원/);
  const noMonth=ui.paymentPreview(d,1000,false);assert.equal(noMonth.blocked,false);assert.equal(noMonth.text,'등록 후 AI 잔액 1,000원');
  const empty=ui.paymentPreview(d,'',true);assert.equal(empty.text,'');assert.equal(empty.blocked,false);
  assert.equal(ui.paymentPreview({balance:0,policy:{monthlyKrw:7000}},5000,true).blocked,true,'정책 금액이 바뀌면 화면도 따라간다');
  assert.equal(ui.paymentPreview({balance:0},5000,true).blocked,true,'정책이 없으면 등록하지 않는다');
});
