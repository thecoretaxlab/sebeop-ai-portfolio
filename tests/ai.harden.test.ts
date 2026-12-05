// AI 코드 점검(2026-09-30 클라우드 점검)에서 찾은 결함의 재현 테스트. 자료 · API 없이 돈다(비용 0).
// 결함마다 고치기 전 코드에서 실패하는 것을 확인하고 넣었다.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { monthSpentUsd } from "../src/ai/budget.ts";
import { checkCase, caseBody } from "../src/ai/case.ts";
import { checkAnswer, type AiSource } from "../src/ai/check.ts";
import { maskPersonal } from "../src/ai/mask.ts";
import { aiSearch, lawArticleMentions, mergeDrafts, paidAsk, type Ask } from "../src/ai/search.ts";
import { searchMaterials } from "../src/answer/materials.ts";

const tmp = () => mkdtempSync(path.join(tmpdir(), "sebeop-ai-h-"));

describe("개인정보 가리기 — 놓치던 표기", () => {
  const cases: [string, string][] = [
    ["주민 900101 1234567 건", "주민 [가림] 건"],
    ["주민 900101.1234567 건", "주민 [가림] 건"],
    ["주민 ９００１０１－１２３４５６７ 건", "주민 [가림] 건"],
    ["외국인 900101-5234567", "외국인 [가림]"],
    ["외국인 9001018234567", "외국인 [가림]"],
    ["법인 110111-0234567", "법인 [가림]"],
    ["카드 4518-1234-5678-9012 결제", "카드 [가림] 결제"],
    ["카드 4518 1234 5678 9012 결제", "카드 [가림] 결제"],
    ["카드 4518123456789012 결제", "카드 [가림] 결제"],
    ["연락 +82-10-1234-5678", "연락 [가림]"],
    ["연락 010 1234 5678", "연락 [가림]"],
    ["연락 010.1234.5678", "연락 [가림]"],
    ["메일 hong.gildong@example.co.kr 로", "메일 [가림] 로"],
    ["사업자 123 45 67890", "사업자 [가림]"],
  ];
  for (const [input, want] of cases) test(input, () => assert.equal(maskPersonal(input), want));

  test("세법 표기는 가리지 않는다", () => {
    for (const q of [
      "조특법 제97조의3제1항",
      "조심 2024서5496",
      "서면-2024-부동산-1234",
      "재산세과-1234",
      "소득46011-485",
      "2024-12-31 양도",
      "2024.12.31. 공포",
      "법률 제19196호",
      "서울 123-45번지 토지",
      "양도가액 1,250,000,000원",
      "2019 2020 2021 2022년 귀속",
      "사전-2024-법규재산-0507[법규과-151]",
      "2024. 12. 31.",
    ]) {
      assert.equal(maskPersonal(q), q);
    }
  });
});

describe("요약 문장 속 번호 확인 — 놓치던 표기와 헛경고", () => {
  const sources: AiSource[] = [
    { n: 1, kind: "조문", label: "조세특례제한법 제97조의3", href: "?q=x", text: "제97조의3(장기일반민간임대주택등에 대한 양도소득세의 과세특례) ① …" },
    { n: 2, kind: "예규", label: "소득세과-3054", href: "?doc=x", text: "임대주택 추가 시 사업자등록 정정" },
  ];

  test("'97조의3' · '§97의3'처럼 제를 뺀 표기도 확인한다", () => {
    const r = checkAnswer({ points: [{ text: "조특법 98조의3과 §99의2를 봅니다.", sources: [1] }], caveat: "" }, sources);
    assert.deepEqual(r.points[0].unverified, ["제98조의3", "제99조의2"]);
  });

  test("'제97조'는 자료의 '제97조의3'으로 확인된 것이 아니다", () => {
    const r = checkAnswer({ points: [{ text: "같은 법 제97조에 따릅니다.", sources: [1] }], caveat: "" }, sources);
    assert.deepEqual(r.points[0].unverified, ["제97조"]);
  });

  test("'제97조의3제1항' · '97조의3' · '§97의3'은 자료의 제97조의3으로 확인된다", () => {
    const r = checkAnswer({ points: [{ text: "제97조의3제1항, 97조의3, §97의3 모두 같은 조문입니다.", sources: [1] }], caveat: "" }, sources);
    assert.equal(r.points[0].unverified, undefined);
  });

  test("옛 예규 번호(과 · 팀 · 숫자 부서)도 확인한다", () => {
    const ok = checkAnswer({ points: [{ text: "소득세과-3054는 정정 사유로 봅니다.", sources: [2] }], caveat: "" }, sources);
    assert.equal(ok.points[0].unverified, undefined);
    const bad = checkAnswer({ points: [{ text: "서면1팀-728과 소득46011-485도 같습니다.", sources: [2] }], caveat: "" }, sources);
    assert.deepEqual(bad.points[0].unverified, ["서면1팀-728", "소득46011-485"]);
  });

  test("사건번호 가운데 공백", () => {
    const r = checkAnswer({ points: [{ text: "조심 2021 서 7000 결정", sources: [2] }], caveat: "" }, sources);
    assert.deepEqual(r.points[0].unverified, ["2021서7000"]);
  });

  test("연도 + 낱말 + 숫자(2020 귀속 12월, 1조원)는 번호가 아니다", () => {
    const r = checkAnswer({ points: [{ text: "2020 귀속 12월분과 2019 사업연도 30일, 3조원 규모입니다.", sources: [1] }], caveat: "" }, sources);
    assert.equal(r.points[0].unverified, undefined);
  });
});

