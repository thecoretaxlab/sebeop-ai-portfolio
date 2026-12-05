// 질문 모드 도구 테스트(API를 부르지 않는다 — 비용 0): 자료 검색 · 문서 열기 · 통칙/집행기준.
// 기대값은 받아 둔 자료에서 확인한 것이다(2026-09-30, 실제 검토보고서에 인용된 번호들).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cutLong, dropFunctionWords, relaxCombos } from "../src/answer/materials.ts";
import { SYSTEM_PROMPT } from "../src/answer/prompt.ts";
import { runTool, TOOLS } from "../src/answer/tools.ts";
import { findByCaseNo, getDocument } from "../src/search/documents.ts";
import { parse } from "../src/search/search.ts";

const call = async (name: string, input: Record<string, unknown>) => {
  const r = await runTool(name, input);
  return { record: r.record, out: JSON.parse(r.content) };
};

/** 받아 둔 재결례 이유 원문(기대값을 구현과 따로 원문에서 뽑는다) */
const reasonOriginal = (id: string): string => {
  const d = getDocument("ttSpecialDecc", id);
  assert.equal(d.status, "found");
  return (d as any).sections.find((s: any) => s.label === "이유").text;
};

describe("search_materials — 키워드로 예규 · 사건 · 통칙 찾기", () => {
  test("예규: 요지와 번호 · 날짜가 함께 온다", async () => {
    const { record, out } = await call("search_materials", { query: "임대용 주택 추가 사업자등록", kinds: ["예규"], until: null });
    assert.equal(record.status, "found");
    const hit = out.hits.find((h: any) => h.number === "소득세과-3054");
    assert.ok(hit, JSON.stringify(out.hits.map((h: any) => h.number)));
    assert.equal(hit.date, "2008-09-02");
    assert.ok(hit.summary.includes("정정사유"));
    assert.ok(hit.ref, "get_document에 넘길 ref가 있어야 한다");
  });

  test("종류를 안 주면 여러 종류가 섞여 오고 종류별 전체 건수를 알려준다", async () => {
    const { out } = await call("search_materials", { query: "업무용승용차", kinds: null, until: null });
    assert.ok(out.totals["재결례"] > 0 && out.totals["조문"] > 0);
    assert.ok(new Set(out.hits.map((h: any) => h.kind)).size >= 3);
  });

  test("until: 그 날짜 뒤의 것은 뺀다", async () => {
    // (업무용승용차 재결례는 2021년 것이 가장 오래돼 처음 쓴 기대가 자료와 맞지 않았다 — 2015년 이전 것이 1,111건 있는 검색어로 바꿈)
    const { out } = await call("search_materials", { query: "가산세 정당한 사유", kinds: ["재결례"], until: "2015-12-31" });
    assert.ok(out.hits.length > 0 && out.hits.every((h: any) => h.date <= "2015-12-31"));
  });

  test("0건이면 found가 아니라 '확인할 수 없음'과 이유", async () => {
    // ("없는말"은 "없는 말"이 든 예규에 걸려 낱말 빼기 검색에서 1건이 나온다 — 어느 낱말로도 안 걸리는 검색어로 바꿈, 2026-10-04)
    const { record, out } = await call("search_materials", { query: "가나다라마바사 바사아자차", kinds: null, until: null });
    assert.equal(record.status, "not_available");
    assert.ok(out.message.length > 0);
  });

  // ── 2026-10-04: 평가 15번 실행 기록에서 드러난 헛걸음 — 모델은 낱말 5~7개짜리 검색어를 쓰고 0건을 받는다 ──
  test("낱말이 많아 0건이면 낱말을 빼 가며 다시 찾고, 어느 낱말로 찾았는지 알려준다", async () => {
    const { record, out } = await call("search_materials", { query: "임대주택 추가 사업자등록 정정 장기보유특별공제", kinds: ["예규"], until: null });
    assert.equal(record.status, "found");
    assert.ok(out.relaxed, "낱말을 뺀 검색이었음을 밝힌다");
    assert.ok(out.note.includes("낱말"), out.note);
    const hit = out.hits.find((h: any) => h.number === "소득세과-3054");
    assert.ok(hit, JSON.stringify(out.hits.map((h: any) => [h.number, h.matched])));
    assert.ok(Array.isArray(hit.matched) && hit.matched.length >= 3 && hit.matched.includes("사업자등록"), JSON.stringify(hit.matched));
  });

  test("검색어에 조문 이름이 섞이면 조문 이름은 빼고 낱말로 찾는다(조문 조회로 오인하지 않음)", async () => {
    const { record, out } = await call("search_materials", { query: "사업자등록 임대개시일 조세특례제한법 제97조의3", kinds: ["예규", "재결례", "판례"], until: null });
    assert.equal(record.status, "found", JSON.stringify(out));
    assert.equal(out.query, "사업자등록 임대개시일");
    assert.ok(out.note.includes("조문"), out.note);
  });
});

