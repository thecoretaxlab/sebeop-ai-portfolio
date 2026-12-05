// 선례 지도(src/answer/precedentMap.ts) — 연도별 결과 · 기둥 선례 순위 · 구절 뽑기(가짜 자료, 비용 0) + 받아 둔 자료가 있을 때의 실제 조문.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { byYearOf, precedentMap, rankPillars, voiceOf } from "../src/answer/precedentMap.ts";
import { CITATIONS_INDEX } from "../src/corpus/citations.ts";
import { DATA_DIR } from "../src/corpus/paths.ts";

test("연도별 결과: 재결례 · 판례는 인용 · 기각 · 각하로, 예규는 따로 센다, 최신 연도부터", () => {
  const rows = byYearOf([
    { date: "20240101", src: "ttSpecialDecc", outcome: "인용" },
    { date: "20240301", src: "ttSpecialDecc", outcome: "기각" },
    { date: "20240501", src: "ntsCgmExpc", outcome: "" },
    { date: "20230101", src: "prec", outcome: "각하" },
    { date: "20230201", src: "detc", outcome: "" },
  ]);
  assert.deepEqual(rows, [
    { year: "2024", n: 3, 인용: 1, 기각: 1, 각하: 0, 예규: 1 },
    { year: "2023", n: 2, 인용: 0, 기각: 0, 각하: 1, 예규: 0 },
  ]);
});

test("기둥 선례: 많이 인용된 순, 같으면 최신순, 0건은 뺀다", () => {
  const counts: Record<string, number> = { "a|1": 3, "a|2": 5, "a|3": 5 };
  const out = rankPillars(
    [
      { src: "a", id: "1", date: "20240101" },
      { src: "a", id: "2", date: "20200101" },
      { src: "a", id: "3", date: "20230101" },
      { src: "a", id: "4", date: "20250101" },
    ],
    (d) => counts[`${d.src}|${d.id}`] ?? 0,
  );
  assert.deepEqual(
    out.map((e) => `${e.id}:${e.citedBy}`),
    ["3:5", "2:5", "1:3"],
  );
});

test("재결례 이유에서 처분청 의견 첫 문장과 심판원 판단의 결론 문장을 글자 그대로 뽑는다", () => {
  const reason = [
    "1. 처분개요",
    "가. 청구인은 2020.1.1. 주택을 양도하였다.",
    "2. 청구인 주장 및 처분청 의견",
    "가. 청구인 주장",
    "특례가 적용되어야 한다. 등록은 유지되었다.",
    "나. 처분청 의견",
    "청구인은 양도일 현재 사업자등록이 없었으므로 특례를 적용할 수 없다. 따라서 이 건 처분은 정당하다.",
    "3. 심리 및 판단",
    "가. 쟁점",
    "사업자등록 요건의 충족 여부이다.",
    "나. 판단",
    "살피건대, 청구인은 주택임대업 사업자등록을 유지하고 있었던 것으로 확인된다. 따라서 처분청이 특례를 배제한 이 건 처분은 잘못이 있다고 판단된다.",
    "4. 결론",
    "이 건 심판청구는 심리결과 청구주장이 이유 있으므로 국세기본법 제81조 및 제65조 제1항 제3호에 의하여 주문과 같이 결정한다.",
  ].join("\n");
  const v = voiceOf(reason);
  assert.match(v.처분청 ?? "", /^청구인은 양도일 현재 사업자등록이 없었으므로/);
  assert.ok(v.판단, "판단 문장이 있어야 한다");
  assert.ok(/잘못이 있다고 판단된다|주문과 같이 결정한다/.test(v.판단!), v.판단);
  assert.deepEqual(voiceOf(""), {});
});

const HAS_DATA = existsSync(path.join(DATA_DIR, "index", "rulings.jsonl"));
const HAS_CITES = existsSync(CITATIONS_INDEX);

test("실제 조문: 조세특례제한법 제97조의3의 선례 지도", { skip: !HAS_DATA && "자료 없음" }, () => {
  const r = precedentMap("조특법", "제97조의3", { voices: 4 });
  assert.equal(r.status, "found");
  if (r.status !== "found") return;
  assert.ok(r.total > 50, `total ${r.total}`);
  assert.ok(r.byYear.length >= 3 && r.byYear[0]!.year >= r.byYear[1]!.year);
  assert.ok(r.byYear.reduce((s, y) => s + y.n, 0) === r.total);
  assert.ok(r.voices.length >= 1, "본문이 있는 재결례에서 구절이 나와야 한다");
  for (const v of r.voices) assert.ok(v.처분청 || v.판단);
  assert.ok(r.notes.some((n) => n.includes("선례")));
  if (HAS_CITES) {
    assert.ok(r.pillars.length >= 1, "인용 사슬 색인이 있으면 기둥 선례가 나와야 한다");
    assert.ok(r.pillars.every((p) => p.citedBy >= 1));
  } else assert.ok(r.notes.some((n) => n.includes("index:citations")));
});

test("모르는 법령 · 못 읽는 조문은 확인할 수 없음으로", { skip: !HAS_DATA && "자료 없음" }, () => {
  assert.equal(precedentMap("없는법", "제1조").status, "not_available");
  assert.equal(precedentMap("소득세법", "??").status, "not_available");
});
