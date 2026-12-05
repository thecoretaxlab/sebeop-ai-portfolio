// 신구조문 비교 테스트.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getArticle, type Found } from "../src/corpus/lookup.ts";
import { diffArticle, diffWords } from "../src/search/diff.ts";

describe("diffWords", () => {
  test("바뀐 낱말만 표시", () => {
    const segs = diffWords("10년 이내에 끝나는", "15년 이내에 끝나는");
    assert.deepEqual(segs, [
      { t: "del", s: "10년" },
      { t: "add", s: "15년" },
      { t: "same", s: " 이내에 끝나는" },
    ]);
  });
});

describe("diffArticle", () => {
  test("같은 줄 · 고친 줄 · 새 줄 · 없어진 줄", () => {
    const d = diffArticle("① 가는 나다.\n② 삭제할 줄이다.\n③ 그대로다.", "① 가는 라다.\n③ 그대로다.\n④ 새 줄이다.");
    assert.deepEqual(
      d.map((l) => l.t),
      ["mod", "del", "same", "add"],
    );
  });

  test("공백만 다른 줄은 같다", () => {
    assert.deepEqual(diffArticle("① 가  나", "①  가 나"), [{ t: "same", s: "①  가 나" }]);
  });

  // 실제 개정: 2020.12.29 개정으로 이월결손금 공제기간 10년 → 15년 (2021.1.1 시행)
  test("소득세법 제45조 2020년 말 → 2021년 초", async () => {
    const before = (await getArticle("소득세법", "45", "2020-12-31")) as Found;
    const after = (await getArticle("소득세법", "45", "2021-01-01")) as Found;
    assert.equal(before.status, "found");
    assert.equal(after.status, "found");
    const d = diffArticle(before.text, after.text);
    const segs = d.flatMap((l) => (l.t === "mod" ? l.segs : []));
    assert.ok(segs.some((s) => s.t === "del" && s.s.includes("10년")), "10년이 빠져야 한다");
    assert.ok(segs.some((s) => s.t === "add" && s.s.includes("15년")), "15년이 생겨야 한다");
  });
});

describe("읽기 좋은 비교", () => {
  // 부가가치세법 제48조제3항 단서 2021.12.8 개정: 한 문장 → 각 호 나열. 낱말이 번갈아 섞이면 안 된다.
  test("통째로 고쳐 쓴 구절은 지운 것 하나 · 새 것 하나로 묶고, 연혁 표시 차이는 무시한다", () => {
    const before = "③ … 25일까지 징수한다. 다만, 징수하여야 할 금액이 30만원 미만이거나 간이과세자에서 해당 과세기간 개시일 현재 일반과세자로 변경된 경우에는 징수하지 아니한다. <개정 2014.12.23, 2016.12.20, 2018.12.31, 2019.12.31>";
    const after = "③ … 25일까지 징수한다. 다만, 다음 각 호의 어느 하나에 해당하는 경우에는 징수하지 아니한다. <개정 2014.12.23, 2016.12.20, 2018.12.31, 2019.12.31, 2021.12.8>";
    const d = diffArticle(before, after);
    assert.equal(d.length, 1);
    assert.equal(d[0].t, "mod");
    const segs = d[0].t === "mod" ? d[0].segs : [];
    const dels = segs.filter((s) => s.t === "del");
    const adds = segs.filter((s) => s.t === "add");
    assert.equal(dels.length, 1, JSON.stringify(segs));
    assert.equal(adds.length, 1, JSON.stringify(segs));
    assert.ok(dels[0].s.includes("30만원 미만이거나 간이과세자에서") && dels[0].s.includes("일반과세자로 변경된"));
    assert.ok(adds[0].s.includes("다음 각 호의 어느 하나에 해당하는"));
    assert.ok(!segs.some((s) => s.t !== "same" && s.s.includes("2019.12.31")), "연혁 날짜는 바뀐 것으로 보지 않는다");
  });

  test("거의 다 바뀐 줄은 섞지 않고 전 · 후 두 줄로", () => {
    const d = diffArticle("① 가나다라 마바사 아자차 카타파하", "① 전혀 다른 문장으로 고쳐 썼다 완전히");
    assert.deepEqual(d.map((l) => l.t), ["del", "add"]);
  });
});
