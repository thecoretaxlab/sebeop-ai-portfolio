// 기준일 조문 조회 골든 테스트.
// 기대값은 기억이 아니라 수집한 원문(data/raw/eflaw)에서 확인한 개정 경계다. 근거는 docs/sources.md 표.
// 실행 전 수집 필요: npm run fetch:laws -- --history 소득세법
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getAddenda } from "../src/corpus/addenda.ts";
import { getArticle, type Found, type LookupResult, type NotAvailable } from "../src/corpus/lookup.ts";

const LAW = "소득세법";

function found(r: LookupResult): Found {
  assert.equal(r.status, "found", r.status === "not_available" ? r.message : "");
  return r as Found;
}

function notAvailable(r: LookupResult, reason: NotAvailable["reason"]): NotAvailable {
  assert.equal(r.status, "not_available");
  const n = r as NotAvailable;
  assert.equal(n.reason, reason);
  assert.ok(n.message.length > 0, "이유 설명이 있어야 한다");
  assert.ok(!("text" in n), "확인하지 못한 경우 조문 본문을 싣지 않는다");
  return n;
}

// ── 개정 경계: 시행일 당일부터 새 조문 ──────────────────────────────

// 평가 6번 — 이월과세 기간. 2023.1.1 시행본에서 5년 → 10년, 2025.1.1 시행본에서 주식 1년 추가.
describe("제97조의2 이월과세 기간", () => {
  test("2022-12-31: 5년", async () => {
    const r = found(await getArticle(LAW, "97의2", "2022-12-31"));
    assert.ok(r.text.includes("소급하여 5년"));
    assert.ok(r.version.effectiveDate < "20230101");
  });

  test("2023-01-01: 시행일 당일부터 10년", async () => {
    const r = found(await getArticle(LAW, "97의2", "2023-01-01"));
    assert.ok(r.text.includes("소급하여 10년"));
    assert.equal(r.version.effectiveDate, "20230101");
  });

  test("2024-12-31: 주식 1년 규정 없음", async () => {
    const r = found(await getArticle(LAW, "97의2", "2024-12-31"));
    assert.ok(!r.text.includes("제94조제1항제3호에 따른 자산의 경우에는 1년"));
  });

  test("2025-01-01: 주식 1년 규정 있음", async () => {
    const r = found(await getArticle(LAW, "97의2", "2025-01-01"));
    assert.ok(r.text.includes("10년(제94조제1항제3호에 따른 자산의 경우에는 1년)"));
  });

  // 조문 본문만으로는 답이 틀린다. 부칙 <법률 제19196호, 2022.12.31> 제18조:
  // "이 법 시행 전에 증여받은 자산을 이 법 시행 이후 양도하는 경우 … 종전의 규정에 따른다." (제101조②도 동일)
  // 즉 2022년 증여 · 2024년 양도면, 2024년 시행본은 10년이라고 써 있어도 5년이 적용된다.
  test("2022 증여 · 2024 양도: 부칙 경과조치(제19196호 제18조)로 종전 5년 — 부칙 조회가 이 조항을 찾는다", async () => {
    const r = found(await getArticle(LAW, "97의2", "2024-06-01"));
    assert.ok(r.text.includes("소급하여 10년"), "2024년 시행본 본문은 10년");
    const ad = await getAddenda(LAW, "제97조의2");
    assert.equal(ad.status, "found");
    const t = ad.status === "found" ? ad.addenda.find((x) => x.lawNumber === "19196" && x.provision === "제18조") : undefined;
    assert.ok(t, "부칙 <제19196호, 2022.12.31> 제18조가 있어야 한다");
    assert.equal(t.kind, "경과조치");
    assert.ok(/이 법 시행 전에 증여받은 자산을 이 법 시행 이후 양도하는 경우/.test(t.text));
    assert.ok(/종전의 규정에 따른다/.test(t.text));
  });
});

// 평가 9번 — 이월결손금 공제기간. 2021.1.1 시행본에서 10년 → 15년.
describe("제45조제3항 이월결손금 공제기간", () => {
  test("2020-12-31: 10년", async () => {
    const r = found(await getArticle(LAW, "45", "2020-12-31"));
    assert.ok(r.text.includes("종료일부터 10년"));
  });

  test("2021-01-01: 15년", async () => {
    const r = found(await getArticle(LAW, "45", "2021-01-01"));
    assert.ok(r.text.includes("종료일부터 15년"));
    assert.equal(r.version.effectiveDate, "20210101");
  });
});

