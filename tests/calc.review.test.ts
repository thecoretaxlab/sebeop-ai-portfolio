// 2026-10-12 실무 검토에서 발견한 오류의 회귀 검사.
// 근거와 지원 범위: docs/calculator-corrections-2026-10-12.md
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calcCapitalGains, cgtInputFromTool } from '../src/calc/capitalGains.ts';
import { calcGiftTax, giftInputFromTool } from '../src/calc/giftTax.ts';
import { calcAcquisitionTax, acqInputFromTool } from '../src/calc/acquisitionTax.ts';
import { buildPreset } from '../src/calc/presets.ts';
import { holidays, nextBusinessDay } from '../src/search/holidays.ts';

const gift = {giftDate:'2024-07-01', value:200_000_000, relation:'ascendant' as const};
const cgt = {asset:'land' as const, transferDate:'2024-07-01', acquisitionDate:'2014-07-01', transferPrice:1_000_000_000, acquisitionPrice:500_000_000};
const acq = {acquisitionDate:'2025-08-01', cause:'purchase' as const, property:'house' as const, value:500_000_000, exclusiveArea:84, houseCount:2, standardValue:300_000_000};
const blocked = (r: {status: string}) => assert.notEqual(r.status, 'found', '입력 충돌·미확인은 확정 계산으로 반환하지 않습니다');

test('R01 같은 부모 재차증여: 합산 과세가액에도 종전 공제를 보존', async () => {
  // 성년 거주자, 7년 전 동일 부모 1억원, 종전 산출세액 500만원·공제 5천만원.
  // 이번 2억원. 타 증여·채무·할증·감면 없음, 기한 내 신고(3%).
  // (3억원 - 5천만원) × 20% - 1천만원 = 4천만원;
  // (4천만원 - 5백만원) × 97% = 33,950,000원.
  const r = await calcGiftTax({...gift,priorGiftsValue:100_000_000,priorGiftsTax:5_000_000,deductionUsed:50_000_000,priorGiftsDeduction:50_000_000,priorGiftsTaxBase:50_000_000});
  assert.equal(r.status, 'found');
  if(r.status === 'found') assert.equal(r.summary.payable, 33_950_000);
});
test('R02 토지에 주택 비과세 선택을 허용하지 않음', async () => blocked(await calcCapitalGains({...cgt,oneHouse:true})));
test('R03 미등기자산과 주택 비과세의 충돌을 알림', async () => blocked(await calcCapitalGains({...cgt,asset:'house',unregistered:true,oneHouse:true})));
test('R04 알 수 없는 중과 구분을 거부함', async () => blocked(await calcCapitalGains({...cgt,asset:'house',heavy:'invalid'} as any)));
for (const [label, adapt, field] of [
  ['양도세',cgtInputFromTool,'one_house'],
  ['증여세',giftInputFromTool,'recipient_minor'],
  ['취득세',acqInputFromTool,'adjusted_area'],
] as const) {
  test(`R05 ${label}: 문자열 false를 참으로 변환하지 않음`, () => {
    // 엄격한 거부 또는 명시적인 false 변환은 허용, true 변환은 금지.
    let result: any;
    try { result = adapt({[field]:'false'}); } catch { return; }
    const key = field === 'one_house' ? 'oneHouse' : field === 'recipient_minor' ? 'recipientMinor' : 'adjustedArea';
    assert.notEqual(result[key], true);
  });
}
test('R06 중과 판단에 필요한 조정대상지역 미입력을 보류함', async () => blocked(await calcAcquisitionTax(acq)));
test('R07 생애최초 선택과 2주택·가액요건 충돌을 알림', async () => blocked(await calcAcquisitionTax({...acq,value:1_300_000_000,adjustedArea:true,firstHome:true})));
test('R08 타인 증여에 혼인·출산 공제를 적용하지 않음', async () => blocked(await calcGiftTax({...gift,relation:'none',marriageBirthDeduction:100_000_000})));
test('R09 비거주자에게 혼인·출산 공제를 적용하지 않음', async () => blocked(await calcGiftTax({...gift,recipientResident:false,marriageBirthDeduction:100_000_000})));
test('R10 2025년 제헌절은 공휴일이 아님: 일반 매매취득 60일 기한', async () => {
  const r = await calcAcquisitionTax({...acq,acquisitionDate:'2025-05-18',houseCount:1,adjustedArea:false});
  assert.equal(r.status,'found');
  if(r.status === 'found') assert.equal(r.summary.deadline,'2025-07-17');
});
test('R11 2023-10-02 임시공휴일을 증여세 신고기한에 반영', async () => {
  const r = await calcGiftTax({...gift,giftDate:'2023-06-01'});
  assert.equal(r.status,'found');
  if(r.status === 'found') assert.equal(r.summary.deadline,'2023-10-04');
});

