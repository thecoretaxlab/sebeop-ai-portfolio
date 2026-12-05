// 선례 사후 확인(src/answer/postcheck.ts) — 가짜 모델 · 가짜 문서로(비용 0): 문장 뽑기, 원문 없는 인용 구절 버리기, 열지 못한 것 · 실패 처리.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Ask } from "../src/ai/ask.ts";
import type { DocumentResult } from "../src/answer/materials.ts";
import { claimsFor, postVerifySummary, verifyPrecedents } from "../src/answer/postcheck.ts";

const TEXT = [
  "## 쟁점별 검토",
  "- 조심 2021서5515(2021.11.23.)는 임대료 5% 요건이 갱신마다 적용된다고 보았습니다.",
  "| 선례 | 요지 |",
  "| 서면-2020-법령해석재산-4341 | 3개월 초과 공실도 특례 가능 |",
  "### 요지만 확인(원문 미확인)",
  "- 조심2021서5515(2021.11.23.), 서면-2020-법령해석재산-4341(2021.5.11.)",
].join("\n");

const doc = (number: string, text: string): DocumentResult => ({
  status: "found",
  docs: [{ kind: "재결례", number, date: "2021-11-23", title: `${number} 제목`, hasBody: true, sections: [{ label: "요지", text }] }],
});

test("답에서 번호를 적은 문장을 뽑는다(띄어쓰기 · 표 칸 · 글머리표 무시)", () => {
  const c = claimsFor(TEXT, "조심2021서5515");
  assert.equal(c.length, 2);
  assert.match(c[0]!, /^조심 2021서5515/);
  assert.equal(claimsFor(TEXT, "조심2099서1").length, 0);
});

test("모델 판정을 붙이고, 원문에 없는 인용 구절은 뺀다 · 열지 못한 것은 그렇게 표시", async () => {
  const ask: Ask = async (req) => {
    assert.match(req.user, /조심2021서5515/);
    assert.ok(!req.user.includes("### 서면-2020-법령해석재산-4341"), "열지 못한 선례는 대조 항목으로 넘기지 않는다(답의 문장 안에 번호가 섞여 있는 것은 괜찮다)");
    return {
      ok: true,
      model: "fake",
      usage: { input_tokens: 100, output_tokens: 20 },
      json: {
        items: [{ cited: "조심2021서5515", status: "지지", note: "갱신 계약마다 5% 요건을 본다고 판단", quote: "지어낸 구절" }],
      },
    };
  };
  const open = async (ref: string) => (ref === "ttSpecialDecc:1" ? doc("조심2021서5515", "임대보증금 또는 임대료의 증가율이 갱신 계약마다 100분의 5를 초과하지 않아야 한다") : ({ status: "not_available", reason: "not_found", message: "없음" } as DocumentResult));
  const r = await verifyPrecedents(
    TEXT,
    [
      { cited: "조심2021서5515", ref: "ttSpecialDecc:1" },
      { cited: "서면-2020-법령해석재산-4341", ref: "ntsCgmExpc:2" },
    ],
    { ask, open },
  );
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0]!.status, "지지");
  assert.equal(r.items[0]!.quote, undefined, "원문에 없는 구절은 남기지 않는다");
  assert.match(r.items[0]!.note ?? "", /원문에 없어/);
  assert.equal(r.items[1]!.status, "열지 못함");
  assert.ok(r.usage && r.usage.usd > 0 && r.usage.model === "fake");
  assert.match(postVerifySummary(r), /지지 1 · 불일치 0 · 판단불가 0 · 열지 못함 1/);
});

test("원문에 있는 구절은 남기고, 모델 실패는 판단불가 + 메시지", async () => {
  const open = async () => doc("조심2021서5515", "갱신 계약마다 100분의 5를 초과하지 않아야 한다");
  const ok: Ask = async () => ({ ok: true, model: "fake", usage: { input_tokens: 1, output_tokens: 1 }, json: { items: [{ cited: "조심 2021서5515", status: "불일치", note: "x", quote: "100분의 5를 초과하지 않아야" }] } });
  const r1 = await verifyPrecedents(TEXT, [{ cited: "조심2021서5515", ref: "a:1" }], { ask: ok, open });
  assert.equal(r1.items[0]!.status, "불일치");
  assert.equal(r1.items[0]!.quote, "100분의 5를 초과하지 않아야");
  const bad: Ask = async () => ({ ok: false, message: "AI에 연결하지 못했습니다." });
  const r2 = await verifyPrecedents(TEXT, [{ cited: "조심2021서5515", ref: "a:1" }], { ask: bad, open });
  assert.equal(r2.items[0]!.status, "판단불가");
  assert.match(r2.items[0]!.note ?? "", /연결하지 못/);
  assert.equal(r2.message, "AI에 연결하지 못했습니다.");
  // 대상이 없으면 모델을 부르지 않는다
  const r3 = await verifyPrecedents(TEXT, [], { ask: bad, open });
  assert.deepEqual(r3, { items: [] });
});
