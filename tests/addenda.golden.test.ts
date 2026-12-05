// 부칙 조회 골든 테스트.
// 조문 본문만으로 답이 틀리는 경우(평가 6 · 9 · 10번)를 잡기 위해, 그 조문을 가리키는 부칙(시행일 · 적용례 · 경과조치)을 찾는다.
// 기대값은 수집한 원문의 부칙에서 확인했다. 해석(어느 규정이 적용되는지)은 코드가 아니라 답변 단계가 한다.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getAddenda, type Addendum, type AddendaFound, type AddendaResult } from "../src/corpus/addenda.ts";

const LAW = "소득세법";

function found(r: AddendaResult): AddendaFound {
  assert.equal(r.status, "found", r.status === "not_available" ? r.message : "");
  return r as AddendaFound;
}

const pick = (r: AddendaFound, date: string, provision: string): Addendum | undefined =>
  r.addenda.find((a) => a.promulgationDate === date && a.provision === provision);

// 평가 6번 — 이월과세
describe("제97조의2 이월과세", () => {
  test("2022.12.31 부칙 제18조 경과조치: 시행 전 증여분은 종전 규정(5년)", async () => {
    const r = found(await getAddenda(LAW, "97의2"));
    const a = pick(r, "20221231", "제18조");
    assert.ok(a, "부칙 <법률 제19196호> 제18조가 있어야 한다");
    assert.equal(a.kind, "경과조치");
    assert.equal(a.lawNumber, "19196");
    assert.ok(a.text.includes("이 법 시행 전에 증여받은 자산"));
    assert.ok(a.refs.includes("제97조의2제1항"));
  });

  test("2024.12.31 부칙 제8조 적용례: 주식 1년은 시행 이후 증여분부터", async () => {
    const a = pick(found(await getAddenda(LAW, "97의2")), "20241231", "제8조");
    assert.equal(a?.kind, "적용례");
    assert.ok(a?.text.includes("이 법 시행 이후 증여받는 자산부터"));
  });

  test("시행일 조항도 잡는다 (2016.12.20 부칙 제1조)", async () => {
    const a = pick(found(await getAddenda(LAW, "97의2")), "20161220", "제1조");
    assert.equal(a?.kind, "시행일");
  });

  test("본조 신설(2014.1.1) 전의 부칙은 같은 번호라도 다른 조문이므로 보지 않는다", async () => {
    const r = found(await getAddenda(LAW, "97의2"));
    assert.equal(r.searchedFrom, "20140101");
    assert.ok(r.addenda.every((a) => a.promulgationDate >= "20140101"));
  });

  test("같은 경과조치가 제101조(부당행위계산)에도 걸린다", async () => {
    const r = found(await getAddenda(LAW, "101"));
    assert.ok(pick(r, "20221231", "제18조"));
  });

  test("제97조(본조) 조회에는 제97조의2만 가리키는 부칙이 섞이지 않는다", async () => {
    const r = found(await getAddenda(LAW, "97"));
    assert.equal(pick(r, "20221231", "제18조"), undefined);
  });
});

// 평가 9번 — 이월결손금
describe("제45조 이월결손금", () => {
  test("2020.12.29 부칙 제7조 적용례 · 제30조 경과조치", async () => {
    const r = found(await getAddenda(LAW, "45"));
    const a7 = pick(r, "20201229", "제7조");
    assert.equal(a7?.kind, "적용례");
    assert.ok(a7?.text.includes("2020년 1월 1일 이후 개시한 과세기간에 발생한 결손금부터"));
    assert.equal(pick(r, "20201229", "제30조")?.kind, "경과조치");
  });

  test('"제45조제2항ㆍ제3항"처럼 나열된 항도 잡는다 (2014.12.23 부칙 제3조)', async () => {
    const r = found(await getAddenda(LAW, "제45조제3항"));
    assert.ok(pick(r, "20141223", "제3조"));
  });

  test("법 전부개정(2009.12.31) 전 부칙은 조문 번호 체계가 달라 보지 않는다", async () => {
    const r = found(await getAddenda(LAW, "45"));
    assert.equal(r.searchedFrom, "20091231");
    assert.ok(r.addenda.every((a) => a.promulgationDate >= "20091231"));
  });
});

