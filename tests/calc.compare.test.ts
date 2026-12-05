// 경우별 비교표 골든 테스트 — 구현보다 먼저 쓴다(CLAUDE.md 작업 방식).
// 앞부분은 가짜 계산기(deps)로 자료 없이 돈다: 셀 하나의 확인할 수 없음 · 기준일이 다른 열 · 열 수 · from 순환 · 계산기 없는 세목 · 행 그룹 순서 · '유리' · '불리' 금지.
// 뒷부분은 실제 계산기로 프리셋 골든을 확인한다(자료 필요: 소득세법 · 상속세 및 증여세법 · 지방세법 · 농어촌특별세법 · 주택법 … npm run fetch:laws).
// 기대값은 tests/calc.gift.test.ts · tests/calc.acq.test.ts(A1 · A7 · A9)의 손계산을 그대로 쓴다:
//   주택 6억 증여(비조정) 취득세 = 3.5% + 0.3% + 0.2% = 24,000,000 / 주택 6억 유상 · 1주택 · 85㎡ 초과 = 1% + 0.1% + 0.2% = 7,800,000 / 5억 1가구 1주택 상속 = 0.8% + 0.16% + 0 = 4,800,000
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CALC_VERSION, COMPARE_VERSION } from "../src/answer/config.ts";
import { calcAcquisitionTax } from "../src/calc/acquisitionTax.ts";
import { calcCapitalGains, type CgtFound } from "../src/calc/capitalGains.ts";
import {
  compareMarkdown, compareScenarios,
  type CompareFound, type CompareInput, type CompareResult, type Part, type Scenario, type VersionRef,
} from "../src/calc/compare.ts";
import { calcGiftTax, type GiftFound } from "../src/calc/giftTax.ts";
import { buildPreset, PRESETS } from "../src/calc/presets.ts";
import type { AcqInput } from "../src/calc/acquisitionTax.ts";
import type { CgtInput } from "../src/calc/capitalGains.ts";
import type { GiftInput } from "../src/calc/giftTax.ts";

const D = "2025-11-01";
const GROUPS = ["기준일", "주체", "세액", "합계", "세율", "기한", "시행본", "가정", "확인할 수 없음"];

function found(r: CompareResult): CompareFound {
  assert.equal(r.status, "found", r.status === "not_available" ? `${r.reason}: ${r.message}` : "");
  return r as CompareFound;
}
function notAvailable(r: CompareResult): Extract<CompareResult, { status: "not_available" }> {
  assert.equal(r.status, "not_available", "확인할 수 없음이어야 한다");
  return r as Extract<CompareResult, { status: "not_available" }>;
}
function built(r: ReturnType<typeof buildPreset>): CompareInput {
  assert.ok(!("status" in r), "status" in r ? `${r.reason}: ${r.message}` : "");
  return r as CompareInput;
}
const partFound = (r: CompareFound, col: number, part: number) => {
  const p = r.columns[col].parts[part];
  assert.equal(p.status, "found", p.status === "not_available" ? `${p.reason}: ${p.message}` : "");
  return p as Extract<typeof p, { status: "found" }>;
};
const row = (r: CompareFound, key: string) => {
  const x = r.rows.find((y) => y.key === key);
  assert.ok(x, `행 ${key}가 없다: ${r.rows.map((y) => y.key).join(", ")}`);
  return x!;
};

// ── 가짜 계산기 — 숫자는 검사용일 뿐 세법과 무관하다 ──
const ver = (law: string, article: string, effectiveDate: string): VersionRef => ({ law, article, effectiveDate, cite: `${law} ${article}(${effectiveDate} 시행본)`, used: "검사용" });
const miss = (message: string) => ({ status: "not_available" as const, reason: "invalid_input" as const, message });