// 평가 10번 — 사적연금 분리과세 기준. 2024.1.1 시행본에서 1,200만원 → 1,500만원.
describe("제14조 사적연금 분리과세 기준금액", () => {
  test("2023-12-31: 1천200만원", async () => {
    const r = found(await getArticle(LAW, "14", "2023-12-31"));
    assert.ok(r.text.includes("연 1천200만원 이하"));
  });

  test("2024-01-01: 1천500만원", async () => {
    const r = found(await getArticle(LAW, "14", "2024-01-01"));
    assert.ok(r.text.includes("연 1천500만원 이하"));
    assert.equal(r.version.effectiveDate, "20240101");
  });
});

// ── "확인할 수 없음"을 줄이는 입력 해석 ─────────────────────────────

describe("조문 표기", () => {
  test("97의2 · 97조의2 · 제97조의2는 같은 조문", async () => {
    const a = found(await getArticle(LAW, "97의2", "2025-12-31"));
    const b = found(await getArticle(LAW, "97조의2", "2025-12-31"));
    const c = found(await getArticle(LAW, "제97조의2", "2025-12-31"));
    assert.equal(a.article, "제97조의2");
    assert.equal(a.text, b.text);
    assert.equal(a.text, c.text);
  });

  test("가지조문(제97조의2)과 본조(제97조)를 섞지 않는다", async () => {
    const main = found(await getArticle(LAW, "97", "2025-12-31"));
    const branch = found(await getArticle(LAW, "97의2", "2025-12-31"));
    assert.equal(main.article, "제97조");
    assert.equal(branch.title, "양도소득의 필요경비 계산 특례");
    assert.notEqual(main.title, branch.title);
  });

  test("항까지 지정: 제45조제3항 · 45조 3항 · 45③", async () => {
    for (const ref of ["제45조제3항", "45조 3항", "45③"]) {
      const r = found(await getArticle(LAW, ref, "2021-01-01"));
      assert.equal(r.article, "제45조", ref);
      assert.equal(r.focus?.paragraph, "③", ref);
      assert.ok(r.focus?.text.includes("15년"), ref);
    }
  });

  test("호까지 지정: 제89조제1항제3호", async () => {
    const r = found(await getArticle(LAW, "제89조제1항제3호", "2025-12-31"));
    assert.equal(r.focus?.item, "3.");
    assert.ok(r.focus?.text.includes("고가주택"));
  });
});

// 16항 이상: 원문 JSON은 ⑯ 대신 "<16>" ~ "<31>"로 적는다(2026-10-05 각 법령 첫 · 가운데 · 마지막 시행본 조사 — ⑯ 이상 동그라미 표기는 없음).
// 평가 15번: 맞는 인용 "소득세법 시행령 제155조제20항"이 "제20항이 없습니다"로 거짓 경고됐다.
describe("16항 이상의 항 번호", () => {
  const SOR = "소득세법 시행령";

  test("제155조제20항(2026-07-01 시행본, 원문 항번호 '<20>')", async () => {
    const r = found(await getArticle(SOR, "제155조제20항", "2026-07-01"));
    assert.equal(r.version.effectiveDate, "20260701");
    assert.equal(r.focus?.paragraph, "⑳");
    assert.ok(r.focus?.text.includes("제167조의3제1항제2호에 따른 주택"), r.focus?.text.slice(0, 80));
  });

  test("제155조제20항제2호 · 제16항 · 동그라미 표기 '155⑳'", async () => {
    assert.equal(found(await getArticle(SOR, "제155조제20항제2호", "2026-07-01")).focus?.item, "2.");
    const p16 = found(await getArticle(SOR, "제155조제16항", "2026-07-01"));
    assert.ok(p16.focus?.text.includes("수도권에 1주택을 소유한 경우에 한정한다"));
    assert.equal(found(await getArticle(SOR, "155⑳", "2026-07-01")).focus?.paragraph, "⑳");
  });

  test("없는 항(제26항)은 여전히 없다", async () => {
    notAvailable(await getArticle(SOR, "제155조제26항", "2026-07-01"), "article_not_in_force");
  });
});