test('R12 합산하지 않는 다른 증여자의 기사용 공제를 되살리지 않음', async () => {
  // 조부에게 받은 5천만원으로 공제를 소진. 부친의 과거 1억원은 공제 없이 과세.
  const r = await calcGiftTax({...gift, priorGiftsValue:100_000_000, priorGiftsTax:10_000_000, deductionUsed:50_000_000, priorGiftsDeduction:0, priorGiftsTaxBase:100_000_000});
  assert.equal(r.status,'found');
  if(r.status === 'found') {
    assert.equal(r.summary.deduction,0);
    assert.equal(r.summary.payable,38_800_000); // (5천만 - 1천만) × 97%
  }
});
test('R13 종전 공제 누락·모순·지원하지 않는 특별공제를 확정 계산하지 않음', async () => {
  await blocked(await calcGiftTax({...gift,priorGiftsValue:100_000_000,priorGiftsTax:5_000_000,deductionUsed:50_000_000}));
  await blocked(await calcGiftTax({...gift,priorGiftsValue:100_000_000,priorGiftsTax:5_000_000,deductionUsed:50_000_000,priorGiftsDeduction:50_000_000,priorGiftsTaxBase:60_000_000}));
  await blocked(await calcGiftTax({...gift,priorGiftsValue:200_000_000,priorGiftsTax:5_000_000,deductionUsed:50_000_000,priorGiftsDeduction:50_000_000,priorGiftsTaxBase:50_000_000}));
});
test('R14 저가주택 중과 제외: 정비구역이면 개인 8%, 법인 12%, 구역 밖이면 1%', async () => {
  const base = {...acq,value:150_000_000,standardValue:90_000_000,adjustedArea:true,metropolitan:true};
  blocked(await calcAcquisitionTax(base));
  for(const [corporate, redevelopmentArea, rate] of [[false,true,8],[true,true,12],[false,false,1],[true,false,1]] as const) {
    const r = await calcAcquisitionTax({...base,corporate,redevelopmentArea});
    assert.equal(r.status,'found');
    if(r.status === 'found') assert.equal(r.summary.rate,rate);
  }
});
test('R15 조정대상지역 선택의 true·false에 따라 중과를 정확히 구분', async () => {
  for(const [adjustedArea,total] of [[true,42_000_000],[false,5_500_000]] as const) {
    const r=await calcAcquisitionTax({...acq,adjustedArea});
    assert.equal(r.status,'found');
    if(r.status === 'found') assert.equal(r.summary.total,total);
  }
});
test('R16 농특세 100㎡ 특례: 소재지 미확인은 보류, 읍·면 요건 충족 시 비과세', async () => {
  const base={...acq,houseCount:1,exclusiveArea:95};
  blocked(await calcAcquisitionTax(base));
  for(const [ruralSmallHouseArea,ruralTax] of [[true,0],[false,1_000_000]] as const) {
    const r=await calcAcquisitionTax({...base,ruralSmallHouseArea});
    assert.equal(r.status,'found');
    if(r.status === 'found') assert.equal(r.summary.ruralTax,ruralTax);
  }
  blocked(await calcAcquisitionTax({...base,metropolitan:true,ruralSmallHouseArea:true}));
});
test('R17 비교표에서 증여 취득세 예외와 양도세 비과세를 독립적으로 전달', () => {
  const shared={asOf:'2025-08-01',asset:'house',value:500_000_000,acquisitionDate:'2020-01-01',acquisitionPrice:300_000_000,exclusiveArea:84,adjustedArea:false,doneeHouseCount:1,transferorOneHouse:true};
  const r=buildPreset('gift-vs-sale',shared);
  assert.ok(!('status' in r));
  if(!('status' in r)) {
    const donor=r.scenarios[0].parts[1];
    const seller=r.scenarios[1].parts[0];
    assert.ok(donor.calc === 'acq' && donor.input.donorOneHouse);
    assert.ok(seller.calc === 'cgt' && !seller.input.oneHouse);
    assert.ok(donor.calc === 'acq' && donor.input.adjustedArea === false);
  }
  assert.ok('status' in buildPreset('gift-vs-sale',{...shared,adjustedArea:undefined}));
  assert.ok('status' in buildPreset('gift-vs-sale',{...shared,transferorOneHouse:'unknown'}));
});
test('R18 도구의 알 수 없는 참거짓·비수치 입력은 거부', async () => {
  blocked(await calcCapitalGains({...cgt,oneHouse:'maybe'} as any));
  blocked(await calcGiftTax({...gift,recipientResident:'maybe'} as any));
  blocked(await calcAcquisitionTax({...acq,adjustedArea:'maybe'} as any));
  blocked(await calcGiftTax(giftInputFromTool({gift_date:'2024-07-01',value:true,relation:'ascendant'})));
});
test('R19 공휴일과 대체휴일의 연혁 및 임시공휴일·선거일', () => {
  for(const d of ['2013-05-06','2020-10-12','2021-03-02','2022-12-26','2025-07-17']) assert.equal(holidays(Number(d.slice(0,4))).has(d),false,d);
  for(const d of ['2014-09-10','2021-08-16','2023-05-29','2026-07-17','2015-08-14','2016-05-06','2024-04-10','2025-06-03']) assert.equal(holidays(Number(d.slice(0,4))).has(d),true,d);
  assert.equal(nextBusinessDay('2023-09-30').date,'2023-10-04');
  assert.equal(nextBusinessDay('2017-09-30').date,'2017-10-10');
  assert.match(holidays(2027).get('2027-02-07') ?? '', /^설날$/);
  assert.equal(holidays(2023).has('2023-05-26'),false);
});
test('R20 세대생략 재차증여의 종전 할증을 다시 부과하지 않도록 계산 보류', async () => {
  blocked(await calcGiftTax({...gift,generationSkip:true,priorGiftsValue:100_000_000,priorGiftsTax:5_000_000,deductionUsed:50_000_000,priorGiftsDeduction:50_000_000,priorGiftsTaxBase:50_000_000}));
});