describe("사건 요약 — 원문이 길어 가운데를 뺐을 때", () => {
  const middle = "가운데에만있는문장입니다모델은이부분을보지못했습니다";
  const full = `${"앞".repeat(30_000)}${middle}${"뒤".repeat(30_000)}`;

  test("모델이 보지 못한 가운데 부분을 따온 항목은 버린다", () => {
    const b = caseBody(full);
    assert.equal(b.truncated, true);
    assert.ok(!b.body.includes(middle));
    const r = checkCase([{ part: "판단", text: "보지 못한 부분", quote: middle }], b.parts);
    assert.equal(r.items.length, 0);
  });

  test("잘린 자리를 가로지르는 구절도 원문 구절이 아니다", () => {
    const b = caseBody(full);
    const r = checkCase([{ part: "판단", text: "이음새", quote: "앞앞앞앞앞(중략)뒤뒤뒤뒤뒤" }], b.parts);
    assert.equal(r.items.length, 0);
    const ok = checkCase([{ part: "결론", text: "끝", quote: "뒤뒤뒤뒤뒤뒤뒤뒤뒤뒤" }], b.parts);
    assert.equal(ok.items.length, 1);
  });

  test("짧은 원문은 그대로", () => {
    const b = caseBody("짧은 원문입니다. 청구를 기각한다.");
    assert.equal(b.truncated, false);
    assert.equal(checkCase([{ part: "결론", text: "기각", quote: "원문입니다. 청구를 기각한다" }], b.parts).items.length, 1);
  });
});

describe("비용 기록 — 깨진 줄과 이상한 값", () => {
  test("잘린 줄 뒤에 이어 붙은 기록도 센다(한도 계산이 줄지 않게)", () => {
    const dir = tmp();
    mkdirSync(path.join(dir, "logs"));
    const rec = (usd: number) => JSON.stringify({ at: "2026-09-10T01:00:00.000Z", kind: "search", model: "m", input: 1, output: 1, usd });
    // 쓰는 도중 꺼져 줄바꿈 없이 잘린 기록 뒤에 다음 기록이 붙었다
    writeFileSync(path.join(dir, "logs", "ai-usage.jsonl"), `${rec(1)}\n{"at":"2026-09-10T02:00:00.000Z","kind":"se${rec(2)}\n${rec(3)}\n`);
    assert.equal(monthSpentUsd(dir, "2026-09"), 6);
  });

  test("음수 · 문자 비용은 합계를 줄이지 않는다", () => {
    const dir = tmp();
    mkdirSync(path.join(dir, "logs"));
    const at = "2026-09-10T01:00:00.000Z";
    writeFileSync(path.join(dir, "logs", "ai-usage.jsonl"), [{ at, usd: 5 }, { at, usd: -4 }, { at, usd: "3" }, { usd: 7 }].map((o) => JSON.stringify(o)).join("\n") + "\n");
    assert.equal(monthSpentUsd(dir, "2026-09"), 5);
  });
});

