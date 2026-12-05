// 평가 누출 검사(CLAUDE.md 평가: "평가 문항을 프롬프트 예시로 넣지 않는다"). 자료 · API 없이 돈다.
// 모델에 들어가는 글(질문 모드 시스템 프롬프트 · 도구 설명, AI 검색 · 사건 요약 프롬프트, 도구가 돌려주는 안내문)에
// 평가 문항의 선례 번호 · 조문 번호 · 고유 용어가 없어야 한다. 표기 예시가 필요하면 평가 문항에 없는 번호를 쓴다.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { CASE_SYSTEM } from "../src/ai/case.ts";
import { REWRITE_SYSTEM, SUMMARY_SYSTEM } from "../src/ai/search.ts";
import { SYSTEM_PROMPT } from "../src/answer/prompt.ts";
import { TOOLS } from "../src/answer/tools.ts";

const ROOT = path.join(import.meta.dirname, "..");
const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
const EVAL_FILES = ["eval/비교문항.csv", "eval/평가문항.csv"];
const SKIP: { skip?: string } = EVAL_FILES.every((f) => existsSync(path.join(ROOT, f))) ? {} : { skip: "평가셋(eval/)은 공개본에 넣지 않았다 — 공개하면 모델 학습 자료로 흘러 평가가 무의미해진다" };
const EVAL = SKIP.skip ? "" : EVAL_FILES.map(read).join("\n");
/** 소스 파일 속 문자열(주석 뺌) — 도구 결과의 note · message로 모델에 들어간다 */
const codeStrings = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const MODEL_TEXT = [SYSTEM_PROMPT, JSON.stringify(TOOLS), REWRITE_SYSTEM, SUMMARY_SYSTEM, CASE_SYSTEM, codeStrings("src/answer/materials.ts"), codeStrings("src/answer/articleHistory.ts")].join("\n");
const squeeze = (s: string) => s.replace(/\s+/g, "");

test("평가 문항의 선례 번호(사건번호 · 예규 번호)가 모델에 들어가는 글에 없다", SKIP, () => {
  const nums = new Set(squeeze(EVAL).match(/\d{4}[가-힣]{1,3}\d{2,6}|[가-힣]+-\d{4}-[가-힣]+-\d+|[가-힣]+(?:\d{5}|\d팀|과)-\d+/g));
  assert.ok(nums.size > 5, "평가 문항에서 번호를 읽지 못함");
  const hay = squeeze(MODEL_TEXT);
  assert.deepEqual([...nums].filter((n) => hay.includes(n)), []);
});

test("평가 문항에 나오는 조문 번호를 표기 예시로 쓰지 않는다", SKIP, () => {
  const evalArts = new Set(squeeze(EVAL).match(/제\d+조(?:의\d+)?/g));
  const used = new Set(squeeze(MODEL_TEXT).match(/제\d+조(?:의\d+)?/g) ?? []);
  assert.deepEqual([...used].filter((a) => evalArts.has(a)), []);
});

test("평가 문항의 고유 용어를 예시 · 힌트로 쓰지 않는다", SKIP, () => {
  // 평가 문항의 핵심쟁점에서 고른 말. ("갑설 · 을설"은 실무 질의 서식의 일반 용어이고 질문 자체가 견해별 검토를 요구해 뺐다 — PR 설명 참고)
  const TERMS = ["업무용승용차", "운행기록", "이월결손금", "이월과세", "부당행위", "자동말소", "임대사업자", "준공공", "간이과세", "기업업무추진비", "생계비", "가상자산", "포괄양도", "사업양도", "제척기간", "세무조사", "연금계좌", "분리과세", "부양가족", "기타소득", "공동사업", "저가양수"];
  assert.deepEqual(TERMS.filter((t) => MODEL_TEXT.includes(t)), []);
});

test("평가 실행(scripts/run-eval.ts)은 질문 · 사실관계 · 기준일만 모델에 넘긴다 — 정답 · 진단포인트 · 메모는 넘기지 않는다", SKIP, () => {
  const src = read("scripts/run-eval.ts");
  const i = src.indexOf("function prompt(");
  const body = src.slice(i, src.indexOf("\n}\n", i) + 2).replace("(q: Record<string, string>): string", "(q)");
  const ctx: Record<string, any> = {};
  runInNewContext(`${body}\nthis.prompt = prompt;`, ctx);
  const header = EVAL.split("\n")[0].replace(/^﻿/, "").split(",");
  const row = Object.fromEntries(header.map((h) => [h, `〈${h}〉`]));
  const out: string = ctx.prompt(row);
  for (const h of header) {
    const passed = out.includes(`〈${h}〉`);
    assert.equal(passed, ["질문", "사실관계", "기준일"].includes(h), `${h} 칸이 ${passed ? "넘어간다" : "빠졌다"}`);
  }
});
