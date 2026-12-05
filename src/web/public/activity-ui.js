const ActivityUI=(()=>{
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// 출처 링크는 공식 원문 사이트의 https 주소만 <a>로 연다. 그 밖(javascript: 등 다른 스킴·사이트)은 제목 글자만 보인다 — 1인 의제배당 결과(index.html)와 원천징수 근거가 같은 함수를 쓴다.
const safeHref=u=>/^https:\/\/(?:www\.)?(?:law\.go\.kr|taxlaw\.nts\.go\.kr)\//.test(String(u??''))?String(u):'';
const sourceLink=(title,url)=>safeHref(url)?`<a href="${esc(safeHref(url))}" target="_blank" rel="noopener">${esc(title)}</a>`:esc(title);
const kindNames={search:'검색',article_view:'조문 열람',doc_view:'문서 열람',calc:'계산기',compare:'경우 비교',ask:'질문',feedback:'이용 의견'},reviewNames={pending:'검토 표시 없음',verified:'내용 확인 완료',needs_fix:'수정 필요',excluded:'사례 활용 제외'},calcNames={cgt:'양도소득세',gift:'증여세',acq:'취득세',dividend:'의제배당'};
const fieldNames={incomeDate:'의제배당 귀속일',shareholder:'주주 구분',event:'거래 구분',domesticIssuer:'내국법인 지급',basisReview:'취득가액 검토',factsConfirmed:'사실관계 확인',cash:'현금 대가',propertyValue:'금전 외 재산 평가액',taxBasis:'대상분 세무상 취득가액',proceeds:'대가 합계',difference:'대가와 취득가액 차액',deemedDividend:'의제배당 금액',transferDate:'양도일',acquisitionDate:'취득일',giftDate:'증여일',transferPrice:'양도가액',acquisitionPrice:'취득가액',expenses:'필요경비',asset:'자산 종류',oneHouse:'1세대 1주택',residenceYears:'거주 연수',holdingYears:'보유 연수',giftValue:'증여가액',value:'가액',relationship:'증여자와의 관계',minor:'미성년 여부',debt:'인수 채무',priorGifts:'종전 증여',deductionUsed:'기사용 공제',marriageDeduction:'혼인·출산 공제',cause:'취득 원인',area:'면적',areaM2:'전용면적(㎡)',houseCount:'주택 수',adjustedArea:'조정대상지역',firstHome:'생애최초',corporation:'법인 여부',asOf:'기준일',tax:'산출세액',localTax:'지방소득세',total:'합계',payable:'납부할 세액',taxBase:'과세표준',rate:'세율',rateLabel:'적용 세율',deadline:'신고·납부 기한',deduction:'공제',basicDeduction:'기본공제',ltDeduction:'장기보유특별공제',gain:'양도차익',taxableGain:'과세대상 양도차익',income:'양도소득금액',taxableValue:'증여세 과세가액',aggregated:'합산가액',surcharge:'할증세액',priorTaxCredit:'기납부세액공제',filingCredit:'신고세액공제',acquisitionTax:'취득세',educationTax:'지방교육세',ruralTax:'농어촌특별세',heavy:'중과 여부',exempt:'비과세 여부',belowMinimum:'과세최저한 미달',title:'제목',label:'이름',shared:'공통 입력',scenarios:'비교 시나리오',message:'안내',reason:'사유',fields:'확인할 입력',status:'처리 상태',calc:'계산기',inputHash:'입력 식별값',preset:'비교 유형',notesCount:'유의사항 수'};
const values={individual:'국내 거주자 개인',corporate:'내국법인',nonresident:'비거주자·외국법인',redemption:'감자·주식 소각',liquidation:'해산 잔여재산 분배',ordinary:'매입·출자분 취득가액 확인',unknown:'취득가액 미확인',bonus:'무상주 이력',gift_inheritance:'증여·상속 취득',option:'주식매수선택권',reorganization:'합병·분할 취득',capitalization:'자본전입',merger:'합병',split:'분할',reserve_reduction:'자본준비금 감액배당',sale:'단순 주식 매매',conversion:'조직변경',true:'예',false:'아니요',house:'주택',land:'토지',building:'건물',purchase:'매매',gift:'증여',inheritance:'상속',spouse:'배우자',parent:'직계존속',child:'직계비속',other:'기타',found:'완료',not_available:'확인 불가',error:'실패'};
Object.assign(fieldNames,{firstHomeType:'생애최초 주택 유형',unitRegistered:'호수별 전용면적 구분 기재',depopulationArea:'인구감소지역',firstHomeEducationTax:'관할 확인 후 입력한 지방교육세',relation:'증여자와의 관계',recipientMinor:'수증자 미성년 여부',recipientResident:'수증자 거주자 여부',generationSkip:'세대생략 여부',priorGiftsValue:'합산 대상 종전 증여가액',priorGiftsTax:'종전 증여 산출세액',priorGiftsDeduction:'종전 증여재산공제',priorGiftsTaxBase:'종전 증여 과세표준',marriageBirthDeduction:'혼인·출산 증여재산공제',appraisalFee:'감정평가 수수료',filedOnTime:'기한 내 신고',installmentYears:'연부연납 희망 연수',property:'취득 재산 종류',wholeHouseValue:'전체 주택 가액',standardValue:'시가표준액',exclusiveArea:'전용면적(㎡)',onerousBracketBasis:'부담부증여 유상 부분 구간 기준',temporaryTwo:'일시적 2주택',corporate:'법인 취득',donorOneHouse:'증여자 1세대 1주택',inheritOneHouse:'상속 1가구 1주택',metropolitan:'수도권',redevelopmentArea:'정비·사업시행구역',ruralSmallHouseArea:'수도권 밖 비도시 읍·면',converted:'환산취득가액 조건',nonBusinessLand:'비사업용 토지',unregistered:'미등기 양도',basicDeductionUsed:'기본공제 기사용',membership:'조합원입주권 조건'});
Object.assign(values,{apartment:'일반 아파트',nonapartment:'연립·다세대',urban:'도시형 생활주택',multifamily:'다가구주택',ascendant:'직계존속',descendant:'직계비속',relative:'그 밖의 친족',none:'해당 없음',two:'2주택 중과 대상',three:'3주택 이상 중과 대상',membership:'조합원입주권',presale:'분양권',inherit:'상속',debt:'인수 채무액',whole:'전체 주택 가액'});

Object.assign(fieldNames,{basisMethod:'취득가액 계산 방식',specialFactsConfirmed:'별도 적용 조건 확인',acquisitionLots:'취득 내역',affectedShares:'대상 주식 수(주)',shareKind:'액면·무액면 구분',parValue:'1주 액면가액(원)',acquiredOn:'대상 주식 취득일',capitalAtAcquisition:'취득일 당시 자본금(원)',issuedSharesAtAcquisition:'취득일 당시 발행주식총수(주)',capitalizationType:'자본전입 방식',capitalSource:'전입 재원',corporateKind:'주주 법인 종류',receivedShares:'본인 배정 신주 수(주)',capitalTransferred:'이번 자본전입액(원)',totalNewShares:'이번 신규발행 총수(주)'});
Object.assign(fieldNames,{shareHistory:'주식 취득·변동 내역',bookGain:'장부 처분손익(원)',valuationMethod:'유가증권 평가방법'});
const dividendValues={valuationMethod:{total_average:'총평균법'},basisMethod:{history:'취득·무상주·양도 내역 계산',direct:'확인한 금액 직접 입력',average:'개인 총평균 보조',par:'취득가액 불분명 시 액면 대체'},shareKind:{par:'액면주식',no_par:'무액면주식'},capitalizationType:{reserve:'잉여금 자본전입',stock_dividend:'상법상 주식배당'},capitalSource:{earnings:'이익잉여금',capital_reserve:'자본준비금',revaluation:'재평가적립금',mixed:'혼합 재원',unknown:'미확인'},corporateKind:{ordinary:'일반 내국법인',investment:'투자회사등',unknown:'미확인'}};
function fieldValue(k,v){
 if(k==='shareHistory'&&Array.isArray(v))return '<div class="scroll"><table><thead><tr><th>일자</th><th>구분</th><th>주식 수</th><th>매입·출자 취득금액</th></tr></thead><tbody>'+v.map(l=>'<tr><td>'+esc(l?.date)+'</td><td>'+esc({purchase:'매입·출자',earnings_bonus:'이익준비금 무상주',premium_bonus:'일반 발행초과금 무상주',sale:'중간 양도'}[l?.kind]||l?.kind)+'</td><td>'+esc(val(l?.shares))+'</td><td>'+esc(l?.kind==='purchase'?val(l?.amount):'해당 없음')+'</td></tr>').join('')+'</tbody></table></div>';
 if(k==='acquisitionLots'&&Array.isArray(v))return '<div class="scroll"><table><thead><tr><th>취득일</th><th>주식 수(주)</th><th>취득금액 합계(원)</th></tr></thead><tbody>'+v.map(l=>`<tr><td>${esc(l?.date)}</td><td>${esc(val(l?.shares))}</td><td>${esc(val(l?.amount))}</td></tr>`).join('')+'</tbody></table></div>';
 return esc(dividendValues[k]?.[String(v)]??val(v));
}

Object.assign(fieldNames,{withholdingTreatment:'원천징수 계산 범위',withholdingSettlement:'원천징수 정산 조건',withholdingConfirmed:'원천징수 적용 조건 확인'});
Object.assign(dividendValues,{withholdingTreatment:{standard:'일반 원천징수 연결',special:'특례 등 별도 검토',skip:'의제배당 금액만 계산'},withholdingSettlement:{single:'한 명의 전액 한 건 정산',prior:'기징수·기신고 있음',split:'분할 지급·징수',company_borne:'지급 법인이 세금 부담',unknown:'미확인'}});

function historyText(h){
 if(!h)return [];
 const exact=x=>x.exact?val(x.rounded):x.numerator+' ÷ '+x.denominator;
 return ['취득·변동 이력에 따른 감자 계산', '금액은 최종 원 단위 반올림 표시입니다. 분수값은 중간 반올림 없이 보존하며 신고 끝수 규칙과 구분합니다.',
 '감자 전 보유 '+val(h.beforeShares)+'주 / 단기소각 대상 '+exact(h.shortShares)+'주 / 취득가액 배분 대상 '+exact(h.allocationShares)+'주',
 '감자 전 세무상 취득가액: '+exact(h.beforeBasis)+'원', '소각분 세무상 취득가액: '+exact(h.redeemedBasis)+'원',
 '감자 후 잔존 '+val(h.remainingShares)+'주 / 세무상 가액: '+exact(h.remainingBasis)+'원',
 '의제배당 정확한 금액: '+exact(h.deemedDividend)+'원',
 ...(h.adjustment?[h.adjustment.direction+' '+h.adjustment.account+' '+val(h.adjustment.amount.rounded)+'원 ('+h.adjustment.disposition+')',h.adjustment.formula]:[])];
}
function historyView(h){
 if(!h)return '';
 const x=v=>v.exact?esc(val(v.rounded)):esc(v.numerator)+' ÷ '+esc(v.denominator);
 const a=h.adjustment;
 return '<section class="card" style="margin-top:12px"><h3>취득가액 배분과 남은 주식</h3><p class="note">금액은 최종 원 단위 반올림 표시입니다. 아래 정확한 분수값을 보존했으며 신고의 끝수 처리와는 구분합니다.</p><p>감자 전 '+esc(val(h.beforeShares))+'주 · 단기소각 대상 '+x(h.shortShares)+'주 · 취득가액 배분 대상 '+x(h.allocationShares)+'주</p><p>감자 후 '+esc(val(h.remainingShares))+'주 / 세무상 가액 <b>'+esc(val(h.remainingBasis.rounded))+'원</b></p>'+(a?'<p><b>'+esc(a.direction)+' '+esc(a.account)+' '+esc(val(a.amount.rounded))+'원 ('+esc(a.disposition)+')</b></p><p>'+esc(a.formula)+'</p>':'')+'<details><summary>반올림 전 정확한 금액 보기</summary><ul>'+[['감자 전 취득가액',h.beforeBasis],['소각분 취득가액',h.redeemedBasis],['감자 후 취득가액',h.remainingBasis],['의제배당',h.deemedDividend],...(a?[['세무조정 절대금액',a.amount]]:[])].map(([label,v])=>'<li>'+esc(label)+': '+x(v)+'원</li>').join('')+'</ul></details></section>';
}

function withholdingText(w){
 if(!w)return [];
 if(w.status==='not_requested')return ['원천징수: 계산하지 않음'];
 if(w.status==='not_available')return ['원천징수 계산 보류: '+w.message];
 return [w.status==='not_subject'?'원천징수 비대상 (법인세 비과세 아님)':'원천징수·특별징수',`국세 ${val(w.incomeTax)}원 / 지방소득세 ${val(w.localTax)}원 / 합계 ${val(w.total)}원`,...(w.withholdingDate?[`원천징수 기준일: ${w.withholdingDate}`]:[]),...(w.steps||[]).map(s=>s.label+': '+val(s.amount)+'원 / '+s.formula),...(w.cites||[]).map(c=>c.cite+' — '+c.used),...(w.sources||[]).map(s=>s.title+' '+s.url),...(w.notes||[])];
}
function withholdingView(w){
 if(!w)return '';
 if(w.status==='not_requested')return '<p class="note">원천징수는 계산하지 않았습니다.</p>';
 if(w.status==='not_available')return `<section class="note" role="status"><h3>원천징수 계산 보류</h3><p>${esc(w.message)}</p><p>위 의제배당 금액은 계산됐지만 원천징수세액을 0원으로 판단한 것은 아닙니다.</p></section>`;
 const title=w.status==='not_subject'?'원천징수 비대상':'원천징수·특별징수 합계';
 return `<section class="card" style="margin-top:12px"><h3>${title}</h3><p class="total"><b>${esc(val(w.total))}원</b></p><p>국세 ${esc(val(w.incomeTax))}원 · 지방소득세 ${esc(val(w.localTax))}원</p>${w.withholdingDate?`<p>원천징수 기준일 ${esc(w.withholdingDate)} · 실제 입금일과 다를 수 있습니다.</p>`:''}<p>최종 종합소득세·법인세는 별도입니다.</p>${w.steps?.length?'<div class="scroll"><table class="calc-t"><thead><tr><th>항목</th><th>금액(원)</th><th>계산식</th></tr></thead><tbody>'+w.steps.map(s=>`<tr><td>${esc(s.label)}</td><td>${esc(val(s.amount))}</td><td>${esc(s.formula)}</td></tr>`).join('')+'</tbody></table></div>':''}<ul>${(w.notes||[]).map(n=>'<li>'+esc(n)+'</li>').join('')}</ul><details><summary>원천징수 적용 근거</summary><ul>${(w.cites||[]).map(c=>'<li>'+esc(c.cite)+' — '+esc(c.used)+'</li>').join('')}${(w.sources||[]).map(s=>'<li>'+sourceLink(s.title,s.url)+' — '+esc(s.used)+'</li>').join('')}</ul></details></section>`;
}

const date=s=>s?new Date(s).toLocaleString('ko-KR',{timeZone:'Asia/Seoul',dateStyle:'short',timeStyle:'short'}):'—';
function batchView(r){
 const s=r.summary,p=r.partial,m=v=>v==null?'미확정':Number(v).toLocaleString('ko-KR')+'원';
 const rows=r.rows.map(row=>{const d=row.result,w=d.status==='found'?d.withholding:undefined,ok=w?.status==='found'||w?.status==='not_subject';let state=d.status!=='found'?d.message:w?.status==='not_available'?w.message:w?.status==='not_subject'?'원천징수 비대상':w?.status==='not_requested'?'원천징수 미계산':w?.smallAmountExempt?'소액부징수':'계산 완료';return `<tr><th>${esc(row.code)}</th><td>${esc(val(row.input.shareholder))}</td><td>${d.status==='found'?m(d.summary.deemedDividend):'보류'}</td><td>${ok?m(w.incomeTax):'보류'}</td><td>${ok?m(w.localTax):'보류'}</td><td>${ok?m(w.total):'보류'}</td><td>${esc(state)}</td></tr>`;}).join('');
 const downloads=r.resultId&&r.historySaved!==false?`<p><a href="/api/calc/dividend/batch/export?id=${encodeURIComponent(r.resultId)}&format=csv" download>계산명세서 CSV 내려받기</a> · <a href="/api/calc/dividend/batch/export?id=${encodeURIComponent(r.resultId)}&format=html" target="_blank" rel="noopener">인쇄용 명세서</a></p>`:'<p class="note">기록이 저장되지 않아 명세서를 내려받을 수 없습니다. 아래 결과를 확인하고 관리자에게 저장 상태를 문의해 주세요.</p>';
 return `<section class="card"><h3>주주별 의제배당 계산명세서</h3><p>귀속일 ${esc(r.asOf)} · 입력 ${s.participantCount}명 · 배당 계산 ${s.calculatedCount}명 · 세액 확인 ${s.withholdingCount}명</p>${s.heldCount?`<p class="note">${s.heldCount}명의 세액이 미확정입니다. 보류 행은 0원으로 계산하지 않았습니다.</p>`:''}<div style="overflow-x:auto"><table class="calc-t"><thead><tr><th>주주코드</th><th>주주 구분</th><th>의제배당</th><th>소득세</th><th>지방소득세</th><th>세액 합계</th><th>상태·확인할 사항</th></tr></thead><tbody>${rows}</tbody></table></div><p><b>입력 주주 합계</b> 의제배당 ${m(s.deemedDividend)} / 소득세 ${m(s.incomeTax)} / 지방소득세 ${m(s.localTax)} / 세액 ${m(s.total)}</p>${s.heldCount?`<p>계산 가능한 금액 소계: 의제배당 ${s.calculatedCount}명 ${m(p.deemedDividend)} / 세액 ${s.withholdingCount}명 ${m(p.total)}</p>`:''}${downloads}<details><summary>명세서 적용 범위</summary><ul>${r.notes.map(n=>'<li>'+esc(n)+'</li>').join('')}</ul></details>${r.rows.map(row=>`<details><summary>${esc(row.code)} 입력·산식·근거 확인</summary>${fields(row.input)}${resultView(row.result)}</details>`).join('')}</section>`;
}
function val(x){if(x==null)return '—';if(typeof x==='number')return x.toLocaleString('ko-KR');if(typeof x==='object')return JSON.stringify(x,null,2);return values[String(x)]||String(x)}
function fields(obj){return '<dl class="detailsGrid">'+Object.entries(obj||{}).filter(([,v])=>v!==undefined).map(([k,v])=>`<dt>${esc(fieldNames[k]||k)}</dt><dd class="text">${fieldValue(k,v)}</dd>`).join('')+'</dl>'}
function resultView(r){if(!r)return '';if(r.batch&&r.status==='found')return batchView(r);let h='';if(r.status!=='found')h+=`<p class="note">${esc(r.message||'이 계산은 완료되지 않았습니다.')}</p>`;if(r.summary){const total=r.summary.total??r.summary.payable??r.summary.deemedDividend;if(total!==undefined)h+=`<div class="total">${r.summary.deemedDividend!==undefined?"의제배당 금액 ":""}${esc(Number(total).toLocaleString())}원</div>`;h+=fields(Object.fromEntries(Object.entries(r.summary).filter(([,v])=>typeof v!=='object')))}h+=historyView(r.history);h+=withholdingView(r.withholding);if(r.steps?.length)h+='<h3>계산 과정</h3><div class="scroll"><table><thead><tr><th>항목</th><th>금액(원)</th><th>계산식</th></tr></thead><tbody>'+r.steps.map(s=>`<tr><td>${esc(s.label)}</td><td>${esc(val(s.amount))}</td><td>${esc(s.formula)}</td></tr>`).join('')+'</tbody></table></div>';if(r.markdown)h+=`<h3>비교 결과</h3><div class="text">${esc(r.markdown)}</div>`;if(r.notes?.length)h+='<h3>유의사항</h3><ul>'+r.notes.map(n=>`<li>${esc(typeof n==='string'?n:val(n))}</li>`).join('')+'</ul>';if(r.cites?.length)h+='<h3>계산에 사용한 근거</h3><ul>'+r.cites.map(c=>`<li>${esc(c.cite||[c.law,c.article,c.effectiveDate].filter(Boolean).join(' · '))}</li>`).join('')+'</ul>';if(r.sources?.length)h+='<h3>참고한 질의회신</h3><ul>'+r.sources.map(s=>`<li>${esc(s.title)} — ${esc(s.used)}</li>`).join('')+'</ul>';if(r.checklist?.length)h+=r.checklist.map(c=>`<h3>${esc(c.title)}</h3><ul>${c.items.map(i=>`<li>${esc(i)}</li>`).join('')}</ul>`).join('');return h}

function title(ev){if(ev.kind==='calc'&&ev.payload.summary?.participantCount)return '의제배당 · 주주별 '+ev.payload.summary.participantCount+'명';if(ev.kind==='ask')return ev.preview||'저장된 질문';if(ev.kind==='calc')return calcNames[ev.payload.calc]||'계산기';if(ev.kind==='compare')return ev.payload.input?.title||'경우 비교';if(ev.kind==='feedback')return {useful:'도움 됨',wrong:'틀린 것 같음',unsure:'모르겠음'}[ev.payload.verdict]||'이용 의견';return ev.preview||ev.ref?.label||[ev.ref?.law,ev.ref?.article].filter(Boolean).join(' ')||'열람 기록'}
function row(ev,admin=false){
 const s=ev.payload.summary||{},input=ev.payload.input||{},amount=s.deemedDividend??s.payable??s.total;
 const moneyContext=['transferPrice','value','cash','taxBasis','acquisitionPrice'].filter(k=>input[k]!==undefined).slice(0,2).map(k=>(fieldNames[k]||k)+' '+val(input[k])+'원').join(' · ');
 const context=[ev.payload.calc==='dividend'&&input.event?val(input.event):'',moneyContext].filter(Boolean).join(' · ');
 const review=admin&&ev.review&&ev.review!=='pending'?`<span class="tag ${esc(ev.review)}">관리자: ${esc(reviewNames[ev.review]||ev.review)}</span>`:'';
 const f=ev.feedback||{}, votes=[['useful','도움 됨'],['wrong','틀린 것 같음'],['unsure','모르겠음']].filter(([k])=>f[k]).map(([k,v])=>`<span class="tag ${k==='wrong'?'warning':''}">이용자: ${v} ${esc(f[k])}</span>`).join('');
 const status=ev.outcome.reason==='partial'?'일부 세액 미확정':ev.questionStatus?({running:'답변 작성 중',done:'답변 저장됨',failed:'답변 생성 실패'}[ev.questionStatus]||''):ev.outcome.status==='found'?({ask:'답변 저장됨',calc:'계산 완료',compare:'비교 완료',feedback:'의견 저장됨'}[ev.kind]||'조회 완료'):ev.outcome.reason==='invalid_input'?'입력 확인 필요':ev.outcome.status==='error'?'처리 실패':'지원 범위·근거 확인 필요';
 const questionId=ev.questionId||(!admin&&ev.source==='saved_question'?ev.link?.askId:'');
 const href=questionId&&/^[0-9]{8}-[0-9]{6}-[a-z0-9]+$/.test(questionId)?'/?view=ask&id='+encodeURIComponent(questionId):'';
 const saved=admin&&ev.source==='saved_question'?` data-user="${esc(ev.user?.name)}"`:'';
 return `<article class="record"><div><div class="type">${esc(kindNames[ev.kind]||ev.kind)}${admin?' · '+esc(ev.user?.displayName||'계정 미연결')+' <span class="muted">'+esc(ev.user?.name||'')+'</span>':''}</div><h3>${esc(title(ev))}</h3><div class="context">${esc(context)}${ev.asOf?' · 기준일 '+esc(ev.asOf):''}</div>${amount!==undefined?`<p class="amount">${s.deemedDividend!==undefined?'의제배당 금액':'계산 결과'} ${esc(val(amount))}원</p>`:''}<div class="badges"><span class="tag">${esc(status)}</span>${votes}${review}</div></div><div class="end"><time>${esc(date(ev.at))}</time>${href?`<a class="open" href="${href}">질문·답변 보기</a>`:`<button data-id="${esc(ev.id)}"${saved}>${ev.kind==='calc'||ev.kind==='compare'?'입력·결과 보기':ev.kind==='ask'?'질문·답변 보기':'내용 보기'}</button>`}</div></article>`;
}
function detailView(d,admin=false){
 const ev=d.event;let h=`<p class="small-note">${admin?esc(d.user?.displayName||'계정 미연결')+' · ':''}${esc(kindNames[ev.kind])} · ${esc(date(ev.at))}${ev.asOf?' · 기준일 '+esc(ev.asOf):''}</p>`;
 if(d.original){h+='<p class="note">이용 당시 저장한 입력과 결과입니다. 현재 기준으로 다시 계산한 금액이 아닙니다.</p><h3>당시 결과</h3>'+resultView(d.original.result)+(d.original.result?.batch?'':'<details><summary>입력한 조건 모두 보기</summary>'+fields(d.original.input)+'</details>');}
 else if(ev.kind==='calc'||ev.kind==='compare')h+='<p class="note">당시 결과 전문은 남아 있지 않아 저장된 요약과 입력만 표시합니다.</p><h3>결과 요약</h3>'+fields(ev.payload.summary)+'<h3>입력한 조건</h3>'+fields(ev.payload.input);
 if(d.answer?.question)h+=`<h3>질문</h3><div class="text">${esc(d.answer.question)}</div><h3>저장된 답변</h3><div class="text">${esc(d.answer.text||d.answer.error||'저장된 답변이 없습니다.')}</div>${!admin?`<p><a href="/?view=ask&id=${encodeURIComponent(ev.link.askId)}">질문 화면에서 답변과 인용 근거 보기 →</a></p>`:''}`;
 else if(ev.kind==='ask')h+='<p class="note">이 질문의 답변을 읽을 수 없습니다.</p>';
 if(d.text)h+=`<h3>${ev.kind==='search'?'검색어':'이용 의견'}</h3><div class="text">${esc(d.text)}</div>`;
 if(['article_view','doc_view'].includes(ev.kind))h+='<h3>열람한 자료</h3>'+fields(ev.ref);
 if(d.target)h+=`<button id="linkedRecord" data-id="${esc(d.target.id)}">이 의견이 달린 원래 결과 보기</button>`;
 if(d.opinions?.length)h+='<h3>이 결과에 남긴 이용자 평가</h3>'+d.opinions.map(o=>`<div class="note"><b>${esc({useful:'도움 됨',wrong:'틀린 것 같음',unsure:'모르겠음'}[o.verdict]||'이용 의견')}</b> · ${esc(date(o.at))}${o.text?`<div class="text">${esc(o.text)}</div>`:''}</div>`).join('');
 if(admin)h+=`<details><summary>기록 번호와 버전 정보</summary><p>${esc(ev.id)}</p>${fields(ev.meta)}</details>`;
 return h;
}
function reviewHelp(){return '<div class="review-help"><b>관리자는 무엇을 확인하나요?</b><ol><li>계산에 입력한 금액·날짜·조건 또는 질문의 사실관계가 맞는지 봅니다.</li><li>적용한 조문·시행일과 답변의 판단 근거를 대조합니다.</li><li>문제가 있으면 어떤 부분을 고쳐야 하는지 기록합니다.</li></ol><p>모든 이용 내역을 검토할 필요는 없습니다. ‘틀린 것 같음’·‘모르겠음’ 의견이 달린 결과부터 확인하세요. ‘내용 확인 완료’는 관리자의 확인 표시이며 자동으로 정답 자료에 편입되지는 않습니다.</p></div>';}

return {esc,safeHref,sourceLink,date,kindNames,reviewNames,calcNames,fields,resultView,title,row,detailView,reviewHelp,historyText,historyView,withholdingText,withholdingView,batchView};
})();