describe("법령 약칭", () => {
  test("소법 = 소득세법", async () => {
    const a = found(await getArticle("소법", "45", "2025-12-31"));
    const b = found(await getArticle("소득세법", "45", "2025-12-31"));
    assert.equal(a.text, b.text);
    assert.equal(a.law, "소득세법");
  });

  test("약칭 + 시행령: 상증법 시행령 · 조특법시행규칙", async () => {
    assert.equal(found(await getArticle("상증법 시행령", "26", "2026-02-10")).law, "상속세 및 증여세법 시행령");
    assert.equal(found(await getArticle("조특법시행규칙", "1", "2026-02-10")).law, "조세특례제한법 시행규칙");
  });

  test("가운뎃점 문자가 달라도 같은 법령: 교통·에너지·환경세법 시행령", async () => {
    assert.equal(found(await getArticle("교통·에너지·환경세법 시행령", "제3조의2", "2026-09-15")).law, "교통ㆍ에너지ㆍ환경세법 시행령");
  });

  test("소령 = 소득세법 시행령", async () => {
    const r = found(await getArticle("소령", "1", "2026-08-01"));
    assert.equal(r.law, "소득세법 시행령");
  });

  // 평가 15번: 답이 쓴 "민특법 §6⑤" · "민특령 §34①2호"가 법령명 없음으로 처리됐다.
  test("민특법 · 민간임대주택법 = 민간임대주택에 관한 특별법, 민특령 = 그 시행령", async () => {
    for (const name of ["민특법", "민간임대주택법"]) {
      const r = found(await getArticle(name, "제6조제5항", "2026-09-18"));
      assert.equal(r.law, "민간임대주택에 관한 특별법", name);
      assert.ok(r.focus?.text.includes("장기일반민간임대주택 중 아파트"), name);
    }
    const r = found(await getArticle("민특령", "제34조제1항제2호", "2026-09-18"));
    assert.equal(r.law, "민간임대주택에 관한 특별법 시행령");
    assert.ok(r.focus?.text.includes("실제 임대개시일"));
  });
});

describe("근거 표시", () => {
  test("결과에 근거 시행본이 붙고, 그 시행일은 기준일 이전이다", async () => {
    const r = found(await getArticle(LAW, "45", "2022-06-15"));
    assert.equal(r.asOf, "2022-06-15");
    assert.ok(r.version.effectiveDate <= "20220615");
    assert.ok(r.version.mst.length > 0);
  });

  test("기준일이 마지막 수집 이후면, 조문은 주되 그 사이 개정 가능성을 밝힌다", async () => {
    const r = found(await getArticle(LAW, "45", "2030-01-01"));
    assert.ok(r.notes.some((n) => n.code === "after_sync"));
  });

  test("옛 기준일에는 당시 이름을 함께 준다: 상속세 및 증여세법 1990년 → '상속세법'", async () => {
    const r = found(await getArticle("상속세 및 증여세법", "1", "1990-06-30"));
    assert.equal(r.law, "상속세 및 증여세법");
    assert.equal(r.nameAtDate, "상속세법");
    assert.ok(r.version.effectiveDate <= "19900630");
  });
});

// ── 확인할 수 없는 경우: 예외 없이, 추정 없이, 이유와 함께 ──────────────

describe("확인할 수 없는 경우", () => {
  test("수집 범위 이전 기준일 — 가까운 버전으로 대신 답하지 않는다", async () => {
    const r = notAvailable(await getArticle(LAW, "45", "1900-01-01"), "before_coverage");
    assert.ok(r.coverage && r.coverage.from > "19000101", "확인 가능한 범위를 함께 알려준다");
  });

  test("그 시점 시행본에 없는 조문", async () => {
    const r = notAvailable(await getArticle(LAW, "999", "2025-12-31"), "article_not_in_force");
    assert.ok(r.coverage, "법령은 알고 있으므로 범위를 함께 알려준다");
  });

  test("수집 대상이 아닌 법령", async () => {
    notAvailable(await getArticle("도로교통법", "1", "2025-12-31"), "unknown_law");
  });

  test("해석할 수 없는 조문 표기", async () => {
    notAvailable(await getArticle(LAW, "제조의", "2025-12-31"), "unparseable_ref");
  });

  test("잘못된 기준일", async () => {
    notAvailable(await getArticle(LAW, "45", "2025-13-45"), "invalid_input");
  });

  test("어떤 입력에도 예외를 던지지 않는다", async () => {
    for (const [law, art, asOf] of [
      ["", "", ""],
      [LAW, "45", "2025-13-45"],
      [LAW, "45", "어제"],
    ]) {
      const r = await getArticle(law, art, asOf);
      assert.ok(r.status === "found" || r.status === "not_available");
    }
  });
});