/** 양도가액의 10%가 세액 · 1%가 지방소득세. 자산이 presale이면 확인할 수 없음 */
const fakeCgt: typeof calcCapitalGains = async (i) => {
  if (i.asset === "presale") return miss("검사용: 분양권은 확인할 수 없음");
  const tax = i.transferPrice / 10;
  const localTax = i.transferPrice / 100;
  return {
    status: "found", asOf: i.transferDate, input: i,
    steps: [{ key: "tax", label: "세액", amount: tax, formula: "검사용" }],
    notes: ["검사용 — 감면 · 가산세는 계산하지 않았다."],
    cites: [ver("소득세법", "제55조제1항", i.transferDate >= "2023-01-01" ? "2023-01-01" : "2021-01-01")],
    summary: { holdingYears: 1, gain: 0, taxableGain: 0, ltDeduction: 0, income: 0, basicDeduction: 0, taxBase: 0, rateLabel: "기본세율(검사용)", tax, localTax, total: tax + localTax, exempt: false, brackets: [] },
  };
};
/** 과세가액의 5%가 납부세액. 관계가 none이면 확인할 수 없음 */
const fakeGift: typeof calcGiftTax = async (i) => {
  if (i.relation === "none") return miss("검사용: 관계 none은 확인할 수 없음");
  const taxableValue = i.value - (i.debt ?? 0);
  const payable = taxableValue / 20;
  return {
    status: "found", asOf: i.giftDate, input: i,
    steps: [{ key: "value", label: "증여재산가액", amount: i.value, formula: "검사용" }, { key: "payable", label: "납부할 증여세", amount: payable, formula: "검사용" }],
    notes: ["검사용 — 가산세 · 물납은 계산하지 않았다."],
    cites: [ver("상속세 및 증여세법", "제26조", i.giftDate >= "2024-01-01" ? "2024-01-01" : "2016-01-01")],
    summary: { taxableValue, aggregated: taxableValue, deduction: 0, marriageDeduction: 0, taxBase: taxableValue, belowMinimum: false, tax: payable, surcharge: 0, priorTaxCredit: 0, filingCredit: 0, payable, deadline: "2026-02-28", brackets: [{ upTo: 100_000_000, rate: 10 }, { upTo: Infinity, rate: 20 }] },
  };
};
/** 과세표준의 4%가 합계(3.5 + 0.3 + 0.2) */
const fakeAcq: typeof calcAcquisitionTax = async (i) => {
  const acquisitionTax = (i.value * 35) / 1000;
  const educationTax = (i.value * 3) / 1000;
  const ruralTax = (i.value * 2) / 1000;
  return {
    status: "found", asOf: i.acquisitionDate, input: i,
    steps: [{ key: "total", label: "합계", amount: acquisitionTax + educationTax + ruralTax, formula: "검사용" }],
    notes: ["검사용 — 가산세 · 등록면허세는 계산하지 않았다."],
    cites: [ver("지방세법", "제11조", "2025-01-01")],
    summary: { base: i.value, rate: 3.5, heavy: "none", acquisitionTax, reduction: 0, educationTax, ruralTax, total: acquisitionTax + educationTax + ruralTax, deadline: "2025-12-31" },
  };
};
const deps = { cgt: fakeCgt, gift: fakeGift, acq: fakeAcq, syncedAt: () => "2026-10-11", now: () => "2026-10-11T00:00:00.000Z" };

const gift = (value: number, over: Partial<GiftInput> = {}): Part => ({ calc: "gift", payer: "donee", input: { giftDate: D, value, relation: "ascendant", ...over } });
const acq = (value: number, over: Partial<AcqInput> = {}): Part => ({ calc: "acq", payer: "donee", input: { acquisitionDate: D, cause: "gift", property: "land", value, ...over } });
const cgt = (price: number, over: Partial<CgtInput> = {}): Part => ({ calc: "cgt", payer: "transferor", input: { asset: "land", transferDate: D, acquisitionDate: "2015-06-01", transferPrice: price, acquisitionPrice: 1, ...over } });
const sc = (id: string, parts: Part[], assumptions?: string[]): Scenario => ({ id, label: id, parts, ...(assumptions && { assumptions }) });

