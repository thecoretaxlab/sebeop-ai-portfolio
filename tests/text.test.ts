// 조문 속 표 풀기 테스트. 원문 예: 부가가치세법 제48조제1항 예정신고기간 표.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getArticle, type Found } from "../src/corpus/lookup.ts";
import { FORMULA_ROW, parseBoxTable, readable, TABLE_ROW } from "../src/search/text.ts";

describe("표", () => {
  test("선으로 그린 표 → 행 · 칸", () => {
    const box = "┌───┬────────────┐│구분  │예정신고기간            │├───┼────────────┤│제1기 │1월 1일부터 3월 31일까지│├───┼────────────┤│제2기 │7월 1일부터 9월 30일까지│└───┴────────────┘";
    assert.deepEqual(parseBoxTable(box), [
      ["구분", "예정신고기간"],
      ["제1기", "1월 1일부터 3월 31일까지"],
      ["제2기", "7월 1일부터 9월 30일까지"],
    ]);
  });

  test("한 행이 여러 줄로 그려졌으면 칸끼리 잇고, 빈 칸은 빈 칸으로 둔다", () => {
    const box = "┌──┬──┐│가 │긴 설││  │명 │├──┼──┤│나 │  │└──┴──┘";
    assert.deepEqual(parseBoxTable(box), [["가", "긴 설 명"], ["나", ""]]);
  });

  test("부가가치세법 제48조: 이미지 태그와 번호가 사라지고 표 행만 남는다", async () => {
    const a = (await getArticle("부가가치세법", "48", "2026-09-29")) as Found;
    const t = readable(a.text);
    assert.ok(!/<img|flSeq|alt=/.test(t));
    assert.ok(t.includes(`${TABLE_ROW}제1기 │ 1월 1일부터 3월 31일까지`));
  });

  test("표가 같으면 시행본이 달라도(이미지 번호가 달라도) 같은 글자", async () => {
    const x = (await getArticle("부가가치세법", "48", "2013-07-01")) as Found;
    const y = (await getArticle("부가가치세법", "48", "2026-09-29")) as Found;
    const row = (t: string) => readable(t).split("\n").filter((l) => l.startsWith(TABLE_ROW)).join("\n");
    assert.equal(row(x.text), row(y.text));
  });
});

// 산식(분수)은 원문에 글자 그림으로 들어 있다: 분자 줄 · 가로줄 · 분모 줄. 한 줄로 이으면 "임대면적 ──── 임대가능면적"이 되어
// 읽을 수 없으므로 "〔분자 ÷ 분모〕"로 바꾼다(화면은 이것을 위아래 분수로 그린다). 글자 그림은 소득세법 시행규칙 제23조 원문 그대로.
describe("산식 그림 → 〔분자 ÷ 분모〕", () => {
  test("앞에 곱하는 말이 있는 분수", () => {
    const t = `1. 영 제53조제5항제1호의 경우<img src="x" alt="img1" >┌──────────────────┐│  지하도의 건설비×   임대면적      ││                    ────────││                      임대가능면적  │└──────────────────┘</img>`;
    assert.equal(readable(t), `1. 영 제53조제5항제1호의 경우\n${TABLE_ROW}지하도의 건설비× 〔임대면적 ÷ 임대가능면적〕`);
  });

  test("분수 뒤에 곱하는 말이 있는 경우", () => {
    const t = `<img src="x" alt="img2" >┌─────────────────────────────────────────────┐│    1990년 12월 31일 현재의 임대보증금                ×  임대보증금을 받고 임대한 면적   ││  ──────────────────────────                                    ││    1990년 12월 31일 현재 보증금을 받고 임대한 면적                                       │└─────────────────────────────────────────────┘</img>`;
    assert.equal(readable(t), `${TABLE_ROW}〔1990년 12월 31일 현재의 임대보증금 ÷ 1990년 12월 31일 현재 보증금을 받고 임대한 면적〕 × 임대보증금을 받고 임대한 면적`);
  });

  test("분자가 두 줄인 경우", () => {
    const t = `<img src="x" alt="img3" >┌──────────────────────────────────────┐│  1990년 12월 31일 현재 임대용부동산의  ×  임대보증금을 받고 임대한 면적   ││  법 제99조의 규정에 의한 기준시가                                          ││────────────────────                                    ││  임대용 건축물의 연면적                                                    │└──────────────────────────────────────┘</img>`;
    assert.equal(readable(t), `${TABLE_ROW}〔1990년 12월 31일 현재 임대용부동산의 법 제99조의 규정에 의한 기준시가 ÷ 임대용 건축물의 연면적〕 × 임대보증금을 받고 임대한 면적`);
  });

  test("가로줄이 없는 한 칸 상자 · 칸이 나뉜 표는 그대로", () => {
    assert.equal(readable(`<img src="x" alt="i">┌───┐│ 가 × 나 │└───┘</img>`), `${TABLE_ROW}가 × 나`);
    const table = `<img src="x" alt="i">┌──┬──┐│가│나│├──┼──┤│다│라│└──┴──┘</img>`;
    assert.equal(readable(table), `${TABLE_ROW}가 │ 나\n${TABLE_ROW}다 │ 라`);
  });
});

// 분수로 확실히 읽을 수 없는 산식(범례가 붙었거나, 앞말이 두 줄에 걸친 것)은 추정해서 한 줄로 만들지 않고
// 원문 글자 그림의 줄 모양을 그대로 둔다(FORMULA_ROW 줄 — 화면이 고정폭으로 그린다).
describe("산식 그림 — 확실하지 않으면 줄 모양 그대로", () => {
  test("범례(A: …)가 붙은 산식", () => {
    const t = `<img src="x" alt="i">┌────────────────┐│  가산세 = A ×   B          ││              ────        ││                C           ││  A: 종합소득산출세액       ││  B: 사업소득금액           │└────────────────┘</img>`;
    const lines = readable(t).split("\n");
    assert.ok(lines.every((l) => l.startsWith(FORMULA_ROW)), readable(t));
    assert.equal(lines.length, 5);
    assert.equal(lines[1].slice(FORMULA_ROW.length).trim(), "────");
    assert.ok(!readable(t).includes("÷"));
  });

  test("앞말이 두 줄에 걸친 산식", () => {
    const t = `<img src="x" alt="i">┌────────────────────┐│  감면   양도소득세      축사용지 면적  ││       =            × ───────  ││  세액   산출세액        총 양도면적    │└────────────────────┘</img>`;
    const out = readable(t);
    assert.ok(out.split("\n").every((l) => l.startsWith(FORMULA_ROW)), out);
    assert.ok(!out.includes("÷"));
  });
});