// ── 2026-10-05: 평가 15번 비교 작업에서 자료로 재현한 검색 도구 결함(기대값은 2026-09-30 자료로 확인) ──
describe("search_materials — 검색어 속 종류 낱말(판례 · 해석 · 위헌 …)은 kinds와 충돌하지 않는다", () => {
  test("kinds 재결례 + 검색어의 '판례': 낱말에서 빼고 전체 낱말로 찾는다('모두 든 자료 없음' 거짓 안내 없음)", async () => {
    const clean = (await call("search_materials", { query: "명의신탁 증여의제", kinds: ["재결례"], until: null })).out;
    const { record, out } = await call("search_materials", { query: "명의신탁 증여의제 판례", kinds: ["재결례"], until: null });
    assert.equal(record.status, "found");
    assert.equal(out.relaxed, undefined, out.note);
    assert.equal(out.query, "명의신탁 증여의제");
    assert.ok(out.hits.length > 0 && out.hits.every((h: any) => h.kind === "재결례"));
    assert.equal(out.totals["재결례"], clean.totals["재결례"]);
    assert.ok(out.note.includes("'판례'") && out.note.includes("kinds"), out.note);
  });

  test("'위헌'(헌재 종류 낱말)도 빼고 찾는다: 세 낱말이 모두 든 재결례 한 건", async () => {
    const { out } = await call("search_materials", { query: "일시적 2주택 처분기한 위헌", kinds: ["재결례"], until: null });
    assert.equal(out.relaxed, undefined, out.note);
    assert.equal(out.totals["재결례"], 1);
    assert.equal(out.hits[0].number, "조심 2022지0582");
  });

  test("'해석'(예규 종류 낱말) + kinds 재결례 · 판례: 건수가 그 낱말 없이 찾은 것과 같다", async () => {
    const clean = (await call("search_materials", { query: "부당행위계산 시가", kinds: ["재결례", "판례"], until: null })).out;
    const { out } = await call("search_materials", { query: "부당행위계산 시가 해석", kinds: ["재결례", "판례"], until: null });
    assert.equal(out.relaxed, undefined, out.note);
    assert.deepEqual(out.totals, clean.totals);
  });

  test("kinds와 같은 종류 낱말은 지금처럼 그 종류로(회귀 방지)", async () => {
    const clean = (await call("search_materials", { query: "명의신탁 증여의제", kinds: ["판례"], until: null })).out;
    const { out } = await call("search_materials", { query: "명의신탁 증여의제 판례", kinds: ["판례"], until: null });
    assert.equal(out.relaxed, undefined);
    assert.ok(out.totals["판례"] > 0);
    assert.equal(out.totals["판례"], clean.totals["판례"]);
  });

  test("kinds가 null이면 검색어의 종류 낱말로 좁히고, 좁혔다고 밝힌다", async () => {
    const { out } = await call("search_materials", { query: "명의신탁 증여의제 판례", kinds: null, until: null });
    assert.deepEqual(Object.keys(out.totals), ["판례"]);
    assert.ok(out.note.includes("'판례'") && out.note.includes("kinds"), out.note);
  });

  test("검색어 속 연도는 낱말 빼기 재검색에서도 범위로 남는다", async () => {
    // ("가나다라마바"는 어느 자료에도 없는 낱말 — 재검색을 일으키려고 넣음)
    const { out } = await call("search_materials", { query: "가산세 정당한 사유 2015년 가나다라마바", kinds: ["재결례"], until: null });
    assert.ok(out.relaxed, out.note);
    assert.ok(out.hits.length > 0);
    assert.ok(
      out.hits.every((h: any) => h.date >= "2015-01-01" && h.date <= "2015-12-31"),
      JSON.stringify(out.hits.map((h: any) => h.date)),
    );
  });
});

describe("search_materials — 낱말 빼기 재검색: 기능어는 떼고, 흔한 낱말을 먼저 뺀다(드문 낱말이 쟁점어)", () => {
  test("기능어('및' · '것으로')를 떼면 재검색 없이 맞는 예규가 맨 앞에 온다", async () => {
    const { record, out } = await call("search_materials", { query: "자동말소 사업자등록 8년 등록 및 임대한 것으로", kinds: null, until: null });
    assert.equal(record.status, "found");
    assert.ok(out.hits[0].number.startsWith("서면-2022-부동산-1930"), JSON.stringify(out.hits.map((h: any) => h.number)));
    const used: string[] = out.hits[0].matched ?? out.query.split(" ");
    assert.ok(used.includes("자동말소") && !used.includes("및") && !used.includes("것으로"), JSON.stringify(used));
    assert.ok(!out.hits.some((h: any) => h.title.includes("자경")), JSON.stringify(out.hits.map((h: any) => h.title)));
    assert.ok(!out.relaxed || out.relaxed.tried <= 2, JSON.stringify(out.relaxed));
    assert.ok(out.note.includes("'및'") && out.note.includes("'것으로'"), out.note);
  });

  test("드문 낱말(쟁점어)을 남긴 결과가 앞에 온다 — 흔한 낱말만 맞은 옛 예규가 앞서지 않는다", async () => {
    const { out } = await call("search_materials", { query: "사업자등록 미등록 장기일반민간임대주택 과세특례", kinds: ["예규"], until: null });
    assert.ok(out.relaxed, out.note);
    const rows = out.hits.map((h: any) => [h.number, h.date, h.matched]);
    assert.ok(out.hits[0].matched.includes("장기일반민간임대주택"), JSON.stringify(rows));
    assert.ok(out.hits[0].date >= "2020", JSON.stringify(rows));
    const firstIssue = out.hits.findIndex((h: any) => h.matched.includes("장기일반민간임대주택"));
    const firstOld = out.hits.findIndex((h: any) => h.date < "2002");
    assert.ok(firstOld === -1 || firstIssue < firstOld, JSON.stringify(rows));
  });

  test("재검색의 건수: 종류별 totals는 보인 결과 수 이상이고, 조합마다 건수를 따로 준다", async () => {
    const { out } = await call("search_materials", { query: "임대주택명세서 추가 사업자등록 정정", kinds: ["예규"], until: null });
    assert.ok(out.relaxed, out.note);
    for (const [kind, n] of Object.entries(out.totals)) {
      assert.ok((n as number) >= out.hits.filter((h: any) => h.kind === kind).length, `${kind} ${n}`);
    }
    assert.ok(Array.isArray(out.relaxed.combos) && out.relaxed.combos.length > 0, JSON.stringify(out.relaxed));
    for (const c of out.relaxed.combos) assert.ok(Array.isArray(c.matched) && c.totals && typeof c.totals === "object", JSON.stringify(c));
    // 낱말별 건수도 돌려준다(어느 낱말이 드문지 모델이 보게)
    assert.ok(out.relaxed.termTotals && typeof out.relaxed.termTotals["사업자등록"] === "number", JSON.stringify(out.relaxed));
  });

  test("어느 자료에도 없는 낱말은 첫 재검색에서 바로 뺀다", async () => {
    const { out } = await call("search_materials", { query: "가산세 정당한 사유 가나다라마바", kinds: ["재결례"], until: null });
    assert.ok(out.relaxed, out.note);
    assert.equal(out.relaxed.tried, 1, JSON.stringify(out.relaxed));
    assert.equal(out.relaxed.termTotals["가나다라마바"], 0);
    assert.deepEqual(out.hits[0].matched, ["가산세", "정당한", "사유"]);
  });

  test("기능어 떼기는 낱말 단위로만 — 낱말 속 글자 · 조사는 건드리지 않는다", () => {
    const words = ["양도", "매도", "제도", "부과", "결과", "초과", "회사", "정당한", "임대한", "등록", "경우의수"];
    assert.deepEqual(dropFunctionWords(words), { kept: words, dropped: [] });
    assert.deepEqual(dropFunctionWords(["자동말소", "및", "임대한", "것으로"]), { kept: ["자동말소", "임대한"], dropped: ["및", "것으로"] });
    // 기능어뿐이면 그대로 둔다(빈 검색어를 만들지 않음)
    assert.deepEqual(dropFunctionWords(["경우", "여부"]), { kept: ["경우", "여부"], dropped: [] });
  });

  test("조합 순서: 흔한 낱말을 뺀 조합부터, 드문 낱말을 뺀 조합은 맨 뒤 · 건수 0인 낱말은 어느 조합에도 없다", () => {
    const totals = { 및: 26638, 것으로: 8718, 등록: 6480, 사업자등록: 2665, "8년": 1423, 임대한: 655, 자동말소: 101 };
    const terms = Object.keys(totals);
    const six = relaxCombos(terms, totals, 6);
    assert.equal(six.length, 7);
    assert.deepEqual(six[0], terms.filter((t) => t !== "및"));
    assert.deepEqual(six.at(-1), terms.filter((t) => t !== "자동말소"));
    const withZero = relaxCombos(["가산세", "없는낱말", "사유"], { 가산세: 5000, 없는낱말: 0, 사유: 9000 }, 2);
    assert.deepEqual(withZero, [["가산세", "사유"]]);
  });
});

