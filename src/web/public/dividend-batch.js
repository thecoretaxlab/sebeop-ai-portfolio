// 의제배당의 여러 주주 입력. 금액 계산은 서버의 기존 1인 계산기만 사용한다.
const DividendBatchUI=(()=>{
const e=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const select=(name,label,options,value)=>`<select name="${name}" aria-label="${e(label)}" required>${options.map(([v,t])=>`<option value="${v}" ${v===value?'selected':''}>${t}</option>`).join('')}</select>`;
const number=(name,label,value='')=>`<input name="${name}" aria-label="${e(label)}" type="number" min="0" step="1" inputmode="numeric" required value="${e(value)}" style="width:135px">`;
const conditions=[['standard','일반 · 전액 한 건 정산'],['prior','기징수·기신고 있음'],['split','분할 지급·징수'],['company_borne','회사 세금 대납'],['special','비실명·특례·신탁 등'],['unknown','조건 확인 필요'],['skip','배당 금액만 계산']];
function render(mount){
 mount.classList.add('calc');
 mount.innerHTML=`<div class="card"><h3>주주별 일괄 계산</h3><p>같은 감자·소각 또는 확정 청산의 주주를 한 행씩 입력하세요. 금액은 세금 공제 전 <b>원 단위</b>입니다. 자본전입·취득가액 보조 계산은 1인 계산을 사용하세요.</p><p class="note">실명·주민등록번호 대신 S001 같은 주주코드를 사용합니다. 코드와 실명의 대응표는 사무소에서 보관하세요. 같은 주주를 여러 코드로 나누지 마세요.</p>
 <form id="dividendBatchForm"><div class="dividend-fields"><label class="cf">거래 구분 ${select('event','일괄 거래 구분',[['redemption','감자·주식 소각'],['liquidation','확정된 청산']],'redemption')}</label><label class="cf">의제배당 귀속일 <input type="date" name="incomeDate" min="2025-01-01" required></label></div><p id="batchBasisHelp" class="intro"></p>
 <div style="overflow-x:auto"><table class="calc-t"><thead><tr><th>주주코드</th><th>주주 구분</th><th>현금 대가(원)</th><th>현물 평가액(원)</th><th>세무상 취득가액(원)</th><th>취득 이력</th><th>원천징수 조건</th><th></th></tr></thead><tbody id="dividendBatchRows"></tbody></table></div>
 <p><button type="button" class="btn-soft" id="batchAdd">주주 추가</button> <button type="button" class="btn-soft" id="batchExample">가상 3명 예시</button> <span id="batchCount"></span></p>
 <label class="confirm"><input type="checkbox" name="domesticIssuer" required>대가를 지급하는 법인이 내국법인임을 확인했습니다.</label>
 <label class="confirm"><input type="checkbox" name="factsConfirmed" required>결의서·주주명부·지급 내역으로 거래 구분, 귀속일과 각 주주의 대가·세무상 취득가액을 확인했습니다.</label>
 <label class="confirm"><input type="checkbox" name="uniqueShareholdersConfirmed" required>같은 주주는 한 행에만 입력했으며, 주주코드가 다른 사람을 구분하는 것을 확인했습니다.</label>
 <label class="confirm"><input type="checkbox" name="withholdingConfirmed" required>‘일반’으로 선택한 주주는 직접 주주이며, 개인은 실지명의·일반 과세입니다. 비과세·감면·외국납부세액 공제·기징수·분할·회사 대납이 있으면 각 행에서 해당 조건을 선택했습니다.</label>
 <p><button class="btn-soft" id="batchCalculate">주주별 계산하기</button></p></form></div><div id="dividendBatchOut" aria-live="polite"></div>`;
 const f=mount.querySelector('form'),body=mount.querySelector('#dividendBatchRows'),out=mount.querySelector('#dividendBatchOut');let next=0,version=0,busy=false;
 const invalidate=()=>{version++;out.innerHTML='';f.querySelectorAll('input[type="checkbox"]').forEach(c=>c.checked=false);};
 const sync=()=>{mount.querySelector('#batchCount').textContent=`${body.children.length}명 / 최대 50명`;mount.querySelector('#batchAdd').disabled=body.children.length>=50;mount.querySelector('#batchBasisHelp').textContent=f.elements.event.value==='liquidation'?'청산: 주주별 최종 분배총액(중간 분배 포함)과 전체 보유분 취득가액을 입력합니다. 이미 징수·신고한 금액이 있으면 해당 조건을 선택하세요.':'감자·소각: 이번 소각·감소 대상분의 취득가액을 입력합니다. 전체 보유분의 취득가액이나 회계상 장부가액을 그대로 넣지 마세요.';};
 function add(v={}){if(body.children.length>=50)return;const code=v.code||'S'+String(++next).padStart(3,'0'),row=document.createElement('tr');
  row.innerHTML=`<td><input name="code" aria-label="주주코드" value="${e(code)}" pattern="S[0-9]{3}" maxlength="4" required style="width:72px"></td><td>${select('shareholder','주주 구분',[['','선택'],['individual','개인 거주자'],['corporate','내국법인'],['nonresident','비거주자·외국법인']],v.shareholder||'')}</td><td>${number('cash','현금 대가',v.cash??'')}</td><td>${number('propertyValue','현물 평가액',v.propertyValue??0)}</td><td>${number('taxBasis','세무상 취득가액',v.taxBasis??'')}</td><td>${select('basisReview','취득 이력',[['','선택'],['ordinary','매입·출자 · 가액 확인'],['unknown','취득가액 불분명'],['bonus','무상주 포함'],['gift_inheritance','증여·상속 취득'],['option','주식매수선택권'],['reorganization','합병·분할 취득']],v.basisReview||'')}</td><td>${select('condition','원천징수 조건',[['','선택'],...conditions],v.condition||'')}</td><td><button type="button" class="btn-soft" aria-label="${e(code)} 행 삭제">삭제</button></td>`;
  row.querySelector('button').onclick=()=>{if(body.children.length===1){out.textContent='주주는 최소 한 명 입력해 주세요.';return;}row.remove();invalidate();sync();};body.append(row);sync();
 }
 f.oninput=ev=>{if(ev.target.type==='checkbox'){version++;out.innerHTML='';}else invalidate();sync();};
 mount.querySelector('#batchAdd').onclick=()=>{add();invalidate();};
 mount.querySelector('#batchExample').onclick=()=>{body.innerHTML='';next=0;f.elements.event.value='redemption';f.elements.incomeDate.value='2025-07-01';const common={shareholder:'individual',basisReview:'ordinary',condition:'standard'};add({...common,cash:150000000,taxBasis:100000000});add({...common,cash:7142,taxBasis:0});add({...common,shareholder:'corporate',cash:30000000,taxBasis:10000000});invalidate();out.innerHTML='<p class="note">서로 다른 주주 3명의 가상 사례입니다. 신고 완료 자료가 아닙니다. 조건을 확인한 뒤 계산하세요.</p>';};
 f.onsubmit=async ev=>{ev.preventDefault();if(busy)return;const start=version;busy=true;mount.querySelector('#batchCalculate').disabled=true;out.textContent='주주별로 계산하는 중…';
  const shared={event:f.elements.event.value,incomeDate:f.elements.incomeDate.value,domesticIssuer:f.elements.domesticIssuer.checked,factsConfirmed:f.elements.factsConfirmed.checked,uniqueShareholdersConfirmed:f.elements.uniqueShareholdersConfirmed.checked};
  const rows=[...body.children].map(row=>{const v=Object.fromEntries([...row.querySelectorAll('input,select')].map(x=>[x.name,x.value]));const c=v.condition;return {code:v.code,shareholder:v.shareholder,basisReview:v.basisReview,cash:Number(v.cash),propertyValue:Number(v.propertyValue),taxBasis:Number(v.taxBasis),withholdingTreatment:c==='skip'?'skip':c==='special'?'special':'standard',withholdingSettlement:['prior','split','company_borne','unknown'].includes(c)?c:'single',withholdingConfirmed:f.elements.withholdingConfirmed.checked};});
  try{const r=await uiPost('/api/calc/dividend/batch',{shared,rows});if(version!==start||!out.isConnected)return;out.innerHTML=r.status==='found'?ActivityUI.batchView(r)+feedbackBox('calc',r.resultId,r.meta?.inputHash)+noticeBox():`<p class="note">${e(r.message||'계산하지 못했습니다.')}</p>`;}catch(err){if(version===start&&out.isConnected)out.textContent='계산하지 못했습니다. '+err.message;}finally{busy=false;if(mount.isConnected)mount.querySelector('#batchCalculate').disabled=false;}
 };
 add();add();sync();
}
return {render};
})();