describe("비교표 — 가짜 계산기(자료 없이)", () => {
  test("셀 하나가 확인할 수 없음이면 그 열의 합계는 null · 부분 합계만 · 비교(comparable · deltas)에서 뺀다", async () => {
    const r = found(await compareScenarios({ scenarios: [sc("A", [gift(600_000_000), acq(600_000_000)]), sc("B", [gift(600_000_000, { relation: "none" }), acq(600_000_000)])] }, deps));
    const [a, b] = r.columns;
    assert.equal(a.total, 30_000_000 + 24_000_000);
    assert.deepEqual(a.byTax, { gift: 30_000_000, acq: 24_000_000 });
    assert.deepEqual(a.byPayer, { donee: 54_000_000 });
    assert.equal(b.total, null);
    assert.equal(b.partial.sum, 24_000_000);
    assert.equal(b.partial.missing.length, 1);
    assert.equal(b.byTax.gift, null);
    assert.equal(b.byTax.acq, 24_000_000);
    assert.deepEqual(b.misses.map((m) => [m.part, m.calc, m.reason]), [[0, "gift", "invalid_input"]]);
    assert.deepEqual(r.diffs.comparable, ["A"]);
    assert.deepEqual(r.diffs.deltas, {});
    assert.equal(r.diffs.baseline, "A");
    const giftRow = row(r, "tax:gift");
    assert.equal(giftRow.group, "세액");
    assert.equal(giftRow.cells[0]!.amount, 30_000_000);
    assert.match(giftRow.cells[0]!.text, /^30,000,000 · 시행본 1$/);
    assert.ok(giftRow.cells[1]!.na, "확인할 수 없는 셀은 na를 단다");
    assert.match(giftRow.cells[1]!.text, /확인할 수 없음/);
    assert.equal(row(r, "total").cells[1]!.amount, null);
    assert.ok(row(r, "total").cells[1]!.na);
    const naRow = row(r, "misses");
    assert.equal(naRow.group, "확인할 수 없음");
    assert.equal(naRow.cells[0], null);
    assert.match(naRow.cells[1]!.text, /^\(invalid_input\) 검사용/);
  });

  test("기준일이 다른 두 열 → asOfSpan.mixed · versionsMatrix.differs · why '기준일 다름' · 시행본 행", async () => {
    const r = found(await compareScenarios({ scenarios: [sc("A", [gift(600_000_000)]), sc("B", [gift(600_000_000, { giftDate: "2015-06-01" })])] }, deps));
    assert.deepEqual(r.asOfSpan, { min: "2015-06-01", max: D, mixed: true });
    const m = r.versionsMatrix.find((x) => x.law === "상속세 및 증여세법" && x.article === "제26조");
    assert.ok(m, "시행본 행렬에 제26조가 없다");
    assert.deepEqual(m!.byColumn, { A: "2024-01-01", B: "2016-01-01" });
    assert.equal(m!.differs, true);
    assert.equal(m!.why, "기준일 다름");
    const vr = r.rows.find((x) => x.group === "시행본" && x.key.includes("제26조"));
    assert.ok(vr, "시행본 그룹에 제26조 행이 없다");
    assert.match(vr!.label, /기준일 다름/);
    assert.deepEqual(vr!.cells.map((c) => c?.text), ["2024-01-01 시행본", "2016-01-01 시행본"]);
    assert.deepEqual(row(r, "asOf").cells.map((c) => c?.text), [D, "2015-06-01"]);
  });

  test("같은 기준일인데 한 열만 쓴 조문 → differs · why '적용 조문 다름'(없는 열은 null)", async () => {
    const r = found(await compareScenarios({ scenarios: [sc("A", [gift(600_000_000), acq(600_000_000)]), sc("B", [gift(600_000_000)])] }, deps));
    assert.equal(r.asOfSpan.mixed, false);
    const m = r.versionsMatrix.find((x) => x.law === "지방세법" && x.article === "제11조")!;
    assert.deepEqual(m.byColumn, { A: "2025-01-01", B: null });
    assert.equal(m.differs, true);
    assert.equal(m.why, "적용 조문 다름");
    const g = r.versionsMatrix.find((x) => x.article === "제26조")!;
    assert.equal(g.differs, false);
    assert.equal(g.why, undefined);
  });

  test("열 7개 → too_many · 1개 · parts 0개 · 5개 · id 겹침 · 모르는 baseline → invalid_input(예외 없음)", async () => {
    const seven = Array.from({ length: 7 }, (_, i) => sc(`C${i}`, [gift(1)]));
    assert.equal(notAvailable(await compareScenarios({ scenarios: seven }, deps)).reason, "too_many");
    assert.equal(notAvailable(await compareScenarios({ scenarios: [sc("A", [gift(1)])] }, deps)).reason, "invalid_input");
    assert.equal(notAvailable(await compareScenarios({ scenarios: [sc("A", []), sc("B", [gift(1)])] }, deps)).reason, "invalid_input");
    assert.equal(notAvailable(await compareScenarios({ scenarios: [sc("A", [gift(1), gift(1), gift(1), gift(1), gift(1)]), sc("B", [gift(1)])] }, deps)).reason, "invalid_input");
    assert.equal(notAvailable(await compareScenarios({ scenarios: [sc("A", [gift(1)]), sc("A", [gift(1)])] }, deps)).reason, "invalid_input");
    assert.equal(notAvailable(await compareScenarios({ baseline: "Z", scenarios: [sc("A", [gift(1)]), sc("B", [gift(1)])] }, deps)).reason, "invalid_input");
    assert.equal(notAvailable(await compareScenarios({ scenarios: [sc("A", [{ calc: "sum" } as unknown as Part]), sc("B", [gift(1)])] }, deps)).reason, "invalid_input");
    assert.equal(notAvailable(await compareScenarios(undefined as unknown as CompareInput, deps)).reason, "invalid_input");
  });

  test("from이 자기 자신 · 뒤 번호 → cycle / take · into가 part 종류와 안 맞거나 계산기 없는 part에서 가져오면 invalid_input", async () => {
    const link = (part: number, take: "netProceeds" | "payable" | "total" = "netProceeds", into: "value" | "transferPrice" = "value") => ({ part, take, into });
    const self: Scenario = sc("A", [{ ...gift(0), from: link(0) } as Part]);
    assert.equal(notAvailable(await compareScenarios({ scenarios: [self, sc("B", [gift(1)])] }, deps)).reason, "cycle");
    const later: Scenario = sc("A", [{ ...gift(0), from: link(1) } as Part, cgt(100)]);
    assert.equal(notAvailable(await compareScenarios({ scenarios: [later, sc("B", [gift(1)])] }, deps)).reason, "cycle");
    const wrongTake: Scenario = sc("A", [gift(100), { ...gift(0), from: link(0, "netProceeds") } as Part]);
    assert.equal(notAvailable(await compareScenarios({ scenarios: [wrongTake, sc("B", [gift(1)])] }, deps)).reason, "invalid_input");
    const wrongInto: Scenario = sc("A", [cgt(100), { ...gift(0), from: link(0, "netProceeds", "transferPrice") } as Part]);
    assert.equal(notAvailable(await compareScenarios({ scenarios: [wrongInto, sc("B", [gift(1)])] }, deps)).reason, "invalid_input");
    const fromNone: Scenario = sc("A", [{ calc: "none", payer: "heir", tax: "inheritance", note: "없음" }, { ...gift(0), from: link(0, "total") } as Part]);
    assert.equal(notAvailable(await compareScenarios({ scenarios: [fromNone, sc("B", [gift(1)])] }, deps)).reason, "invalid_input");
  });

  test("계산기 없는 세목(none) → 열 합계 null · misses에 '계산기 없음' · 세액 셀 '확인할 수 없음(계산기 없음)' · 한계로 끌어올림", async () => {
    const none: Part = { calc: "none", payer: "heir", tax: "inheritance", note: "상속세 계산기 없음 — 상속공제 · 세율은 계산하지 않는다" };
    const r = found(await compareScenarios({ scenarios: [sc("A", [acq(500_000_000, { cause: "inheritance" }), none]), sc("B", [gift(500_000_000), acq(500_000_000)])] }, deps));
    const [a, b] = r.columns;
    assert.equal(a.total, null);
    assert.equal(a.partial.sum, 20_000_000);
    assert.deepEqual(a.byTax, { acq: 20_000_000 });
    assert.equal(a.misses.length, 1);
    assert.equal(a.misses[0].calc, "none:inheritance");
    assert.match(a.misses[0].message, /계산기 없음/);
    assert.equal(a.parts[1].status, "not_available");
    assert.equal((a.parts[1] as any).reason, "no_calculator");
    assert.equal(b.total, 25_000_000 + 20_000_000);
    const inh = row(r, "tax:inheritance");
    assert.equal(inh.label, "상속세");
    assert.equal(inh.cells[0]!.text, "확인할 수 없음(계산기 없음)");
    assert.deepEqual(inh.cells[0]!.na, { reason: "no_calculator" });
    assert.equal(inh.cells[1], null);
    assert.deepEqual(r.diffs.comparable, ["B"]);
    assert.deepEqual(r.diffs.deltas, {}, "기준 열(A)을 확인할 수 없으면 차이도 없다");
    assert.ok(r.limits.some((l) => l.source === "part" && l.text.includes("상속세 계산기 없음") && l.part?.[0] === "A" && l.part?.[1] === 1));
  });

  test("from 연결: 앞 part의 순수익(양도가액 − 세액 합계) · 합계를 다음 part의 value로 — 앞 part가 확인할 수 없으면 이 part도", async () => {
    const link: Part = { ...gift(0), from: { part: 0, take: "netProceeds", into: "value" } } as Part;
    const r = found(await compareScenarios({ scenarios: [sc("A", [cgt(600_000_000), link]), sc("B", [acq(100_000_000), { ...gift(0), from: { part: 0, take: "total", into: "value" } } as Part])] }, deps));
    const g = partFound(r, 0, 1);
    assert.equal(g.amounts.taxableValue, 600_000_000 - 66_000_000);
    assert.equal(g.amount, (600_000_000 - 66_000_000) / 20);
    assert.ok(g.notes[0].includes("이어받"), g.notes[0]);
    assert.ok((g.steps as any[]).some((s) => s.key === "value" && s.amount === 534_000_000), "계산기에 넘긴 입력이 이어받은 값이어야 한다");
    assert.equal(partFound(r, 1, 1).amounts.taxableValue, 4_000_000);
    const u = found(await compareScenarios({ scenarios: [sc("A", [cgt(600_000_000, { asset: "presale" }), link]), sc("B", [gift(1)])] }, deps));
    assert.equal(u.columns[0].parts[0].status, "not_available");
    assert.equal(u.columns[0].parts[1].status, "not_available");
    assert.equal((u.columns[0].parts[1] as any).reason, "upstream_not_available");
    assert.equal(u.columns[0].total, null);
    assert.equal(u.columns[0].misses.length, 2);
  });

  test("계산기가 예외를 던져도 비교표는 그 part만 확인할 수 없음(reason error)으로 남기고 돈다", async () => {
    const boom = { ...deps, acq: (async () => { throw new Error("검사용 폭발"); }) as typeof calcAcquisitionTax };
    const r = found(await compareScenarios({ scenarios: [sc("A", [gift(1_000), acq(1_000)]), sc("B", [gift(2_000)])] }, boom));
    assert.equal(r.columns[0].parts[1].status, "not_available");
    assert.equal((r.columns[0].parts[1] as any).reason, "error");
    assert.match((r.columns[0].parts[1] as any).message, /검사용 폭발/);
    assert.equal(r.columns[0].total, null);
    assert.equal(r.columns[1].total, 100);
  });

  test("diffs: baseline을 지정하면 그 열 대비 total 차이(숫자만) · 차이 행", async () => {
    const r = found(await compareScenarios({ baseline: "B", scenarios: [sc("A", [gift(600_000_000), acq(600_000_000)]), sc("B", [gift(400_000_000), acq(400_000_000)])] }, deps));
    assert.equal(r.diffs.baseline, "B");
    assert.deepEqual(r.diffs.comparable, ["A", "B"]);
    assert.deepEqual(r.diffs.deltas, { A: 18_000_000 });
    assert.match(r.diffs.caveat, /가족 합계/);
    const d = row(r, "delta");
    assert.equal(d.group, "합계");
    assert.equal(d.cells[0]!.amount, 18_000_000);
    assert.equal(d.cells[0]!.text, "+18,000,000");
    assert.equal(d.cells[1]!.amount, 0);
  });

  test("rows 그룹 순서(기준일 → 주체 → 세액 → 합계 → 세율 → 기한 → 시행본 → 가정 → 확인할 수 없음) · 열마다 셀 하나 · markdown에 시행본 · 가정 · 확인할 수 없음 · 한계", async () => {
    const r = found(await compareScenarios({
      title: "검사용 비교",
      scenarios: [
        sc("A", [gift(600_000_000), acq(600_000_000)], ["증여재산가액 = 시가(검사용 가정)"]),
        sc("B", [cgt(600_000_000, { transferDate: "2022-06-01" }), acq(600_000_000, { cause: "purchase", payer: "acquirer" } as any)]),
        sc("C", [gift(600_000_000, { relation: "none" })]),
      ],
    }, deps));
    const seen = [...new Set(r.rows.map((x) => x.group))];
    assert.deepEqual(seen, GROUPS, "그룹이 빠지거나 순서가 다르다");
    for (const x of r.rows) assert.equal(x.cells.length, r.columns.length, `행 ${x.key}의 셀 수`);
    assert.equal(row(r, "assumptions").cells[0]!.text, "증여재산가액 = 시가(검사용 가정)");
    assert.equal(row(r, "assumptions").cells[1], null);
    assert.ok(r.rows.some((x) => x.group === "시행본" && x.key.includes("제55조제1항")));
    assert.ok(r.rows.some((x) => x.group === "세율" && x.key === "rate:cgt" && x.cells[1]?.text === "기본세율(검사용)"));
    assert.ok(r.rows.some((x) => x.group === "기한" && x.key === "deadline:gift" && x.cells[0]?.text === "2026-02-28"));
    const md = compareMarkdown(r);
    for (const g of GROUPS) assert.ok(md.includes(`| **${g}** |`), `markdown에 ${g} 그룹이 없다`);
    assert.ok(md.includes("# 검사용 비교"));
    assert.ok(md.includes("| A | B | C |"));
    assert.ok(md.includes("증여재산가액 = 시가(검사용 가정)"));
    assert.ok(md.includes("(invalid_input) 검사용"));
    assert.ok(md.includes("## 비교의 한계"));
    assert.ok(md.includes("계산하지 않았다"));
    assert.ok(md.includes("2026-10-11"), "코퍼스 동기화 시각");
  });

  test("meta: syncedAt · now · 계산기 · 비교표 판은 설정 상수", async () => {
    const r = found(await compareScenarios({ scenarios: [sc("A", [gift(1_000)]), sc("B", [gift(2_000)])] }, deps));
    assert.deepEqual(r.meta, { syncedAt: "2026-10-11", calcVersion: CALC_VERSION, compareVersion: COMPARE_VERSION, computedAt: "2026-10-11T00:00:00.000Z" });
  });

  test("결과 JSON · markdown · 프리셋 정의 어디에도 '유리' · '불리'가 없다", async () => {
    const banned = /유리|불리/;
    const r = found(await compareScenarios({
      baseline: "B",
      scenarios: [
        sc("A", [gift(600_000_000), acq(600_000_000)], ["가정 하나"]),
        sc("B", [cgt(600_000_000, { transferDate: "2022-06-01" }), acq(600_000_000)]),
        sc("C", [gift(600_000_000, { relation: "none" }), { calc: "none", payer: "heir", tax: "property_holding", note: "보유세 계산기 없음" }]),
      ],
    }, deps));
    assert.doesNotMatch(JSON.stringify(r), banned);
    assert.doesNotMatch(compareMarkdown(r), banned);
    assert.doesNotMatch(JSON.stringify(PRESETS.map((p) => ({ ...p, build: undefined }))), banned);
    const samples: Record<string, Record<string, unknown>> = {
      "gift-vs-sale": { asOf: D, asset: "house", value: 600_000_000, acquisitionDate: "2015-06-01", acquisitionPrice: 400_000_000, exclusiveArea: 101, doneeHouseCount: 1, debt: 200_000_000 },
      "sell-then-cash-vs-gift-house": { asOf: D, value: 600_000_000, acquisitionDate: "2015-06-01", acquisitionPrice: 400_000_000, exclusiveArea: 101, doneeHouseCount: 1 },
      "inherit-vs-gift": { asOf: D, asset: "house", value: 600_000_000, inheritBase: 500_000_000, exclusiveArea: 101 },
    };
    for (const p of PRESETS) {
      const input = built(buildPreset(p.id, { ...samples[p.id], adjustedArea: false }));
      assert.doesNotMatch(JSON.stringify(input), banned, p.id);
      const rr = found(await compareScenarios(input, deps));
      assert.doesNotMatch(JSON.stringify(rr), banned, p.id);
      assert.doesNotMatch(compareMarkdown(rr), banned, p.id);
      assert.ok(rr.limits.some((l) => l.source === "preset"), `${p.id}: 프리셋 한계가 결과에 붙어야 한다`);
    }
  });
});

