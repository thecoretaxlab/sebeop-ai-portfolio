// AI 검색의 결정적 부분 테스트(API를 부르지 않는다 — 비용 0): 개인정보 가리기, 비용 한도, 인용 검증.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { costUsd, monthSpentUsd, recordUsage } from "../src/ai/budget.ts";
import { checkAnswer, type AiSource } from "../src/ai/check.ts";
import { checkCase } from "../src/ai/case.ts";
import { maskPersonal } from "../src/ai/mask.ts";
import { aiSearch, type Ask } from "../src/ai/search.ts";

describe("보내기 전 개인정보 가리기", () => {
  test("주민등록번호 · 사업자등록번호 · 전화번호 · 계좌번호 모양의 숫자를 가린다", () => {
    assert.equal(maskPersonal("주민번호 900101-1234567 인 사람의 양도세"), "주민번호 [가림] 인 사람의 양도세");
    assert.equal(maskPersonal("9001011234567"), "[가림]");
    assert.equal(maskPersonal("사업자 123-45-67890 폐업 시 부가세"), "사업자 [가림] 폐업 시 부가세");
    assert.equal(maskPersonal("010-1234-5678로 연락"), "[가림]로 연락");
    assert.equal(maskPersonal("계좌 110-123-456789 이체"), "계좌 [가림] 이체");
  });

  test("조문 번호 · 날짜 · 금액 · 사건번호는 가리지 않는다", () => {
    for (const q of ["소득세법 97조의2 2022년", "2024.12.31 공포", "양도가액 1,250,000,000원", "조심 2024서5496", "대법원 2013두18438", "법인세법 시행령 제100조의32"]) {
      assert.equal(maskPersonal(q), q);
    }
  });
});

describe("비용 계산과 월 한도", () => {
  test("토큰 수 × 단가", () => {
    // Haiku 4.5: 입력 $1 · 출력 $5 (100만 토큰당)
    assert.equal(costUsd("claude-haiku-4-5", { input_tokens: 10_000, output_tokens: 1_000 }), 0.015);
  });

  test("이번 달 쓴 돈은 기록을 더한 값이고, 지난달 기록은 세지 않는다", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sebeop-ai-"));
    assert.equal(monthSpentUsd(dir, "2026-10"), 0);
    await recordUsage(dir, { at: "2026-09-30T14:00:00.000Z", kind: "search", model: "claude-haiku-4-5", input: 1, output: 1, usd: 0.5 });
    await recordUsage(dir, { at: "2026-10-01T01:00:00.000Z", kind: "search", model: "claude-haiku-4-5", input: 1, output: 1, usd: 0.02 });
    await recordUsage(dir, { at: "2026-10-02T01:00:00.000Z", kind: "rewrite", model: "claude-haiku-4-5", input: 1, output: 1, usd: 0.003 });
    assert.equal(Number(monthSpentUsd(dir, "2026-10").toFixed(4)), 0.023);
    // 한국 시간으로 9월 30일 23시(UTC 14시)는 9월이다
    assert.equal(monthSpentUsd(dir, "2026-09"), 0.5);
  });
});

describe("AI 요약의 인용 검증", () => {
  const sources: AiSource[] = [
    { n: 1, kind: "조문", label: "소득세법 제12조", href: "?q=x", text: "비과세소득" },
    { n: 2, kind: "예규", label: "서면-2024-소득-0001", href: "?doc=x", text: "식사대" },
  ];

  test("근거 번호가 실제 자료에 있는 문장만 남긴다", () => {
    const r = checkAnswer({ points: [{ text: "가", sources: [1] }, { text: "나", sources: [2, 9] }, { text: "다", sources: [7] }, { text: "라", sources: [] }], caveat: "" }, sources);
    assert.deepEqual(r.points, [{ text: "가", sources: [1] }, { text: "나", sources: [2] }]);
    assert.equal(r.dropped, 2);
  });

  test("형식이 어긋난 답(문장이 아니거나 번호가 숫자가 아님)은 버린다 — 예외 없이", () => {
    const r = checkAnswer({ points: [{ text: "", sources: [1] }, { text: "가", sources: ["1"] as unknown as number[] }, null as never], caveat: 3 as never }, sources);
    assert.deepEqual(r.points, []);
    assert.equal(r.caveat, "");
    assert.deepEqual(checkAnswer(undefined as never, sources).points, []);
  });
});

describe("요약 문장 속 번호 확인", () => {
  const sources: AiSource[] = [
    { n: 1, kind: "조문", label: "소득세법 제45조", href: "?q=x", text: "제45조(결손금 및 이월결손금의 공제) ③ … 15년 …" },
    { n: 2, kind: "재결례", label: "조심 2024서5496", href: "?doc=x", text: "법 제97조의2에 따라 …" },
  ];

  test("문장에 나온 조문 · 사건번호가 인용한 자료에 있으면 그대로 둔다", () => {
    const r = checkAnswer({ points: [{ text: "소득세법 제45조에 따라 15년간 공제합니다.", sources: [1] }, { text: "조심 2024서5496은 제97조의2를 적용했습니다.", sources: [2] }], caveat: "" }, sources);
    assert.deepEqual(r.points, [
      { text: "소득세법 제45조에 따라 15년간 공제합니다.", sources: [1] },
      { text: "조심 2024서5496은 제97조의2를 적용했습니다.", sources: [2] },
    ]);
  });

  test("인용한 자료에 없는 조문 · 사건번호를 적으면 그 번호를 '확인 안 됨'으로 단다", () => {
    const r = checkAnswer({ points: [{ text: "소득세법 제89조와 대법원 2013두18438에 따릅니다.", sources: [1] }], caveat: "" }, sources);
    assert.deepEqual(r.points[0].unverified, ["제89조", "2013두18438"]);
  });

  test("날짜(2024년 12월)는 사건번호로 보지 않는다", () => {
    const r = checkAnswer({ points: [{ text: "2024년12월 이후 15년입니다.", sources: [1] }], caveat: "" }, sources);
    assert.equal(r.points[0].unverified, undefined);
  });
});