describe("search_materials — 검색어 속 날짜 · '부칙'은 재검색에서도 조건으로 남고, 그 사실을 밝힌다", () => {
  test("검색어에 적은 날짜: 낱말을 빼고 다시 찾아도 그 날짜 이전 것만 — until 인수로 준 것과 같은 결과", async () => {
    const { record, out } = await call("search_materials", { query: "자동말소 임대주택 양도 2021.6.1", kinds: ["재결례"], until: null });
    assert.equal(record.status, "found");
    assert.ok(out.relaxed, out.note);
    assert.ok(out.hits.length > 0 && out.hits.every((h: any) => h.date <= "2021-06-01"), JSON.stringify(out.hits.map((h: any) => h.date)));
    const ctl = (await call("search_materials", { query: "자동말소 임대주택 양도", kinds: ["재결례"], until: "2021-06-01" })).out;
    assert.deepEqual(
      out.hits.map((h: any) => h.number),
      ctl.hits.map((h: any) => h.number),
    );
  });

  test("검색어의 연도는 그해 범위로 봤다고 밝힌다(구조로도)", async () => {
    const { out } = await call("search_materials", { query: "가업상속공제 사후관리 2023", kinds: ["예규"], until: null });
    assert.deepEqual(out.range, { since: "2023-01-01", until: "2023-12-31" });
    assert.ok(out.note.includes("2023-01-01"), out.note);
    assert.ok(out.hits.length > 0 && out.hits.every((h: any) => h.date.startsWith("2023-")));
  });

  test("'부칙' · 연도 · 조문 이름이 섞인 검색어: 재검색도 그해 사건만, 조문은 빼고, 부칙은 get_addenda로 안내", async () => {
    const { record, out } = await call("search_materials", { query: "조세특례제한법 제97조의3 부칙 2024 민간건설임대주택 종전", kinds: null, until: null });
    const text = record.status === "found" ? out.note : out.message;
    assert.ok(text.includes("get_addenda") && text.includes("2024-01-01"), text);
    if (record.status === "found") {
      assert.ok(!out.query.includes("제97조의3"), out.query);
      assert.ok(
        out.hits.every((h: any) => h.kind !== "조문" && (!h.date || h.date.startsWith("2024-"))),
        JSON.stringify(out.hits.map((h: any) => [h.kind, h.number, h.date])),
      );
    }
  });

  test("검색어 속 종류 낱말 · 날짜가 함께 있어도 재검색에서 둘 다 유지", async () => {
    const { out } = await call("search_materials", { query: "자동말소 임대주택 양도 재결례 2021.6.1", kinds: null, until: null });
    assert.ok(out.hits.length > 0);
    assert.ok(
      out.hits.every((h: any) => h.kind === "재결례" && h.date <= "2021-06-01"),
      JSON.stringify(out.hits.map((h: any) => [h.kind, h.number, h.date])),
    );
  });
});

describe("get_document — 번호로 원문 열기", () => {
  test("재결례: 이유 원문까지", async () => {
    const { record, out } = await call("get_document", { ref: "조심 2021서7000" });
    assert.equal(record.status, "found");
    const d = out.docs[0];
    assert.equal(d.kind, "조세심판원 재결례");
    assert.equal(d.date, "2022-06-20");
    const reason = d.sections.find((s: any) => s.label === "이유");
    assert.ok(reason && reason.text.length > 3000);
    assert.ok(reason.text.includes("사업자현황신고"));
  });

  test("옛 예규 번호 + 날짜", async () => {
    const { out } = await call("get_document", { ref: "소득46011-485, 1999.12.13." });
    assert.equal(out.docs.length, 1);
    assert.ok(JSON.stringify(out.docs[0].sections).includes("등록한 주소지를 사업장으로"));
  });

  test("검색 결과의 ref로도 연다", async () => {
    const s = await call("search_materials", { query: "임대용 주택 추가 사업자등록", kinds: ["예규"], until: null });
    const ref = s.out.hits.find((h: any) => h.number === "소득세과-3054").ref;
    const { out } = await call("get_document", { ref });
    assert.equal(out.docs[0].number, "소득세과-3054");
  });

  test("없는 번호: 예외 없이 '확인할 수 없음' — 비슷한 것으로 대신 답하지 않는다", async () => {
    const { record, out } = await call("get_document", { ref: "조심 2099서9999" });
    assert.equal(record.status, "not_available");
    assert.ok(!out.docs);
  });

  test("번호가 아닌 말", async () => {
    const { record } = await call("get_document", { ref: "임대주택 사업자등록" });
    assert.equal(record.status, "not_available");
  });
});

