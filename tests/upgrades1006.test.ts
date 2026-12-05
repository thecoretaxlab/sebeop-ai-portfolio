// 2026-10-06 업그레이드 묶음(평가 15번 재실행에서 놓친 원인): 기관명 붙은 예규 번호 · 제목 낱말 안내 · 같은 번호 여럿 · '확인하지 못함' 전 도구 호출 대조.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { openDocuments } from "../src/answer/materials.ts";
import { DATA_DIR } from "../src/corpus/paths.ts";
import { findRulings, titleTopics } from "../src/corpus/rulings.ts";
import { parseQuery } from "../src/search/query.ts";
import { unverifiedToolGaps } from "../src/web/ask.ts";

const HAS_DATA = existsSync(path.join(DATA_DIR, "index", "rulings.jsonl")) && existsSync(path.join(DATA_DIR, "taxlaw", "list", "02.jsonl"));

test("기관명이 앞에 붙은 옛 예규 번호도 번호로 읽는다(목록에 있을 때) — '기획재정부 재산세제과-720'", () => {
  const opts = { today: "2026-10-06", isLaw: () => false, isRuling: (k: string) => k === "재산세제과-720" } as any;
  for (const s of ["기획재정부 재산세제과-720", "재산세제과-720", "기획재정부 재산세제과-720, 2023.5.25."]) {
    const q = parseQuery(s, opts);
    assert.equal(q.kind, "case", s);
    if (q.kind === "case") {
      assert.equal(q.cases[0]!.key, "재산세제과-720");
      assert.equal(q.cases[0]!.kind, "예규");
      if (s.endsWith("2023.5.25.")) assert.equal(q.cases[0]!.date, "20230525");
    }
  }
  // 목록에 없는 번호는 키워드(전과 같다)
  assert.notEqual(parseQuery("기획재정부 재산세제과-720", { ...opts, isRuling: () => false }).kind, "case");
});

test("제목 낱말 안내: 흔한 말 · 검색한 낱말 · 거의 모든 제목에 있는 낱말은 빼고, 문서 수가 많은 순", () => {
  const titles = [
    "등록이 취소된 주택의 특례 적용 여부",
    "등록 취소 후 계속 임대한 경우 특례 적용 여부",
    "기간 중 공백이 3개월을 초과한 경우 특례 적용 여부",
    "사업장 소재지 등록과 특례 적용 여부",
    "취소된 등록의 기간 계산 방법",
  ];
  const t = titleTopics(titles, new Set(["특례"]));
  const words = t.map((x) => x.word);
  assert.ok(!words.includes("여부") && !words.includes("적용") && !words.includes("특례"), JSON.stringify(t));
  assert.ok(!words.includes("등록"), "5건 중 4건(8할)에 있는 낱말은 안내가 못 된다: " + JSON.stringify(t));
  assert.equal(words[0], "취소", JSON.stringify(t));
  assert.equal(t[0]!.n, 3);
  assert.deepEqual(titleTopics(["하나"]), []);
});

test("'확인하지 못함'이라 적었는데 그 종류의 도구를 안 부른 것", () => {
  const text = ["## 결론", "갑설이 타당합니다.", "", "### 확인하지 못한 사항", "- 사전답변 제도의 요건을 정한 국세청 훈령 원문", "- 개인지방소득세 경정청구 근거 조문(지방세법)", "- 본 쟁점에 관한 대법원 판례"].join("\n");
  const names = ["지방세법", "지방세법시행령", "소득세법", "소득세법시행령"];
  const none = unverifiedToolGaps(text, [], names);
  assert.equal(none.length, 2, JSON.stringify(none));
  assert.match(none[0]!, /search_admrul/);
  assert.match(none[1]!, /지방세법/);
  // 훈령 도구를 한 번이라도 불렀고 지방세법 시행령을 열었으면 둘 다 빠진다
  const called = unverifiedToolGaps(
    text,
    [
      { name: "search_admrul", input: { query: "사전답변" }, status: "found" },
      { name: "get_article", input: { law: "지방세법 시행령", article: "제100조", as_of: "2026-01-01" }, status: "found" },
    ],
    names,
  );
  assert.deepEqual(called, []);
  // 미확인 표기가 없으면 아무것도 없다
  assert.deepEqual(unverifiedToolGaps("## 결론\n지방세법 제103조의3에 따라 … 훈령에 따르면 …", [], names), []);
});

test("같은 번호가 여러 해에 있으면 목록만 주고, 날짜를 붙이면 그 한 건을 연다", { skip: !HAS_DATA && "자료 없음" }, async () => {
  const many = await openDocuments("기획재정부 재산세제과-720");
  assert.equal(many.status, "found");
  if (many.status === "found") {
    assert.equal(many.docs.length, 0);
    assert.ok((many.candidates?.length ?? 0) >= 2, JSON.stringify(many).slice(0, 300));
    assert.ok(many.candidates!.every((c) => /^\d{4}-\d{2}-\d{2}$/.test(c.date) && c.ref.includes(":")), JSON.stringify(many.candidates));
    assert.match(many.note ?? "", /날짜/);
  }
  const one = await openDocuments("기획재정부 재산세제과-720, 2023.5.25.");
  assert.equal(one.status, "found");
  if (one.status === "found") {
    assert.equal(one.docs.length, 1);
    assert.equal(one.docs[0]!.date, "2023-05-25");
    assert.equal(one.candidates, undefined);
  }
});

test("조문별 선례가 limit을 넘으면 topics(제목 낱말)가 온다 — 조세특례제한법 제97조의3", { skip: !HAS_DATA && "자료 없음" }, async () => {
  const r = await findRulings("조세특례제한법", "제97조의3", { sources: ["ttSpecialDecc", "prec", "detc", "expc", "ntsCgmExpc"], mix: "bySource", limit: 12 });
  assert.equal(r.status, "found");
  if (r.status === "found") {
    assert.ok(r.total > 12);
    assert.ok((r.topics?.length ?? 0) >= 5, JSON.stringify(r.topics));
    assert.ok(r.topics!.every((t) => t.n >= 2 && !/조세특례제한법|여부|적용/.test(t.word)));
    assert.ok(r.notes.some((n) => n.includes("제목에 자주 나오는 낱말")));
    const all = await findRulings("조세특례제한법", "제97조의3", { sources: ["ttSpecialDecc", "prec", "detc", "expc", "ntsCgmExpc"], limit: 10_000 });
    assert.equal(all.status === "found" ? all.topics : null, undefined);
  }
});