// 평가 10번 — 사적연금 분리과세 기준
describe("제14조제3항제9호 사적연금 분리과세", () => {
  test("2023.12.31 부칙 제13조 경과조치: 시행 전 지급분은 종전 기준금액", async () => {
    const r = found(await getAddenda(LAW, "제14조제3항제9호"));
    const a = pick(r, "20231231", "제13조");
    assert.equal(a?.kind, "경과조치");
    assert.ok(a?.text.includes("분리과세 기준금액"));
  });

  test("항 · 호를 지정하면 다른 호만 가리키는 부칙은 뺀다 (제7호 주택임대 적용례)", async () => {
    const r = found(await getAddenda(LAW, "제14조제3항제9호"));
    assert.equal(pick(r, "20141223", "제4조"), undefined);
  });
});

describe("거짓 일치를 걸러낸다", () => {
  test("부칙 자기 조항 번호(부칙 제14조)는 본법 제14조가 아니다", async () => {
    const r = found(await getAddenda(LAW, "14"));
    assert.equal(pick(r, "20241231", "제14조"), undefined);
  });

  test('"제2조부터 제14조까지 생략" 같은 생략 표기는 언급이 아니다', async () => {
    const r = found(await getAddenda(LAW, "14"));
    assert.equal(pick(r, "20190827", "제1조"), undefined);
  });
});

describe("확인할 수 없는 경우", () => {
  test("수집 대상이 아닌 법령", async () => {
    const r = await getAddenda("도로교통법", "1");
    assert.equal(r.status, "not_available");
  });

  test("해석할 수 없는 조문 표기", async () => {
    const r = await getAddenda(LAW, "제조의");
    assert.equal(r.status, "not_available");
  });

  test("수집된 어느 시행본에도 없는 조문", async () => {
    const r = await getAddenda(LAW, "999");
    assert.equal(r.status, "not_available");
  });

  test("어떤 입력에도 예외를 던지지 않는다", async () => {
    for (const [law, art] of [["", ""], [LAW, ""], ["", "45"]]) {
      const r = await getAddenda(law, art);
      assert.ok(r.status === "found" || r.status === "not_available");
    }
  });
});

// 2026-10-05: 경과조치 "이 영 시행 전에…"의 기준 날짜(그 부칙의 시행일)가 결과에 없어 모델이 공포일로 추정했다.
// 시행일은 두 곳에서 온다 — 같은 날 공포된 수집 시행본의 시행일(effectiveDates)과 그 부칙의 시행일 조항 원문(enforcementText).
// 기대값은 수집한 원문 부칙 제1조와 매니페스트에서 확인했다.
describe("부칙의 시행일", () => {
  const DECREE = "상속세 및 증여세법 시행령";

  test("공포일에 시행한 부칙: 2024.2.29 상증령 부칙 제4조(경과조치) → 2024-02-29, '공포한 날부터 시행한다'", async () => {
    const a = pick(found(await getAddenda(DECREE, "제15조")), "20240229", "제4조");
    assert.equal(a?.kind, "경과조치");
    assert.deepEqual(a?.effectiveDates, ["20240229"]);
    assert.ok(a?.enforcementText.startsWith("제1조(시행일) 이 영은 공포한 날부터 시행한다"), a?.enforcementText);
  });

  test("시행일이 둘인 공포: 2020.2.11 상증령 부칙 제17조 → 2020-02-11 · 2021-01-01, 어느 조문이 뒤 날짜인지는 원문으로", async () => {
    const a = pick(found(await getAddenda(DECREE, "제15조")), "20200211", "제17조");
    assert.deepEqual(a?.effectiveDates, ["20200211", "20210101"]);
    assert.ok(a?.enforcementText.includes("제38조제19항의 개정규정은 2021년 1월 1일부터 시행한다"), a?.enforcementText);
  });

  test("공포일과 시행일이 다른 부칙: 2022.12.31 소득세법 부칙 제18조 → 2023-01-01부터", async () => {
    const a = pick(found(await getAddenda(LAW, "97의2")), "20221231", "제18조");
    assert.ok(a?.effectiveDates.includes("20230101"), JSON.stringify(a?.effectiveDates));
    assert.ok(a?.enforcementText.startsWith("제1조(시행일) 이 법은 2023년 1월 1일부터 시행한다"), a?.enforcementText);
    const b = pick(found(await getAddenda(LAW, "제14조제3항제9호")), "20231231", "제13조");
    assert.ok(b?.effectiveDates.includes("20240101"), JSON.stringify(b?.effectiveDates));
  });

  test("시행일 조항 자신: 시행일 원문이 곧 그 조항", async () => {
    const a = pick(found(await getAddenda(LAW, "97의2")), "20161220", "제1조");
    assert.equal(a?.kind, "시행일");
    assert.equal(a?.enforcementText, a?.text);
  });

  test("그 공포일의 시행본을 받지 않았으면 effectiveDates는 비우고(추정 금지), 원문은 그대로 준다", async () => {
    // 2020.8.18 공포 소득세법(법률 제17477호)은 2021.1.1 시행인데, 그 시행본은 뒤 공포(2020.12.29)로 수집돼 있다
    const a = pick(found(await getAddenda(LAW, "제89조")), "20200818", "제4조");
    assert.ok(a, "부칙 <제17477호> 제4조가 있어야 한다");
    assert.deepEqual(a.effectiveDates, []);
    assert.ok(a.enforcementText.includes("이 법은 2021년 1월 1일부터 시행한다"), a.enforcementText);
  });
});

