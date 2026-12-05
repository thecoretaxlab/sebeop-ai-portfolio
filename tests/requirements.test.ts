// 요건표 뼈대(src/answer/requirements.ts): 조문 쪼개기(가짜 글) + 받아 둔 자료가 있을 때의 실제 조문.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { requirementsSkeleton, splitUnits } from "../src/answer/requirements.ts";
import { DATA_DIR } from "../src/corpus/paths.ts";

test("조문 평문을 항 · 호로 쪼개고 목은 호에 붙인다 · 항 앞의 글은 본문", () => {
  const text = ["제12조(목적)", "이 조는 다음을 정한다.", "① 거주자가 다음 각 호의 요건을 갖춘 경우", "1. 등록할 것", "가. 지방자치단체", "나. 세무서", "2. 임대할 것", "② 제1항의 공제율은 100분의 50으로 한다."].join("\n");
  const u = splitUnits(text);
  assert.deepEqual(
    u.map((x) => [x.scope, x.paragraph ?? null, x.item ?? null]),
    [
      ["본문", null, null],
      ["①", 1, null],
      ["① 1호", 1, 1],
      ["① 2호", 1, 2],
      ["②", 2, null],
    ],
  );
  assert.equal(u[2]!.text, "등록할 것\n가. 지방자치단체\n나. 세무서");
  assert.equal(u[4]!.text, "제1항의 공제율은 100분의 50으로 한다.");
  assert.deepEqual(splitUnits("제1조(제목)\n"), []);
});

const HAS_DATA = existsSync(path.join(DATA_DIR, "index", "rulings.jsonl"));

test("실제 조문: 조세특례제한법 제97조의3의 요건표 뼈대", { skip: !HAS_DATA && "자료 없음" }, async () => {
  const r = await requirementsSkeleton("조특법", "제97조의3", "2022-06-01");
  assert.equal(r.status, "found");
  if (r.status !== "found") return;
  assert.ok(r.units.length >= 4, `units ${r.units.length}`);
  assert.ok(r.units.some((u) => u.paragraph === 1 && u.item === undefined));
  assert.ok(r.units.some((u) => u.item !== undefined));
  assert.ok(r.units.some((u) => u.precedents > 0), "항 · 호를 적은 선례가 있어야 한다");
  assert.ok(r.units.every((u) => u.text.length <= 401));
  assert.ok(r.notes.length >= 1);
});

test("모르는 조문은 확인할 수 없음", { skip: !HAS_DATA && "자료 없음" }, async () => {
  assert.equal((await requirementsSkeleton("조특법", "제999조의9", "2022-06-01")).status, "not_available");
});