describe("프리셋 조립(숫자 · 판단 없음)", () => {
  test("정의: 세 프리셋 · 칸마다 key · label · type · select는 options · 사례 유형 번호", () => {
    assert.deepEqual(PRESETS.map((p) => p.id), ["gift-vs-sale", "sell-then-cash-vs-gift-house", "inherit-vs-gift"]);
    for (const p of PRESETS) {
      assert.ok(p.title && p.summary, p.id);
      assert.ok(p.caseTypes.length && p.caseTypes.every((c) => /^R\d\d$/.test(c)), `${p.id}: caseTypes`);
      const keys = new Set<string>();
      for (const f of p.shared) {
        assert.ok(f.key && f.label && ["number", "date", "select", "check"].includes(f.type), `${p.id}.${f.key}`);
        assert.ok(!keys.has(f.key), `${p.id}: 칸 ${f.key} 겹침`);
        keys.add(f.key);
        if (f.type === "select") assert.ok(f.options && f.options.length >= 2, `${p.id}.${f.key}: options`);
      }
    }
  });

  test("필수 칸이 비면 invalid_input으로 어떤 칸인지 적는다 · 모르는 프리셋 · 숫자 · 날짜 · 선택지 오류", () => {
    const u = buildPreset("nope", {});
    assert.ok("status" in u && u.reason === "invalid_input");
    const e = buildPreset("gift-vs-sale", {});
    assert.ok("status" in e);
    assert.match((e as any).message, /asOf/);
    assert.match((e as any).message, /value/);
    assert.match((e as any).message, /doneeHouseCount/);
    const base = { asOf: D, asset: "land", value: 600_000_000, acquisitionDate: "2015-06-01", acquisitionPrice: 400_000_000, doneeHouseCount: 1 };
    assert.match((buildPreset("gift-vs-sale", { ...base, value: "abc" }) as any).message, /value/);
    assert.match((buildPreset("gift-vs-sale", { ...base, value: -1 }) as any).message, /value/);
    assert.match((buildPreset("gift-vs-sale", { ...base, asOf: "2025-13-01" }) as any).message, /asOf/);
    assert.match((buildPreset("gift-vs-sale", { ...base, asset: "boat" }) as any).message, /asset/);
    assert.match((buildPreset("gift-vs-sale", { ...base, cgtHeavy: "four" }) as any).message, /cgtHeavy/);
    // 조건부 필수: 주택이면 전용면적, 조정대상지역 주택이면 시가표준액
    assert.match((buildPreset("gift-vs-sale", { ...base, asset: "house" }) as any).message, /exclusiveArea/);
    assert.match((buildPreset("gift-vs-sale", { ...base, asset: "house", exclusiveArea: 84, adjustedArea: true }) as any).message, /standardValue/);
    assert.match((buildPreset("inherit-vs-gift", { asOf: D, asset: "house", value: 1, inheritBase: 1 }) as any).message, /exclusiveArea/);
  });

  test("gift-vs-sale: 토지 · 채무 없음 → 증여 · 매매 두 열, 같은 값을 계산기 입력 이름에 맞춰 옮긴다(숫자 문자열 · 'true'도 받는다)", () => {
    const input = built(buildPreset("gift-vs-sale", { asOf: "2025.11.1", asset: "land", value: "600,000,000", acquisitionDate: "2015-06-01", acquisitionPrice: 400_000_000, expenses: 10_000_000, doneeHouseCount: "2", transferorOneHouse: "true", cgtHeavy: "two", residenceYears: 3 }));
    assert.equal(input.presetId, "gift-vs-sale");
    assert.equal(input.baseline, "gift");
    assert.equal(input.shared?.value, 600_000_000);
    assert.equal(input.shared?.asOf, D);
    assert.deepEqual(input.scenarios.map((s) => s.id), ["gift", "sale"]);
    assert.deepEqual(input.scenarios.map((s) => s.parts.map((p) => [p.calc, p.payer])), [[["gift", "donee"], ["acq", "donee"]], [["cgt", "transferor"], ["acq", "acquirer"]]]);
    const [g, ga] = input.scenarios[0].parts as [Extract<Part, { calc: "gift" }>, Extract<Part, { calc: "acq" }>];
    assert.equal(g.input.giftDate, D);
    assert.equal(g.input.value, 600_000_000);
    assert.equal(g.input.relation, "ascendant");
    assert.equal(ga.input.cause, "gift");
    assert.equal(ga.input.property, "land");
    assert.equal(ga.input.donorOneHouse, true);
    assert.equal(ga.input.houseCount, undefined);
    const [c, ca] = input.scenarios[1].parts as [Extract<Part, { calc: "cgt" }>, Extract<Part, { calc: "acq" }>];
    assert.equal(c.input.transferPrice, 600_000_000);
    assert.equal(c.input.acquisitionPrice, 400_000_000);
    assert.equal(c.input.expenses, 10_000_000);
    // 토지에는 1세대1주택 비과세(oneHouse)를 넘기지 않는다 — 1세대 1주택자가 토지를 팔아도 비과세가 아니다(검수 2026-10-11)
    assert.equal(c.input.oneHouse, undefined);
    assert.equal(c.input.heavy, "two");
    assert.equal(c.input.residenceYears, 3);
    assert.equal(ca.input.cause, "purchase");
    assert.equal(ca.input.houseCount, 2);
    assert.ok(input.scenarios.every((s) => (s.assumptions?.length ?? 0) >= 1), "열마다 가정을 적는다");
  });

  test("gift-vs-sale: 채무 > 0이면 부담부증여 열(증여 + 취득세 + 양도 부분은 none)", () => {
    const input = built(buildPreset("gift-vs-sale", { asOf: D, asset: "house", value: 600_000_000, acquisitionDate: "2015-06-01", acquisitionPrice: 400_000_000, exclusiveArea: 101, adjustedArea: false, doneeHouseCount: 1, debt: 200_000_000 }));
    assert.deepEqual(input.scenarios.map((s) => s.id), ["gift", "sale", "onerous-gift"]);
    const parts = input.scenarios[2].parts;
    assert.deepEqual(parts.map((p) => p.calc), ["gift", "acq", "none"]);
    assert.equal((parts[0] as Extract<Part, { calc: "gift" }>).input.debt, 200_000_000);
    const a = (parts[1] as Extract<Part, { calc: "acq" }>).input;
    assert.equal(a.debt, 200_000_000);
    assert.equal(a.houseCount, 1);
    assert.equal(a.exclusiveArea, 101);
    const n = parts[2] as Extract<Part, { calc: "none" }>;
    assert.equal(n.tax, "cgt_onerous_gift");
    assert.equal(n.payer, "transferor");
    assert.match(n.note, /계산하지 않는다/);
    const zero = built(buildPreset("gift-vs-sale", { asOf: D, asset: "house", value: 600_000_000, acquisitionDate: "2015-06-01", acquisitionPrice: 400_000_000, exclusiveArea: 101, adjustedArea: false, doneeHouseCount: 1, debt: 0 }));
    assert.equal(zero.scenarios.length, 2);
  });

  test("sell-then-cash-vs-gift-house: 현금 증여 part가 앞 양도세 part에서 순수익을 이어받는다 / inherit-vs-gift: 상속 열은 취득세 + none", () => {
    const s = built(buildPreset("sell-then-cash-vs-gift-house", { asOf: D, value: 600_000_000, acquisitionDate: "2015-06-01", acquisitionPrice: 400_000_000, exclusiveArea: 101, adjustedArea: false, doneeHouseCount: 1 }));
    assert.deepEqual(s.scenarios.map((x) => x.parts.map((p) => p.calc)), [["cgt", "gift"], ["gift", "acq"]]);
    const linked = s.scenarios[0].parts[1] as Extract<Part, { calc: "gift" }>;
    assert.deepEqual(linked.from, { part: 0, take: "netProceeds", into: "value" });
    assert.equal(linked.payer, "donee");
    assert.equal((s.scenarios[0].parts[0] as Extract<Part, { calc: "cgt" }>).input.asset, "house");
    assert.equal((s.scenarios[1].parts[1] as Extract<Part, { calc: "acq" }>).input.cause, "gift");
    const i = built(buildPreset("inherit-vs-gift", { asOf: D, asset: "house", value: 600_000_000, inheritBase: 500_000_000, exclusiveArea: 101, adjustedArea: false, inheritOneHouse: true }));
    assert.deepEqual(i.scenarios.map((x) => x.id), ["inherit", "gift"]);
    const [ia, inone] = i.scenarios[0].parts as [Extract<Part, { calc: "acq" }>, Extract<Part, { calc: "none" }>];
    assert.equal(ia.input.cause, "inheritance");
    assert.equal(ia.input.value, 500_000_000);
    assert.equal(ia.input.inheritOneHouse, true);
    assert.equal(ia.payer, "heir");
    assert.equal(inone.tax, "inheritance");
    assert.equal(inone.payer, "heir");
    assert.equal((i.scenarios[1].parts[0] as Extract<Part, { calc: "gift" }>).input.value, 600_000_000);
  });
});