// 2026-10-05: 조문을 지칭하지 않는 일반 적용례("이 영 중 양도소득세에 관한 개정규정은 이 영 시행 이후 양도하는 경우부터")가 빠져,
// 시행령 개정 뒤 옛 시행령이 남는 근거(고유 경과조치가 없다는 사실)를 답이 적지 못했다(평가 15번 비교).
// 조문을 고친 공포(조문의 개정 표시 · 그 공포 시행본의 개정 표시 · 이 조문을 가리키는 조항)마다 그 부칙의 일반 적용례 · 일반 경과조치를 싣고,
// 이 조문 고유 경과조치가 없으면 notes에 밝힌다. 다른 법령이 고친 공포(타법개정 부칙)의 일반 조항은 그 법령 몫이라 싣지 않는다.
// 기대값은 수집한 조세특례제한법 시행령 · 소득세법 원문 부칙과 조문의 개정 표시(<개정 …>)에서 확인했다.
describe("조문을 지칭하지 않는 일반 적용례 · 고유 경과조치 없음", () => {
  const DECREE = "조세특례제한법 시행령";
  const noteFor = (r: AddendaFound, lawNumber: string) =>
    r.notes.find((n) => n.code === "no_specific_transition" && n.message.includes(`제${lawNumber}호`));

  test("2021.2.17 대통령령 제31444호 부칙 제2조(일반적 적용례) ② 양도소득세 — 이 조문을 지칭하지 않아도 싣는다", async () => {
    const r = found(await getAddenda(DECREE, "제97조의3"));
    const a = pick(r, "20210217", "제2조");
    assert.ok(a, "부칙 <제31444호> 제2조가 있어야 한다");
    assert.equal(a.kind, "일반적용례");
    assert.equal(a.lawNumber, "31444");
    assert.deepEqual(a.refs, []);
    assert.ok(a.text.includes("② 이 영 중 양도소득세 및 증권거래세에 관한 개정규정은 이 영 시행 이후 양도하는 분부터 적용한다."), a.text);
    assert.deepEqual(a.effectiveDates, ["20210217", "20210401", "20210623"]);
    assert.ok(a.enforcementText.startsWith("제1조(시행일) 이 영은 공포한 날부터 시행한다."), a.enforcementText);
  });

  test("2023.2.28 대통령령 제33264호: 일반 적용례 제2조③과 '고유 경과조치 없음' 노트", async () => {
    const r = found(await getAddenda(DECREE, "제97조의3"));
    const a = pick(r, "20230228", "제2조");
    assert.equal(a?.kind, "일반적용례");
    assert.ok(a?.text.includes("③ 이 영 중 양도소득세에 관한 개정규정은 이 영 시행 이후 양도하는 경우부터 적용한다."), a?.text);
    const n = noteFor(r, "33264");
    assert.ok(n, JSON.stringify(r.notes));
    assert.ok(n.message.includes("2023.2.28."), n.message);
    assert.ok(n.message.includes("고유 경과조치 없음"), n.message);
    assert.ok(n.message.includes("일반 적용례(제2조)"), n.message);
  });

  test("이 조문 적용례는 있고 경과조치가 없는 공포(2020.10.7 제31086호)도 노트에 그 적용례를 밝힌다", async () => {
    const r = found(await getAddenda(DECREE, "제97조의3"));
    assert.equal(pick(r, "20201007", "제2조")?.kind, "적용례");
    const n = noteFor(r, "31086");
    assert.ok(n, JSON.stringify(r.notes));
    assert.ok(n.message.includes("고유 경과조치 없음") && n.message.includes("적용례(제2조)"), n.message);
  });

  test("이 조문 고유 경과조치가 있는 공포(2019.2.12 제29527호 제29조)에는 노트를 달지 않는다", async () => {
    const r = found(await getAddenda(DECREE, "제97조의3"));
    assert.equal(pick(r, "20190212", "제29조")?.kind, "경과조치");
    assert.equal(noteFor(r, "29527"), undefined);
  });

  test("제목이 '적용례 등'이어도 '종전의 규정에 따른다'가 들었으면 경과조치가 있는 것이다 (2018.10.23 제29241호 제2조②)", async () => {
    const r = found(await getAddenda(DECREE, "제97조의3"));
    const a = pick(r, "20181023", "제2조");
    assert.ok(a?.text.includes("종전의 규정에 따른다"), a?.text);
    assert.equal(noteFor(r, "29241"), undefined);
  });

  test("이 조문을 고치지 않은 공포의 일반 적용례는 싣지 않는다 (2024.2.29 조세특례제한법 시행령 개정)", async () => {
    const r = found(await getAddenda(DECREE, "제97조의3"));
    assert.equal(r.addenda.some((a) => a.promulgationDate === "20240229"), false);
    assert.equal(r.notes.some((n) => n.message.includes("2024.2.29.")), false);
  });

  test("다른 법령이 고친 공포(타법개정 부칙)는 일반 조항 · 노트를 붙이지 않는다", async () => {
    const r = found(await getAddenda(DECREE, "제97조의3"));
    // 2025.12.30 제35947호: 다른 법령의 개정으로 제6항을 고쳤다 — 조문을 언급한 조항(기타)만 남는다
    assert.ok(r.addenda.some((a) => a.lawNumber === "35947"));
    assert.ok(r.addenda.filter((a) => a.lawNumber === "35947").every((a) => a.kind === "기타"));
    assert.equal(noteFor(r, "35947"), undefined);
    // 같은 날(2021.2.17) 공포된 지방세법 시행령 부칙(제31463호)의 조항은 이 조문과 무관하다
    assert.equal(r.addenda.some((a) => a.lawNumber === "31463"), false);
  });

  test("개정 표시가 뒤 개정으로 지워진 공포도 찾는다: 소득세법 제160조의2 ← 2017.12.19 법률 제15225호 부칙 제2조", async () => {
    // 2018.1.1 시행본의 제160조의2에는 <개정 … 2017.12.19>가 있지만, 최신 시행본에서는 그 부분이 다시 고쳐져 표시가 없다
    const r = found(await getAddenda(LAW, "제160조의2"));
    const a = pick(r, "20171219", "제2조");
    assert.equal(a?.kind, "일반적용례");
    assert.ok(a?.text.includes("이 법 중 양도소득에 관한 개정규정은"), a?.text);
    assert.ok(noteFor(r, "15225"), JSON.stringify(r.notes));
  });

  test("항을 지정한 조회: 개정 여부는 조문 단위라 노트에 '조문 개정 공포'임을 밝힌다", async () => {
    const r = found(await getAddenda(DECREE, "제97조의3제2항"));
    const n = noteFor(r, "33264");
    assert.ok(n?.message.includes("부칙(제97조의3 개정 공포)에 제97조의3제2항 고유 경과조치 없음"), n?.message);
  });

  test("일반 조항도 번호 체계 경계(searchedFrom) 이후 공포분만", async () => {
    const r = found(await getAddenda(DECREE, "제97조의3"));
    assert.ok(r.addenda.every((a) => a.promulgationDate >= r.searchedFrom));
    assert.ok(r.notes.some((n) => n.code === "no_specific_transition"));
  });
});