// ── 2026-10-05: 평가 15번 비교 작업에서 확인된 결함 ──
// 재결례 이유는 "1. 처분개요 → 2. 청구인 주장 및 처분청 의견 → 3. 심리 및 판단(가. 쟁점 · 나. 관련 법령 · 다. 사실관계 및 판단) → 4. 결론 → 별지" 순서다.
// 앞 8,000 · 뒤 10,000자만 남기던 때는 18,000자 넘는 이유 3,675건 중 1,277건에서 '사실관계 및 판단'이 생략 구간에 들었다(전수 조사, 2026-10-05).
describe("get_document — 긴 이유는 판단을 남기고 덜 중요한 부분부터 뺀다", () => {
  const conclusionOf = (full: string) => {
    const at = full.lastIndexOf("이 건 심판청구는");
    return full.slice(at, full.indexOf("결정한다.", at) + "결정한다.".length);
  };
  const reasonOut = async (ref: string) => {
    const { record, out } = await call("get_document", { ref });
    assert.equal(record.status, "found");
    const d = out.docs[0];
    return { d, text: d.sections.find((s: any) => s.label === "이유").text as string };
  };

  test("판단이 가운데에 있던 재결례(27,301자): 판단 시작 · 결론이 남고, 어느 부분을 몇 자 뺐는지 밝힌다", async () => {
    const full = reasonOriginal("2058045");
    const { d, text } = await reasonOut("ttSpecialDecc:2058045");
    assert.ok(text.includes("사실관계 및 판단(1) 처분청이 제시한 심리자료"), "판단 시작이 빠짐");
    assert.ok(text.includes(conclusionOf(full)), "결론 문장이 빠짐");
    assert.ok(text.length <= 18_200, String(text.length));
    assert.match(d.note, /청구인 주장 · 처분청 의견[^.]*?[\d,]+자/, d.note);
  });

  for (const [id, what] of [
    ["19100", "판단 표지가 앞 8,000자 안에 있는 것(21,018자)"],
    ["2058167", "판단 표지가 꼬리 쪽에 있는 것(19,456자)"],
  ]) {
    test(`${what}: 심리 및 판단 · 사실관계 및 판단 첫 문장 · 결론이 모두 남는다`, async () => {
      const full = reasonOriginal(id);
      const facts = full.search(/사실관계\s*및\s*판단/);
      const { text } = await reasonOut(`ttSpecialDecc:${id}`);
      assert.ok(text.includes(full.slice(full.search(/심리\s*및\s*판단/), full.search(/심리\s*및\s*판단/) + 40)), "심리 및 판단(쟁점)이 빠짐");
      assert.ok(text.includes(full.slice(facts, facts + 60)), "사실관계 및 판단 첫 문장이 빠짐");
      assert.ok(text.includes(conclusionOf(full)), "결론 문장이 빠짐");
      assert.ok(text.length <= 18_200, String(text.length));
    });
  }

  test("구조 표지가 없는 긴 이유는 앞 · 뒤를 남기고 글자 수로 잘랐다고 밝힌다", async () => {
    // 국심2006서0533(19,346자): '심리 및 판단' · '사실관계 및 판단' · '살피건대'가 모두 없다
    const { d, text } = await reasonOut("ttSpecialDecc:14554");
    assert.ok(text.length <= 18_200);
    assert.ok(d.note.includes("글자 수로 잘랐"), d.note);
  });

  test("18,000자 이하이고 결함 없는 이유는 그대로, 안내 없음", async () => {
    const { d, text } = await reasonOut("조심 2021서7000");
    assert.equal(d.note, undefined);
    const q: any = parse("조심 2021서7000", "2026-10-05");
    assert.equal(text, reasonOriginal(findByCaseNo(q.cases[0].key, q.cases[0].kind).docs[0].id));
  });
});

describe("cutLong — 긴 이유 · 전문 줄이기(순수 함수)", () => {
  const filler = (tag: string, n: number) => {
    let s = "";
    for (let i = 0; s.length < n; i++) s += `${tag}${i}번 문장입니다. `;
    return s;
  };

  test("한도 이하면 그대로", () => {
    const r = cutLong("이유", "짧은 이유입니다.");
    assert.equal(r.text, "짧은 이유입니다.");
    assert.deepEqual(r.omitted, []);
  });

  test("구조 표지가 없으면 앞 · 뒤를 남기고 byLength — 꼬리는 문장 첫머리에서 시작한다", () => {
    const text = filler("가", 30_000);
    const r = cutLong("이유", text);
    assert.equal(r.byLength, true);
    assert.equal(r.omitted.length, 1);
    assert.ok(r.text.length <= 18_200, String(r.text.length));
    assert.ok(r.text.startsWith("가0번 문장입니다."));
    assert.ok(r.text.trimEnd().endsWith(text.trimEnd().slice(-20)));
    const tail = r.text.slice(r.text.lastIndexOf("…\n\n") + 3);
    assert.match(tail, /^가\d+번 문장입니다\./, tail.slice(0, 30));
    const head = r.text.slice(0, r.text.indexOf("\n\n…"));
    assert.match(head, /다\.\s*$/, head.slice(-30));
    assert.equal(r.omitted[0].chars, text.length - head.length - tail.length);
  });

  test("판단이 한도보다 길면 처분개요 · 쟁점 · 판단 앞부분 · 결론을 남기고 판단 가운데를 뺀다", () => {
    const text =
      "1. 처분개요 " + filler("개요", 2_000) +
      "2. 청구인 주장 및 처분청 의견 " + filler("주장", 6_000) +
      "3. 심리 및 판단 가. 쟁점 쟁점이 무엇인지 적은 문장입니다. 나. 관련 법령 " + filler("법령", 800) +
      "다. 사실관계 및 판단 (1) 판단을 여는 문장입니다. " + filler("판단", 30_000) +
      "4. 결론 이 건 심판청구는 심리결과 청구주장이 이유 없으므로 주문과 같이 결정한다.";
    const r = cutLong("이유", text);
    assert.equal(r.byLength, false);
    assert.ok(r.text.length <= 18_200, String(r.text.length));
    for (const s of ["1. 처분개요 개요0번", "가. 쟁점 쟁점이 무엇인지", "사실관계 및 판단 (1) 판단을 여는 문장입니다.", "4. 결론 이 건 심판청구는 심리결과 청구주장이 이유 없으므로 주문과 같이 결정한다."]) {
      assert.ok(r.text.includes(s), s);
    }
    assert.ok(r.omitted.some((o) => o.where.includes("판단")), JSON.stringify(r.omitted));
    assert.ok(r.omitted.some((o) => o.where.includes("청구인 주장")), JSON.stringify(r.omitted));
  });

  test("결정 뒤에 붙은 긴 별지는 판단 · 주장보다 먼저 뺀다", () => {
    const text =
      "1. 처분개요 " + filler("개요", 2_000) +
      "2. 청구인 주장 및 처분청 의견 " + filler("주장", 4_000) +
      "3. 심리 및 판단 가. 쟁점 쟁점 문장입니다. 나. 관련 법령 : ＜별지＞ 기재 " +
      "다. 사실관계 및 판단 (1) 판단을 여는 문장입니다. " + filler("판단", 8_000) +
      "4. 결론 이 건 심판청구는 심리결과 청구주장이 이유 있으므로 주문과 같이 결정한다." +
      "＜별지＞ 관련 법령 " + filler("별지", 12_000);
    const r = cutLong("이유", text);
    assert.ok(r.text.length <= 18_200, String(r.text.length));
    assert.ok(r.text.includes(filler("판단", 8_000).trim()), "판단 전부가 남아야 한다");
    assert.ok(r.text.includes(filler("주장", 4_000).trim()), "주장 · 의견도 남는다(별지를 먼저 뺀다)");
    assert.ok(r.omitted.some((o) => o.where.includes("별지")), JSON.stringify(r.omitted));
  });

  test("판례 전문은 구조를 보지 않고 글자 수로 앞 · 뒤만 남긴다", () => {
    const r = cutLong("전문", filler("판결", 25_000));
    assert.equal(r.byLength, true);
    assert.ok(r.text.length <= 18_200);
  });
});