describe("프리셋 골든 — 실제 계산기(자료 필요)", () => {
  const shared = { asOf: D, asset: "house", value: 600_000_000, acquisitionDate: "2015-06-01", acquisitionPrice: 400_000_000, exclusiveArea: 101, adjustedArea: false, doneeHouseCount: 1, relation: "ascendant", transferorOneHouse: false, cgtHeavy: "none" };

  test("gift-vs-sale 2025-11-01 주택 6억(취득 2015-06-01 4억 · 101㎡ · 비조정 · 자녀 1주택 · 부모 다주택): 증여세 = 계산기 직접 호출 · 취득세 24,000,000 / 양도세 = 직접 호출 · 취득세 7,800,000 · 열 합계 = part 합", async () => {
    const r = found(await compareScenarios(built(buildPreset("gift-vs-sale", shared))));
    const [a, b] = r.columns;
    const g = (await calcGiftTax({ giftDate: D, value: 600_000_000, relation: "ascendant" })) as GiftFound;
    assert.equal(g.status, "found");
    assert.equal(partFound(r, 0, 0).amount, g.summary.payable);
    assert.equal(partFound(r, 0, 1).amount, 24_000_000);
    assert.equal(a.total, g.summary.payable + 24_000_000);
    assert.deepEqual(a.byPayer, { donee: a.total });
    const c = (await calcCapitalGains({ asset: "house", transferDate: D, acquisitionDate: "2015-06-01", transferPrice: 600_000_000, acquisitionPrice: 400_000_000, oneHouse: false, heavy: "none" })) as CgtFound;
    assert.equal(c.status, "found");
    assert.equal(partFound(r, 1, 0).amount, c.summary.total);
    assert.equal(partFound(r, 1, 1).amount, 7_800_000);
    assert.equal(b.total, c.summary.total + 7_800_000);
    assert.deepEqual(b.byPayer, { transferor: c.summary.total, acquirer: 7_800_000 });
    assert.deepEqual(b.byTax, { cgt: c.summary.total, acq: 7_800_000 });
    assert.deepEqual(r.diffs.comparable, ["gift", "sale"]);
    assert.deepEqual(r.diffs.deltas, { sale: b.total! - a.total! });
    assert.equal(r.asOfSpan.mixed, false);
    assert.equal(r.asOfSpan.min, D);
    // 시행본 · 행 · 한계 · 메타
    assert.ok(partFound(r, 0, 1).versions.some((v) => v.law === "지방세법" && v.article === "제11조" && /^\d{4}-\d{2}-\d{2}$/.test(v.effectiveDate)));
    assert.ok(partFound(r, 1, 0).versions.some((v) => v.law === "소득세법" && v.article === "제55조제1항"));
    assert.match(row(r, "tax:acq").cells[0]!.text, /^24,000,000 · 시행본 \d+$/);
    assert.match(row(r, "tax:acq").cells[1]!.text, /^7,800,000 · 시행본 \d+$/);
    assert.equal(row(r, "tax:cgt").cells[0], null, "증여 열에는 양도세가 없다");
    assert.ok(row(r, "deadline:gift").cells[0]!.text >= "2026-02-28");
    assert.ok(r.limits.some((l) => l.source === "part" && /계산하지 않았다/.test(l.text) && l.part?.[0] === "gift"));
    assert.ok(r.limits.some((l) => l.source === "preset" && /이월과세/.test(l.text)));
    assert.match(r.meta.syncedAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(r.meta.calcVersion, CALC_VERSION);
    assert.ok(r.versionsMatrix.some((m) => m.law === "지방세법" && m.article === "제11조" && m.differs === false));
    assert.ok(r.versionsMatrix.some((m) => m.law === "소득세법" && m.differs && m.why === "적용 조문 다름"));
    const md = compareMarkdown(r);
    assert.ok(md.includes("24,000,000") && md.includes("7,800,000"));
    assert.doesNotMatch(JSON.stringify(r) + md, /유리|불리/);
  });

  test("gift-vs-sale 채무 2억 → 부담부증여 열: 증여세(채무 뺀 과세가액) · 취득세는 계산, 양도 부분은 계산기 없음 → 합계 null · misses에 cgt_onerous_gift", async () => {
    const r = found(await compareScenarios(built(buildPreset("gift-vs-sale", { ...shared, debt: 200_000_000 }))));
    assert.equal(r.columns.length, 3);
    const c = r.columns[2];
    assert.equal(c.id, "onerous-gift");
    const g = (await calcGiftTax({ giftDate: D, value: 600_000_000, debt: 200_000_000, relation: "ascendant" })) as GiftFound;
    assert.equal(partFound(r, 2, 0).amount, g.summary.payable);
    const acqPart = partFound(r, 2, 1);
    assert.ok(acqPart.amount > 0);
    assert.match(acqPart.rateLabel, /유상.*무상|무상.*유상/, "부담부증여는 유상 · 무상 두 부분의 세율");
    assert.equal(c.total, null);
    assert.ok(c.misses.some((m) => m.calc === "none:cgt_onerous_gift" && /계산기 없음/.test(m.message)));
    assert.equal(c.partial.sum, g.summary.payable + acqPart.amount);
    assert.equal(row(r, "tax:cgt").cells[2]!.text, "확인할 수 없음(계산기 없음)");
    assert.deepEqual(r.diffs.comparable, ["gift", "sale"]);
    assert.ok(r.limits.some((l) => l.source === "part" && l.part?.[0] === "onerous-gift" && /안분/.test(l.text)));
  });

  test("inherit-vs-gift: 상속 열은 취득세(5억 1가구 1주택 상속 4,800,000)만 보이고 합계 null · 증여 열은 합계 있음", async () => {
    const r = found(await compareScenarios(built(buildPreset("inherit-vs-gift", { asOf: D, asset: "house", value: 600_000_000, inheritBase: 500_000_000, exclusiveArea: 101, adjustedArea: false, inheritOneHouse: true }))));
    const [a, b] = r.columns;
    assert.equal(partFound(r, 0, 0).amount, 4_800_000);
    assert.equal(a.total, null);
    assert.equal(a.partial.sum, 4_800_000);
    assert.equal(row(r, "tax:inheritance").cells[0]!.text, "확인할 수 없음(계산기 없음)");
    assert.equal(row(r, "tax:inheritance").cells[1], null);
    assert.ok(typeof b.total === "number" && b.total > 24_000_000);
    assert.equal(partFound(r, 1, 1).amount, 24_000_000);
    assert.deepEqual(r.diffs.comparable, ["gift"]);
  });

  test("sell-then-cash-vs-gift-house: 현금 증여 part의 value = 6억 − 양도세 합계(from 연결) · 증여세는 그 값으로 직접 부른 것과 같다", async () => {
    const r = found(await compareScenarios(built(buildPreset("sell-then-cash-vs-gift-house", { asOf: D, value: 600_000_000, acquisitionDate: "2015-06-01", acquisitionPrice: 400_000_000, exclusiveArea: 101, adjustedArea: false, doneeHouseCount: 1, transferorOneHouse: false, cgtHeavy: "none" }))));
    const cgtPart = partFound(r, 0, 0);
    const giftPart = partFound(r, 0, 1);
    const cash = 600_000_000 - cgtPart.amount;
    assert.equal(giftPart.amounts.taxableValue, cash);
    assert.ok((giftPart.steps as any[]).some((s) => s.key === "value" && s.amount === cash));
    const g = (await calcGiftTax({ giftDate: D, value: cash, relation: "ascendant" })) as GiftFound;
    assert.equal(giftPart.amount, g.summary.payable);
    assert.equal(r.columns[0].total, cgtPart.amount + g.summary.payable);
    assert.deepEqual(r.columns[0].byPayer, { transferor: cgtPart.amount, donee: g.summary.payable });
    const house = (await calcGiftTax({ giftDate: D, value: 600_000_000, relation: "ascendant" })) as GiftFound;
    assert.equal(r.columns[1].total, house.summary.payable + 24_000_000);
    assert.ok(giftPart.notes.some((n) => n.includes("이어받")));
  });
});