describe("비용 통제 — 동시 요청과 실패한 호출", () => {
  test("한도 가까이에서 동시에 두 번 눌러도 두 번째는 부르지 않는다(진행 중인 호출의 비용을 미리 잡는다)", async () => {
    const dir = tmp();
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: Ask = async () => {
      calls++;
      await gate;
      return { ok: false, message: "끝", usage: { input_tokens: 10, output_tokens: 10 }, model: "m" };
    };
    const opts = { today: "2026-09-30", dir, ask: slow, hasKey: true, budgetUsd: 0.1 };
    const first = aiSearch("이월결손금 공제", opts);
    await new Promise((r) => setTimeout(r, 10));
    const secondP = aiSearch("양도소득 비과세", opts);
    await new Promise((r) => setTimeout(r, 10));
    release();
    const [, second] = await Promise.all([first, secondP]);
    assert.equal(second.status === "not_available" && second.reason, "over_budget");
    assert.equal(calls, 1);
    // 끝나면 잡아 둔 몫을 돌려받는다
    const third = await aiSearch("양도소득 비과세", { ...opts, ask: async () => ({ ok: false, message: "x" }) });
    assert.equal(third.status === "not_available" && third.reason, "ai_failed");
  });

  test("시간 초과처럼 과금됐을 수 있는 실패는 어림 비용을 적는다", async () => {
    const dir = tmp();
    const r = await paidAsk(async () => ({ ok: false, message: "시간 초과", maybeBilled: true }), { kind: "search", system: "가".repeat(1000), user: "나".repeat(1000), schema: {}, maxTokens: 1500 }, dir);
    assert.ok(r.usd > 0);
    assert.ok(monthSpentUsd(dir, new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 7)) > 0);
  });

  test("요청 형식 오류처럼 과금되지 않는 실패는 적지 않는다", async () => {
    const dir = tmp();
    const r = await paidAsk(async () => ({ ok: false, message: "형식" }), { kind: "search", system: "", user: "", schema: {}, maxTokens: 10 }, dir);
    assert.equal(r.usd, 0);
  });
});

describe("AI 검색 자료 모으기", () => {
  const d = (kind: string, label: string, href: string) => ({ kind, label, href, text: label });

  test("같은 조문에 달린 서로 다른 통칙은 둘 다 넣는다(주소가 같아도)", () => {
    const href = "?q=소득세법%20제12조&tab=bsc";
    const out = mergeDrafts([[d("기본통칙", "소득세법 기본통칙 12-0…1", href), d("기본통칙", "소득세법 기본통칙 12-0…2", href)]], [], 24);
    assert.equal(out.length, 2);
  });

  test("같은 자료가 여러 검색어에서 나오면 한 번만", () => {
    const x = d("예규", "서면-2024-소득-0001", "?doc=ntsCgmExpc:1");
    assert.equal(mergeDrafts([[x], [x]], [], 24).length, 1);
  });

  test("상한을 넘지 않는다(가리키는 조문 포함)", () => {
    const many = Array.from({ length: 30 }, (_, i) => d("예규", `서면-2024-소득-${i}`, `?doc=ntsCgmExpc:${i}`));
    const cited = [d("조문", "소득세법 제12조", "?q=a"), d("조문", "소득세법 제20조", "?q=b")];
    const out = mergeDrafts([many], cited, 24);
    assert.equal(out.length, 24);
    assert.equal(out[0].kind, "조문");
  });

  test("「법령명」 제N조처럼 낫표로 싼 표기도 조문으로 읽는다", () => {
    assert.deepEqual(lawArticleMentions("「소득세법」 제12조 및 「조세특례제한법 시행령」 제97조의3제1항에 따라"), [
      { law: "소득세법", article: "제12조" },
      { law: "조세특례제한법 시행령", article: "제97조의3" },
    ]);
  });

  test("'구 소득세법'의 '구'는 법령명이 아니다", () => {
    assert.deepEqual(lawArticleMentions("구 소득세법 제45조 및 구소득세법 제46조"), [
      { law: "소득세법", article: "제45조" },
      { law: "소득세법", article: "제46조" },
    ]);
  });
});

describe("질문 모드 도구 — 날짜 파라미터(lessons 3)", () => {
  test("until이 날짜가 아니면 조용히 엉뚱하게 거르지 않고 '확인할 수 없음'", async () => {
    const r = await searchMaterials("가산세 정당한 사유", ["재결례"], "2015.13.40");
    assert.equal(r.status, "not_available");
    assert.equal(r.status === "not_available" && r.reason, "invalid_input");
  });
});