// 이유가 '(내용없음)' · 틀 자리표시('@f_str2#')뿐인 재결례가 2,996건(2.1%)이고 2024~2026년 결정에도 있다(전수 조사, 2026-10-05).
// 본문 파일이 있어도 판단 이유를 본 것이 아니므로 '원문을 연 선례'로 기록하지 않는다.
describe("get_document — 이유가 비어 있는 선례는 요지만 본 것으로", () => {
  test("이유가 틀 자리표시('@f_str2#')뿐인 재결례(조심 2024전2963)", async () => {
    const { record, out } = await call("get_document", { ref: "ttSpecialDecc:2082975" });
    assert.equal(record.status, "found");
    assert.equal(out.docs[0].hasBody, false);
    assert.ok(out.docs[0].note.includes("이유 본문이 비어 있습니다"), out.docs[0].note);
    assert.ok(!JSON.stringify(out.docs[0].sections).includes("@f_str2#"), "자리표시를 본문처럼 넘기지 않는다");
    assert.deepEqual(record.opened, []);
    assert.deepEqual(record.openedGist, ["조심 2024전2963"]);
  });

  test("이유가 '(내용없음)'인 재결례(국심1992서1504)", async () => {
    const { record, out } = await call("get_document", { ref: "국심1992서1504" });
    assert.equal(record.status, "found");
    assert.equal(out.docs[0].number, "국심1992서1504");
    assert.equal(out.docs[0].hasBody, false);
    assert.ok(out.docs[0].note.includes("이유 본문이 비어 있습니다"), out.docs[0].note);
    assert.deepEqual(record.opened, []);
    assert.deepEqual(record.openedGist, ["국심1992서1504"]);
  });

  test("헌재 결정례에 전문이 없으면 요지만 본 것(2017헌바159)", async () => {
    const { record, out } = await call("get_document", { ref: "detc:156147" });
    assert.equal(out.docs[0].hasBody, false);
    assert.ok(out.docs[0].note.includes("전문 본문이 비어 있습니다"), out.docs[0].note);
    assert.deepEqual(record.openedGist, ["2017헌바159"]);
  });

  test("과잉 표시 방지: 짧은 이유(취하 통지 58자)는 원문을 본 것이고, 짧다고만 알린다", async () => {
    const { record, out } = await call("get_document", { ref: "ttSpecialDecc:64706" });
    assert.equal(out.docs[0].hasBody, true);
    assert.ok(record.opened?.includes("국심1998서1577"));
    assert.ok(!out.docs[0].note.includes("비어 있습니다"), out.docs[0].note);
    assert.ok(out.docs[0].note.includes("짧습니다"), out.docs[0].note);
  });

  test("원문자가 '????'로 깨진 이유는 그 사실을 알린다(국심1993서0205)", async () => {
    const { record, out } = await call("get_document", { ref: "ttSpecialDecc:943900" });
    assert.equal(out.docs[0].hasBody, true);
    assert.ok(record.opened?.includes("국심1993서0205"));
    assert.ok(out.docs[0].note.includes("????"), out.docs[0].note);
  });
});

// 평가 15번: 모델이 같은 조문을 기준일 네다섯 개로 조회해 개정 시점을 더듬었다. 연혁은 browse.ts getHistory가 한 번에 준다.
describe("get_history · get_article — 조문 글자가 바뀐 시점", () => {
  test("get_history: 구간(글자가 같은 기간)을 최신순으로, 제개정구분과 함께", async () => {
    const { record, out } = await call("get_history", { law: "조세특례제한법", article: "제97조의3", from: null, until: null });
    assert.equal(record.status, "found");
    assert.ok(out.periods.length >= 10, String(out.periods.length));
    const p2018 = out.periods.find((p: any) => p.from === "20180717");
    assert.equal(p2018?.revisionType, "타법개정");
    assert.equal(p2018?.until, "20181231");
    assert.equal(out.periods.find((p: any) => p.from === "20230101")?.until, "20241231");
    assert.equal(out.periods[0].until, "");
    assert.ok(out.periods.every((p: any) => p.from && p.title && p.status), JSON.stringify(out.periods[0]));
  });

  test("get_history: 신설된 조문은 가장 이른 구간이 신설 시행일", async () => {
    const { out } = await call("get_history", { law: "상증법", article: "제18조의2", from: null, until: null });
    assert.equal(out.periods.at(-1).from, "20230101");
    assert.ok(out.periods.every((p: any) => !p.absent));
  });

  test("get_history: 구간이 많으면 최근 것만 싣고 생략 수를, 범위를 주면 그 범위와 겹치는 구간만", async () => {
    const all = await call("get_history", { law: "소득세법 시행령", article: "제155조", from: null, until: null });
    assert.equal(all.out.periods.length, 12);
    assert.match(all.out.note, /\d+개 중/, all.out.note);
    const y2023 = await call("get_history", { law: "소득세법 시행령", article: "제155조", from: "2023-01-01", until: "2023-12-31" });
    assert.ok(y2023.out.periods.length >= 1 && y2023.out.periods.length <= 5, String(y2023.out.periods.length));
    assert.ok(y2023.out.periods.every((p: any) => p.from <= "20231231" && (p.until === "" || p.until >= "20230101")));
    assert.match(y2023.out.note, /\d+개 중/, y2023.out.note);
  });

  test("get_history: 잘못된 입력은 예외 없이 not_available", async () => {
    assert.equal((await call("get_history", { law: "소득세법", article: "제조의", from: null, until: null })).record.status, "not_available");
    assert.equal((await call("get_history", { law: "소득세법", article: "제45조", from: "어제", until: null })).record.status, "not_available");
  });

  test("get_article: 결과에 같은 글자가 시행된 기간(textFrom ~ textUntil)이 붙는다", async () => {
    const a = await call("get_article", { law: "조세특례제한법", article: "제97조의3", as_of: "2025-06-01" });
    assert.equal(a.out.version.textFrom, "20250101");
    const later = await call("get_article", { law: "조세특례제한법", article: "제97조의3", as_of: "2026-07-17" });
    assert.equal(later.out.text, a.out.text);
    assert.equal(later.out.version.textFrom, a.out.version.textFrom);
    assert.ok(a.out.version.textUntil === "" || a.out.version.textUntil >= "20260717", a.out.version.textUntil);
    const old = await call("get_article", { law: "조세특례제한법", article: "제97조의3", as_of: "2021-06-01" });
    assert.equal(old.out.version.textFrom, "20210101");
    assert.equal(old.out.version.textUntil, "20221231");
  });

  test("get_article: 기준일에 없는 조문이면 그 번호가 있던 기간과, 당시 같은 말이 든 조문을 알려준다", async () => {
    const { record, out } = await call("get_article", { law: "상증법", article: "제18조의2", as_of: "2022-06-30" });
    assert.equal(record.status, "not_available");
    assert.equal(out.reason, "article_not_in_force");
    assert.ok(out.hint?.includes("2023-01-01"), out.hint);
    assert.ok(/제18조(?!의)/.test(out.hint), out.hint);
  });
});

