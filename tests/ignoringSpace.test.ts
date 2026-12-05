// hasIgnoringSpace · indexIgnoringSpace(src/corpus/corpus.ts)가 compact(s).includes(term) · 그 위치의 원문 환산과 똑같은지 — 무작위 문자열로.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compact, hasIgnoringSpace, indexIgnoringSpace } from "../src/corpus/corpus.ts";

/** 띄어쓰기 뺀 문자열에서의 위치 → 원문 위치(rulings.ts originalIndex와 같은 규칙) */
function originalIndex(original: string, compactPos: number): number {
  let seen = 0;
  for (let i = 0; i < original.length; i++) {
    if (/\s/.test(original[i]!)) continue;
    if (seen === compactPos) return i;
    seen++;
  }
  return original.length;
}

const expectedIndex = (s: string, term: string): number => {
  const p = compact(s).indexOf(term);
  return p < 0 ? -1 : originalIndex(s, p);
};

// 결정적 난수(재현되게)
let seed = 20261006;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const ALPHABET = ["사", "업", "자", "등", "록", "임", "대", "주", "택", "a", "b", "1", "2", "·", "(", ")", " ", " ", "\n", "\t", "　", " ", "\r"];
const pick = (xs: string[]) => xs[Math.floor(rnd() * xs.length)]!;
const randomText = (n: number) => Array.from({ length: n }, () => pick(ALPHABET)).join("");

test("무작위 문자열 5천 쌍에서 compact(s).includes(term)과 같고, 위치도 원문 환산값과 같다", () => {
  let found = 0;
  for (let i = 0; i < 5000; i++) {
    const s = randomText(Math.floor(rnd() * 40));
    const c = compact(s);
    // term: 반은 compact(s)의 조각(맞게), 반은 아무 글자(안 맞을 수도)
    let term: string;
    if (c.length && rnd() < 0.5) {
      const a = Math.floor(rnd() * c.length);
      term = c.slice(a, a + 1 + Math.floor(rnd() * 4));
    } else term = compact(randomText(1 + Math.floor(rnd() * 3)));
    if (!term) continue;
    const want = expectedIndex(s, term);
    assert.equal(indexIgnoringSpace(s, term), want, `s=${JSON.stringify(s)} term=${JSON.stringify(term)}`);
    assert.equal(hasIgnoringSpace(s, term), want >= 0);
    if (want >= 0) found++;
  }
  assert.ok(found > 1000, `맞는 경우도 충분히 시험해야 한다(${found})`);
});

test("손으로 고른 경우", () => {
  assert.equal(hasIgnoringSpace("사업자 등록을 한 임대 주택", "사업자등록"), true);
  assert.equal(indexIgnoringSpace("사업자 등록을 한 임대 주택", "임대주택"), 10);
  assert.equal(hasIgnoringSpace("사업자등 록", "자등록"), true);
  assert.equal(hasIgnoringSpace("사업자등", "자등록"), false);
  assert.equal(hasIgnoringSpace("", "가"), false);
  assert.equal(indexIgnoringSpace("가 나", ""), 0);
  assert.equal(indexIgnoringSpace("가가 나", "가나"), 1);
  assert.equal(hasIgnoringSpace("조세특례제한법　제97조의3", "제한법제97조"), true);
});