describe("사건 요약의 인용 검증", () => {
  const doc = "청구인은 쟁점주택을 2019. 3. 5. 취득하였다.\n처분청은 1세대 1주택 비과세를 배제하였다. 따라서 이 건 처분은 잘못이 없다.";

  test("따온 구절이 원문에 있는 항목만 남긴다(띄어쓰기 · 줄바꿈 차이는 무시)", () => {
    const r = checkCase(
      [
        { part: "사실관계", text: "2019년 취득", quote: "쟁점주택을 2019. 3. 5.  취득하였다" },
        { part: "결론", text: "기각", quote: "이 건 처분은\n잘못이 없다" },
        { part: "판단", text: "지어낸 말", quote: "청구인의 주장은 이유 있다" },
        { part: "판단", text: "너무 짧은 인용", quote: "처분" },
      ],
      doc,
    );
    assert.deepEqual(r.items.map((x) => x.text), ["2019년 취득", "기각"]);
    assert.equal(r.dropped, 2);
  });

  test("형식이 어긋나도 예외 없이 빈 결과", () => {
    assert.deepEqual(checkCase(undefined as never, doc), { items: [], dropped: 0 });
    assert.deepEqual(checkCase([null, { part: "기타", text: "x", quote: "처분청은 1세대 1주택" }] as never, doc).items, []);
  });
});

describe("AI 검색 흐름(가짜 모델 — API를 부르지 않는다)", () => {
  const fake = (seen: { kind: string; user: string }[]): Ask => async (req) => {
    seen.push({ kind: req.kind, user: req.user });
    const usage = { input_tokens: 1000, output_tokens: 100 };
    if (req.kind === "rewrite") return { ok: true, json: { queries: ["이월결손금"] }, usage, model: "claude-haiku-4-5" };
    return { ok: true, json: { points: [{ text: "근거 있는 문장", sources: [1] }, { text: "근거 없는 문장", sources: [999] }], caveat: "사실관계에 따라 다름" }, usage, model: "claude-haiku-4-5" };
  };
  const tmp = () => mkdtempSync(path.join(tmpdir(), "sebeop-ai-"));

  test("검색어를 풀고 → 자료를 모으고 → 근거 있는 문장만 돌려주고 → 비용을 적는다", async () => {
    const dir = tmp();
    const seen: { kind: string; user: string }[] = [];
    const r = await aiSearch("적자 난 해의 손실을 다음 해에 공제 900101-1234567", { today: "2026-09-30", dir, ask: fake(seen), hasKey: true, budgetUsd: 20 });
    assert.equal(r.status, "found");
    if (r.status !== "found") return;
    assert.deepEqual(r.points, [{ text: "근거 있는 문장", sources: [1] }]);
    assert.equal(r.dropped, 1);
    assert.ok(r.sources.length > 0 && r.sources[0].n === 1 && r.sources[0].href);
    assert.deepEqual(r.queries, ["이월결손금"]);
    assert.equal(r.asOf, "2026-09-30");
    assert.ok(r.model && r.promptVersion && r.syncedAt, "재현 정보(CLAUDE.md 7)");
    // 밖으로 나간 글에는 주민번호가 없다
    assert.deepEqual(seen.map((s) => s.kind), ["rewrite", "search"]);
    for (const s of seen) assert.ok(!s.user.includes("900101") && !s.user.includes("1234567"), s.kind);
    assert.ok(seen[0].user.includes("[가림]"));
    assert.ok(monthSpentUsd(dir, "2026-09") > 0 || monthSpentUsd(dir, new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 7)) > 0);
  });

  test("열쇠가 없으면 부르지 않는다", async () => {
    const seen: { kind: string; user: string }[] = [];
    const r = await aiSearch("이월결손금", { today: "2026-09-30", dir: tmp(), ask: fake(seen), hasKey: false, budgetUsd: 20 });
    assert.equal(r.status, "not_available");
    assert.equal(r.status === "not_available" && r.reason, "no_key");
    assert.equal(seen.length, 0);
  });

  test("이번 달 한도를 넘었으면 부르지 않는다", async () => {
    const dir = tmp();
    await recordUsage(dir, { at: new Date().toISOString(), kind: "search", model: "claude-haiku-4-5", input: 1, output: 1, usd: 25 });
    const seen: { kind: string; user: string }[] = [];
    const r = await aiSearch("이월결손금", { today: "2026-09-30", dir, ask: fake(seen), hasKey: true, budgetUsd: 20 });
    assert.equal(r.status === "not_available" && r.reason, "over_budget");
    assert.equal(seen.length, 0);
  });

  test("모델 호출이 실패해도 예외 없이 '확인할 수 없음'", async () => {
    const r = await aiSearch("이월결손금", { today: "2026-09-30", dir: tmp(), ask: async () => ({ ok: false, message: "연결 실패" }), hasKey: true, budgetUsd: 20 });
    assert.equal(r.status === "not_available" && r.reason, "ai_failed");
  });
});