// search_rulings 기본 호출은 최신 10건이라 재결례가 판례 · 헌재를 밀어냈다(상증법 제45조의2: 첫 판례 101위).
describe("search_rulings — 종류를 섞어 싣고 종류별 건수를 알린다", () => {
  test("sources에 헌재 · 해석례도 고를 수 있다", () => {
    const t: any = TOOLS.find((x) => x.name === "search_rulings");
    const en = t.input_schema.properties.sources.items.enum;
    assert.ok(en.includes("detc") && en.includes("expc"), JSON.stringify(en));
  });

  test("기본 호출: 판례가 함께 실리고 종류별 전체 건수가 온다", async () => {
    const { out } = await call("search_rulings", { law: "상증법", article: "제45조의2", until: null, keywords: null, sources: null });
    assert.ok(out.hits.some((h: any) => h.srcLabel === "판례"), JSON.stringify(out.hits.map((h: any) => h.srcLabel)));
    assert.ok(out.bySource.prec >= 49, JSON.stringify(out.bySource));
  });

  test("헌재 결정례만", async () => {
    const { out } = await call("search_rulings", { law: "상증법", article: "제45조의2", until: null, keywords: null, sources: ["detc"] });
    assert.ok(out.total >= 13, String(out.total));
    assert.ok(out.hits.every((h: any) => h.srcLabel === "헌재 결정례"));
  });
});

describe("get_interpretations — 조문에 달린 기본통칙 · 집행기준", () => {
  test("소득세법 제12조: 통칙과 집행기준 본문", async () => {
    const { record, out } = await call("get_interpretations", { law: "소득세법", article: "제12조", as_of: "2026-09-30" });
    assert.equal(record.status, "found");
    assert.ok(out.bsc.items.length > 0 && out.bsc.items[0].text);
    assert.ok(out.exe.items.length > 0 && out.exe.items[0].text);
  });

  // 2026-10-05: 시행령 조문이면 "법인세법 시행령에는 집행기준이 없습니다"라고 답했다(검색 화면은 같은 조문에 8건).
  test("시행령 조문: 집행기준도 번호 둘째 마디로 찾는다(법인세법 시행령 제89조 → 8건)", async () => {
    const { record, out } = await call("get_interpretations", { law: "법인세법 시행령", article: "제89조", as_of: "2025-12-31" });
    assert.equal(record.status, "found");
    assert.equal(out.exe.items.length, 8);
    const numbers = out.exe.items.map((i: any) => i.number);
    assert.ok(numbers.includes("법인세법 집행기준 52-89-1") && numbers.includes("법인세법 집행기준 52-89-3"), numbers.join(", "));
    assert.equal(out.exe.message, undefined);
    assert.equal(out.bsc.items.length, 2); // 통칙은 원래 되던 것 — 회귀 방지
    assert.ok(out.note.includes("둘째 마디"), out.note);
  });

  test("시행령 조문 항목이 많으면 15건까지만(소득세법 시행령 제155조 26건), 약칭도 같다", async () => {
    const { out } = await call("get_interpretations", { law: "소득세법 시행령", article: "제155조", as_of: "2025-12-31" });
    assert.equal(out.exe.items.length, 15);
    assert.ok(out.exe.items.some((i: any) => i.number === "소득세법 집행기준 89-155-1" && i.title === "일시적 2주택 중복보유 허용기간의 변천"));
    assert.ok(out.note.includes("15건까지만"), out.note);
    const short = await call("get_interpretations", { law: "소령", article: "155", as_of: "2025-12-31" });
    assert.deepEqual(short.out.exe.items.map((i: any) => i.number), out.exe.items.map((i: any) => i.number));
  });

  test("시행령 조문에 통칙 · 집행기준이 모두 없으면 '그 조문에 항목이 없다'고 판까지 밝힌다(집행기준 자체가 없다고 하지 않는다)", async () => {
    const { record, out } = await call("get_interpretations", { law: "법인세법 시행령", article: "제1조", as_of: "2025-12-31" });
    assert.equal(record.status, "not_available");
    assert.ok(out.message.includes("법인세법 시행령 제1조에 대한 항목이 없습니다"), out.message);
    assert.ok(!out.message.includes("집행기준이 없습니다"), out.message);
  });

  test("회귀: 법률 조문은 첫 마디로(법인세법 제52조에 52-0-1 · 52-89-1), 시행규칙은 집행기준 없음", async () => {
    const { out } = await call("get_interpretations", { law: "법인세법", article: "제52조", as_of: "2025-12-31" });
    const numbers = out.exe.items.map((i: any) => i.number);
    assert.ok(numbers.includes("법인세법 집행기준 52-0-1") && numbers.includes("법인세법 집행기준 52-89-1"), numbers.join(", "));
    assert.equal(out.exe.items.length, 15);
    assert.ok(out.note.includes("15건까지만"));
    const rule = await call("get_interpretations", { law: "소득세법 시행규칙", article: "제72조", as_of: "2025-12-31" });
    const msg = rule.out.status === "found" ? rule.out.exe.message : rule.out.message;
    assert.match(msg, /시행규칙에는.*없습니다/);
  });

  test("통칙도 집행기준도 없는 법령", async () => {
    const { record } = await call("get_interpretations", { law: "도로교통법", article: "제1조", as_of: "2026-09-30" });
    assert.equal(record.status, "not_available");
  });
});

// ── 2026-10-05: 평가 15번 비교 작업의 개선 과제(질문 모드 도구 · 프롬프트). 기대값은 받아 둔 자료(2026-09-30)에서 확인 ──

const desc = (name: string) => (TOOLS.find((t) => t.name === name) as any)?.description ?? "";

