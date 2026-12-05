// 법령명 없이 §만 쓴 인용은 같은 줄 앞쪽의 법령명을 먼저 따른다(2026-10-06, 평가 15번 재실행 '대조 불가' 2건의 원인).
import assert from "node:assert/strict";
import { test } from "node:test";
import { extractCitations } from "../src/eval/citations.ts";

const pick = (text: string, cited: string) => extractCitations(text).find((c) => c.cited.includes(cited));

test("표 칸 · 글머리표 안에서 조문 없이 언급된 법령명이 §만 쓴 인용의 법령이 된다", () => {
  // 같은 조문을 법령명과 함께 적은 곳이 있으면 거기에 합쳐지므로(추정 아님), 추정만 일어나게 그 줄은 넣지 않는다
  const text = ["소득세법 제168조에 따른 사업자등록.", "| 2020.8.18. | 민특법 개정 — 아파트 매입임대 유형 폐지, 임대의무기간 종료일에 자동 말소(§6⑤) |"].join("\n");
  const c = pick(text, "§6⑤");
  assert.ok(c, "§6⑤ 인용을 뽑아야 한다");
  assert.equal(c!.lawInferred, true);
  assert.equal(c!.law, "민특법");
  assert.equal(c!.article, "제6조제5항");
});

test("같은 줄에 법령명이 없으면 전처럼 직전 인용의 법령을 따른다", () => {
  // 앞 줄과 다른 항을 적어야 추정이 일어난다(같은 항이면 앞 인용에 합쳐진다)
  const text = ["조세특례제한법 시행령 제97조의3제4항에 따른 임대개시일.", "간주규정은 따로 있다(§97의3②)."].join("\n");
  const c = pick(text, "§97의3②");
  assert.ok(c);
  assert.equal(c!.law, "조세특례제한법 시행령");
  assert.equal(c!.lawInferred, true);
});

test("법령명을 적은 인용은 그대로이고, 뒤 줄의 §는 그 줄의 법령명을 먼저 본다", () => {
  const text = ["농어촌특별세법 §2①1호의 감면.", "법인세법은 다르다 — 손금 요건(§19①)."].join("\n");
  assert.equal(pick(text, "농어촌특별세법 §2①1호")!.law, "농어촌특별세법");
  assert.equal(pick(text, "§19①")!.law, "법인세법");
});
