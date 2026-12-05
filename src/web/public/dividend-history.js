const DividendHistoryUI=(()=>{
 const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const kinds=[['purchase','매입·출자'],['earnings_bonus','이익준비금 무상주'],['premium_bonus','일반 주식발행초과금 무상주'],['sale','중간 양도']];
 function template(p){return `<div id="dividendHistory" class="full"><p class="intro">같은 종류 주식의 취득·무상주 배정·양도 내역을 <b>날짜순</b>으로 입력하세요. 매입·출자는 주당 가격이 아닌 취득금액 합계입니다. 무상주는 이번에 받은 주식 수만, 양도는 매도 수량만 적습니다.</p><div id="dividendHistoryRows"></div><button type="button" class="btn-soft" id="dividendAddHistory">내역 추가</button><small> 최대 30건 · 중간 양도 후 다시 취득한 경우는 별도 검토</small><div id="dividendHistoryCorporate" class="dividend-fields" style="margin-top:12px"><label class="cf"><span>법인의 유가증권 평가방법</span><select name="valuationMethod" required><option value="">선택하세요</option><option value="total_average" ${p.get('valuationMethod')==='total_average'?'selected':''}>총평균법</option><option value="unknown">다른 방법·미확인</option></select></label><label class="cf"><span>장부에 반영한 이번 감자 처분손익(원·선택)</span><input name="bookGain" type="number" step="1" value="${esc(p.get('bookGain')||'')}" placeholder="미입력 시 세무조정 생략"><small>처분이익은 양수, 처분손실은 음수. 전기 세무조정이 반영되어 있고 다른 주식 평가손익은 없을 때만 입력하세요.</small></label></div></div>`;}
 function mount(p,changed){
  const root=document.getElementById('dividendHistoryRows');let id=0;
  const sync=()=>{for(const row of root.children){const purchase=row.querySelector('[data-history="kind"]').value==='purchase',amount=row.querySelector('[data-history="amount"]');amount.disabled=document.getElementById('dividendHistory').hidden||!purchase;amount.required=purchase;amount.closest('label').hidden=!purchase;}}
  function add(v={}){
   if(root.children.length>=30)return;const n=++id,row=document.createElement('fieldset');row.className='card';row.style.margin='12px 0';
   row.innerHTML=`<legend>취득·변동 내역 ${n}</legend><div class="dividend-fields"><label class="cf"><span>구분</span><select data-history="kind" aria-label="내역 ${n} 구분" required><option value="">선택하세요</option>${kinds.map(([k,t])=>`<option value="${k}" ${v.kind===k?'selected':''}>${t}</option>`).join('')}</select></label><label class="cf"><span>취득·배정·양도일</span><input data-history="date" aria-label="내역 ${n} 날짜" type="date" required value="${esc(v.date||'')}"></label><label class="cf"><span>그때 변동한 주식 수(주)</span><input data-history="shares" aria-label="내역 ${n} 주식 수" type="number" min="1" step="1" required value="${esc(v.shares??'')}"></label><label class="cf"><span>매입·출자 취득금액 합계(원)</span><input data-history="amount" aria-label="내역 ${n} 취득금액" type="number" min="0" step="1" value="${esc(v.amount??'')}"></label></div><button type="button" class="btn-soft" aria-label="내역 ${n} 삭제">이 내역 삭제</button>`;
   row.querySelector('button').onclick=()=>{row.remove();changed();};root.append(row);sync();
  }
  function set(rows){root.innerHTML='';id=0;for(const row of rows.slice(0,30))add(row&&typeof row==='object'?row:{});}
  let rows;try{rows=JSON.parse(p.get('shareHistory')||'null');}catch{}set(Array.isArray(rows)&&rows.length?rows:[{}]);
  document.getElementById('dividendAddHistory').onclick=()=>{add();changed();};
  return {set,sync};
 }
 function query(){return [...document.getElementById('dividendHistoryRows').children].map(row=>{const get=k=>row.querySelector(`[data-history="${k}"]`).value,number=k=>get(k)===''?null:Number(get(k)),kind=get('kind');return {date:get('date'),kind,shares:number('shares'),...(kind==='purchase'?{amount:number('amount')}:{} )};});}
 return {template,mount,query};
})();