describe("search_rulings — 예규도 조문으로 찾는다", () => {
  test("sources에 예규(ntsCgmExpc)를 고를 수 있고, 설명이 예규를 찾는다고 밝힌다", () => {
    const t: any = TOOLS.find((x) => x.name === "search_rulings");
    assert.ok(t.input_schema.properties.sources.items.enum.includes("ntsCgmExpc"));
    assert.ok(desc("search_rulings").includes("예규"), desc("search_rulings"));
  });

  test("기본 호출(sources null)에 예규가 섞여, 조문 + 쟁점어로 2026.6.18. 사전답변이 잡히고 get_document로 열 ref가 온다", async () => {
    const { record, out } = await call("search_rulings", { law: "조특법", article: "제97조의3", until: null, keywords: "사업자등록", sources: null });
    assert.equal(record.status, "found");
    assert.ok((out.bySource.ntsCgmExpc ?? 0) >= 7, JSON.stringify(out.bySource));
    const hit = out.hits.find((h: any) => h.caseNo.startsWith("사전-2026-법규재산-0107"));
    assert.ok(hit, JSON.stringify(out.hits.map((h: any) => h.caseNo)));
    assert.equal(hit.ref, "ntsCgmExpc:2807583");
    assert.ok(out.hits.some((h: any) => h.src === "ttSpecialDecc"), "재결례도 함께");
  });

  test("search_materials 설명은 조문으로 찾을 때 search_rulings로 안내한다('조문 이름은 넣지 않는다'로 막지 않음)", () => {
    const d = desc("search_materials");
    assert.ok(d.includes("search_rulings"), d);
    assert.ok(!d.includes("조문 이름은 넣지 않는다"), d);
  });
});

describe("search_materials — 해석례 · 헌재 종류, 모르는 종류", () => {
  test("kinds 헌재: 헌재 결정례만 찾는다", async () => {
    const { record, out } = await call("search_materials", { query: "종합부동산세 재산권", kinds: ["헌재"], until: null });
    assert.equal(record.status, "found", JSON.stringify(out));
    assert.deepEqual(Object.keys(out.totals), ["헌재"]);
    assert.ok(out.hits.length > 0 && out.hits.every((h: any) => h.kind === "헌재" && h.ref?.startsWith("detc:")), JSON.stringify(out.hits));
  });

  test("kinds 해석례: 법제처 해석례만 찾는다", async () => {
    const { record, out } = await call("search_materials", { query: "주택 양도", kinds: ["해석례"], until: null });
    assert.equal(record.status, "found", JSON.stringify(out));
    assert.ok(out.totals["해석례"] >= 12, JSON.stringify(out.totals));
    assert.ok(out.hits.every((h: any) => h.kind === "해석례" && h.ref?.startsWith("expc:")));
  });

  test("모르는 종류는 조용히 버리지 않고 invalid_input", async () => {
    const { record, out } = await call("search_materials", { query: "주택 양도", kinds: ["예규", "고시"], until: null });
    assert.equal(record.status, "not_available");
    assert.equal(out.reason, "invalid_input");
    assert.ok(out.message.includes("고시"), out.message);
  });
});

// 국세청 법령사무처리규정(훈령, 행정규칙ID 36269): 현행본 2026.3.16. 시행(일련번호 2100000276008), 2024.1.29. 시행본(2100000235770) 등 버전 21개
describe("search_admrul · get_admrul — 과세관청 절차 규정(행정규칙)을 원문으로", () => {
  test("search_admrul: 사전답변 신청 절차를 정한 훈령을 찾는다(행정규칙ID · 시행일 · 구속력 안내)", async () => {
    const { record, out } = await call("search_admrul", { query: "사전답변 신청", as_of: null });
    assert.equal(record.status, "found", JSON.stringify(out));
    const hit = out.hits.find((h: any) => h.name === "국세청 법령사무처리규정");
    assert.ok(hit, JSON.stringify(out.hits.map((h: any) => h.name)));
    assert.equal(hit.id, "36269");
    assert.equal(hit.kind, "훈령");
    assert.equal(hit.effective, "2026-03-16");
    assert.ok(out.note.includes("구속"), out.note);
  });

  test("search_admrul: 기준일을 주면 그날 시행 중이던 버전", async () => {
    const { out } = await call("search_admrul", { query: "법령사무처리규정", as_of: "2024-06-30" });
    const hit = out.hits.find((h: any) => h.id === "36269");
    assert.ok(hit, JSON.stringify(out.hits));
    assert.equal(hit.effective, "2024-01-29");
  });

  test("get_admrul: 이름으로 열고, 여러 조문을 한 번에 — 신청대상 · 신청기한 · 반려 · 답변의 구속력", async () => {
    const { record, out } = await call("get_admrul", { rule: "국세청 법령사무처리규정", article: "제18조, 제20조, 제23조의2, 제25조", as_of: "2026-07-17" });
    assert.equal(record.status, "found", JSON.stringify(out));
    assert.equal(out.id, "36269");
    assert.equal(out.effective, "2026-03-16");
    assert.deepEqual(out.articles.map((a: any) => a.article), ["제18조", "제20조", "제23조의2", "제25조"]);
    const text = (art: string) => out.articles.find((a: any) => a.article === art).text;
    assert.ok(text("제18조").includes("사실판단사항에 해당하는 질의"));
    assert.ok(text("제20조").includes("법정신고기한 전까지") && !text("제20조").includes("처리진행상황"), "제20조의2는 제20조가 아니다");
    assert.ok(text("제23조의2").includes("사전답변 신청서를 반려할 수 있다"));
    assert.ok(text("제25조").includes("그 답변내용에 따라야 한다"));
    assert.ok(out.note.includes("법원") && out.note.includes("구속"), out.note);
  });

  test("get_admrul: 행정규칙ID · 일련번호로도 열고, 조문을 안 주면 목차와 앞부분(6,000자까지)", async () => {
    const byId = await call("get_admrul", { rule: "36269", article: null, as_of: null });
    assert.equal(byId.record.status, "found");
    assert.ok(byId.out.toc.some((t: string) => t.startsWith("제25조(답변의 구속력)")), JSON.stringify(byId.out.toc.slice(0, 5)));
    assert.ok(byId.out.text.length <= 6_100, String(byId.out.text.length));
    assert.ok(byId.out.note.includes("생략"), byId.out.note);
    const bySerial = await call("get_admrul", { rule: "2100000276008", article: "제25조", as_of: null });
    assert.equal(bySerial.out.id, "36269");
  });

  test("get_admrul: 그때 없던 버전 · 없는 조문 · 모르는 규칙은 예외 없이 not_available", async () => {
    assert.equal((await call("get_admrul", { rule: "국세청 법령사무처리규정", article: "제25조", as_of: "1990-01-01" })).record.status, "not_available");
    const none = await call("get_admrul", { rule: "국세청 법령사무처리규정", article: "제999조", as_of: "2026-07-17" });
    assert.equal(none.record.status, "not_available");
    assert.ok(none.out.message.includes("제999조"), none.out.message);
    assert.equal((await call("get_admrul", { rule: "세상에없는사무처리규정", article: null, as_of: null })).record.status, "not_available");
  });
});

