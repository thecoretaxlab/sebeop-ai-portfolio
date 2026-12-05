// 반복 문자열 공유(src/corpus/intern.ts) — 같은 값은 같은 문자열 하나로, 값은 바뀌지 않는다(2026-11 용량 점검).
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeIntern } from "../src/corpus/intern.ts";

test("같은 값이면 처음 본 문자열을 돌려주고, 값 · 문자열이 아닌 것은 그대로", () => {
  const I = makeIntern();
  const a = JSON.parse('"소득세법"');
  const b = JSON.parse('"소득세법"');
  assert.equal(I(a), a);
  assert.equal(I(b), a);
  assert.equal(I(""), "");
  assert.equal(I(undefined as unknown as string), undefined);
  assert.equal(I(3 as unknown as string), 3);
  assert.equal(I("법인"), "법인");
});

test("표는 만든 함수마다 따로다", () => {
  const I1 = makeIntern();
  const I2 = makeIntern();
  const x = I1(JSON.parse('"국승"'));
  assert.equal(I2(JSON.parse('"국승"')), "국승");
  assert.equal(I1("국승"), x);
});

test("목록 사이 공유: 글자가 똑같을 때만 이미 올린 문자열을 쓰고, 다르거나 없으면 그대로", async () => {
  const { registerShared, shared } = await import("../src/corpus/intern.ts");
  const loaded = JSON.parse('{"ttSpecialDecc|1":"양도소득세 부과처분의 당부(기각)","ttSpecialDecc|2":"제목 가"}');
  registerShared("title", (src, id) => loaded[`${src}|${id}`]);
  const mine = JSON.parse('"양도소득세 부과처분의 당부(기각)"');
  assert.equal(shared("title", "ttSpecialDecc", "1", mine), loaded["ttSpecialDecc|1"]);
  assert.equal(shared("title", "ttSpecialDecc", "2", "제목 나"), "제목 나", "글자가 다르면 내 것");
  assert.equal(shared("title", "prec", "9", "없는 문서"), "없는 문서");
  assert.equal(shared("summary", "ntsCgmExpc", "1", "요지"), "요지", "등록하지 않은 종류는 그대로");
  assert.equal(shared("title", "ttSpecialDecc", "1", ""), "");
});
