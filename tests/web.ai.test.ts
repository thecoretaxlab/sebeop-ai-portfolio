// 화면의 AI 결과 그리기(aiSearchHtml · aiCaseHtml)가 AI · 자료에서 온 글을 모두 이스케이프하고, 화면 밖 주소를 링크로 만들지 않는지.
// index.html에서 해당 함수만 떼어 node:vm으로 돌린다(브라우저 없이).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const html = readFileSync(path.join(import.meta.dirname, "..", "src", "web", "public", "index.html"), "utf8").replace(/\r\n/g,'\n');
const code = html.match(/<script>([\s\S]*)<\/script>/)![1];
const line = (start: string) => code.split("\n").find((l) => l.startsWith(start)) ?? assert.fail(`${start} 없음`);
const fn = (name: string) => {
  const i = code.indexOf(`function ${name}(`);
  assert.ok(i >= 0, name);
  return code.slice(i, code.indexOf("\n}\n", i) + 2);
};
const ctx: Record<string, any> = {};
runInNewContext(
  [line("const esc = "), line("const WIN = "), line("const aiHref = "), line("const won = "), line('const askWon = '), line('const billingFoot = '), line("const aiFoot = "), line("const aiQueries = "), fn("aiSearchHtml"), fn("aiCaseHtml"), "this.aiSearchHtml = aiSearchHtml; this.aiCaseHtml = aiCaseHtml; this.billingFoot = billingFoot;"].join("\n"),
  ctx,
);

const EVIL = `<img src=x onerror=alert(1)>`;

test("AI 요약: 문장 · 경고 · 자료 이름 · 결과는 이스케이프, 화면 밖 주소는 링크가 안 된다", () => {
  const out: string = ctx.aiSearchHtml({
    status: "found",
    asOf: EVIL,
    pastYear: EVIL,
    points: [{ text: EVIL, sources: [1], unverified: [EVIL] }],
    caveat: EVIL,
    dropped: EVIL,
    queries: [EVIL],
    sources: [{ n: 1, kind: EVIL, label: EVIL, href: "javascript:alert(1)", date: EVIL, outcome: EVIL }],
    krw: EVIL,
    monthKrw: 1,
    budgetKrw: 30000,
  });
  assert.ok(!out.includes("<img"), out);
  assert.ok(!out.includes("javascript:"), out);
});

test("사건 요약: 항목 · 인용 구절 · 메시지는 이스케이프", () => {
  const found: string = ctx.aiCaseHtml({ status: "found", items: [{ part: EVIL, text: EVIL, quote: EVIL }], dropped: EVIL, truncated: true, cached: false, krw: EVIL, monthKrw: 0, budgetKrw: 0 });
  assert.ok(!found.includes("<img"), found);
  const miss: string = ctx.aiCaseHtml({ status: "not_available", message: EVIL });
  assert.ok(!miss.includes("<img"), miss);
});

test('선불 이용자에게 확정 차감·본인 잔액을 표시하고 내부 원가·전체 예산은 표시하지 않는다',()=>{
  const text=ctx.billingFoot({billing:{mode:'prepaid',available:9900},chargedKrw:600,costKrw:400,monthKrw:20000,budgetKrw:30000});
  assert.ok(text.includes('AI 차감 600원'));assert.ok(text.includes('9,900원'));assert.ok(!text.includes('400원'));assert.ok(!text.includes('20,000'));assert.ok(!text.includes('30,000'));
});