// 조세특례제한법 2022.12.31. 공포 일부개정(법률 제19199호): 개정이유 63줄, 시행일 3개(2023.1.1. 95개 조문 · 2023.4.1. · 2023.7.1.), 부칙 7,397자
describe("get_amendment — 개정 한 건의 개정이유 · 바뀐 조문 · 부칙", () => {
  test("공포일로: 개정이유 원문, 시행일별 바뀐 조문 목록, 부칙(2,000자까지)", async () => {
    const { record, out } = await call("get_amendment", { law: "조특법", date: "2022-12-31", article: null });
    assert.equal(record.status, "found", JSON.stringify(out));
    assert.equal(out.law, "조세특례제한법");
    assert.equal(out.promulgationDate, "2022-12-31");
    assert.ok(String(out.number).includes("19199"), out.number);
    assert.ok(out.reason.includes("개정이유") && out.reason.includes("주요내용"), out.reason.slice(0, 200));
    const g = out.groups.find((x: any) => x.effectiveDate === "2023-01-01");
    assert.ok(g && g.changes.length === 95, JSON.stringify(out.groups.map((x: any) => [x.effectiveDate, x.changes.length])));
    assert.ok(g.changes.every((c: any) => c.article && c.kind && c.diff === undefined), "조문을 주지 않으면 바뀐 글자는 싣지 않는다");
    assert.ok(out.addenda.length <= 2_100, String(out.addenda.length));
    assert.ok(out.note.includes("get_addenda"), out.note);
  });

  test("조문을 주면 그 조문의 바뀐 글자(신구)를 싣는다", async () => {
    const { out } = await call("get_amendment", { law: "조세특례제한법", date: "2022-12-31", article: "제8조의3" });
    const c = out.groups.flatMap((x: any) => x.changes).find((x: any) => x.article === "제8조의3");
    assert.ok(c && Array.isArray(c.diff) && c.diff.some((l: any) => l.t !== "same"), JSON.stringify(c));
  });

  test("시행일을 주면 그 시행본을 연 공포로 찾고 그렇게 했다고 밝힌다", async () => {
    const { record, out } = await call("get_amendment", { law: "조특법", date: "2023-01-01", article: null });
    assert.equal(record.status, "found", JSON.stringify(out));
    assert.equal(out.promulgationDate, "2022-12-31");
    assert.ok(out.note.includes("2023-01-01"), out.note);
  });

  test("그 날짜의 공포 · 시행본이 없으면 예외 없이 not_available", async () => {
    const r = await call("get_amendment", { law: "조특법", date: "2022-12-25", article: null });
    assert.equal(r.record.status, "not_available");
    assert.equal((await call("get_amendment", { law: "조특법", date: "어제", article: null })).record.status, "not_available");
  });
});

describe("get_article — 시행본 표기는 시행일로(기준일을 시행본으로 옮겨 적지 않게)", () => {
  test("version.cite에 '시행일. 시행본'을 실어 준다: 조특령 기준일 2018-07-16 → 2018.4.1. 시행본", async () => {
    const { out } = await call("get_article", { law: "조세특례제한법 시행령", article: "제97조의3", as_of: "2018-07-16" });
    assert.equal(out.version.effectiveDate, "20180401");
    assert.equal(out.version.cite, "2018.4.1. 시행본");
    assert.ok(desc("get_article").includes("version.cite"), desc("get_article"));
  });
});

describe("get_interpretations — 요건 조문마다 부르도록 안내", () => {
  test("설명: 통칙 · 집행기준에 실무 항목(등록 방법 · 절차)이 많고 요건 조문마다 한 번은 부른다", () => {
    const d = desc("get_interpretations");
    assert.ok(d.includes("요건") && d.includes("한 번은"), d);
  });

  test("사업자등록 조문(소득세법 제168조): 집행기준 '주택임대업의 사업자등록 방법'이 온다", async () => {
    const { out } = await call("get_interpretations", { law: "소득세법", article: "제168조", as_of: "2026-07-17" });
    assert.ok(out.exe.items.some((i: any) => i.number === "소득세법 집행기준 168-0-4" && i.title === "주택임대업의 사업자등록 방법"), JSON.stringify(out.exe.items.map((i: any) => i.number)));
  });
});

describe("시스템 프롬프트 — 평가 15번 비교에서 나온 일반 원칙(조문 · 선례 번호 예시 없이)", () => {
  test("기억나는 선례 번호도 get_document로 확인을 시도하고, '원문 미확인'은 시도한 뒤에만", () => {
    assert.match(SYSTEM_PROMPT, /기억나는 선례 번호/);
    assert.match(SYSTEM_PROMPT, /원문 미확인[^\n]*적기 전에[^\n]*get_document/);
  });

  test("시행본 날짜는 도구가 돌려준 시행일(version.cite)만, 기준일을 시행본으로 적지 않는다", () => {
    assert.match(SYSTEM_PROMPT, /version\.cite/);
    assert.match(SYSTEM_PROMPT, /기준일\(as_of\)을 시행본으로 적지 않/);
  });

  test("요건 분해 단계에서 get_interpretations, 절차는 행정규칙 도구 · 개정 취지는 get_amendment", () => {
    const step2 = SYSTEM_PROMPT.split("\n").find((l) => l.startsWith("2. "))!;
    assert.ok(step2.includes("get_interpretations"), step2);
    assert.ok(SYSTEM_PROMPT.includes("search_admrul") && SYSTEM_PROMPT.includes("get_admrul") && SYSTEM_PROMPT.includes("get_amendment"));
    for (const name of ["search_admrul", "get_admrul", "get_amendment"]) assert.ok(TOOLS.some((t) => t.name === name), name);
  });

  test("세액이 바뀌는 결론은 함께 움직이는 세목 · 절차를 한 줄 점검한다", () => {
    const step6 = SYSTEM_PROMPT.split("\n").find((l) => l.startsWith("6. "))!;
    assert.ok(step6.includes("농어촌특별세") && step6.includes("지방소득세"), step6);
  });

  test("조문 · 선례 번호 예시를 넣지 않았다(새 문장에 번호 없음)", () => {
    const added = SYSTEM_PROMPT.split("\n").filter((l) => /기억나는 선례 번호|version\.cite|농어촌특별세|search_admrul/.test(l));
    assert.ok(added.length >= 4);
    for (const l of added) assert.ok(!/제\d+조|\d{4}[가-힣]{1,3}\d{2,}|[가-힣]+-\d{4}-/.test(l), l);
  });
});

test("모르는 도구 이름은 오류 결과(예외 아님)", async () => {
  const r = await runTool("no_such_tool", {});
  assert.equal(r.record.status, "error");
});
