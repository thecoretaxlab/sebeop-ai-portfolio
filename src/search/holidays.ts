// 공휴일 계산 — 세무 기한 순연(국세기본법 제5조)에 쓴다.
//
// 근거(2026-09-29 법제처 현행본으로 확인):
//   「관공서의 공휴일에 관한 규정」 제2조(공휴일) · 제3조(대체공휴일), 2026.4.30 개정(노동절 추가, 국경일 전체 = 제헌절 포함)
//   「국세기본법」 제5조: 기한이 토요일 · 일요일, 「공휴일에 관한 법률」에 따른 공휴일 · 대체공휴일, 노동절이면 그다음 날
// 음력 명절은 한국 음력(dangi) 달력으로 계산한다. chinese는 2023년 부처님오신날 · 2027년 설날 등이 하루 다르다.
// 한국천문연구원 월력요항과 회귀 검사로 대조한다. 과거에는 당시 공휴일·대체휴일 규칙을 적용한다.
// 선거일 · 임시공휴일은 data/holidays-extra.json에 공고를 확인해 적는다.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { normalizeDate } from "../corpus/corpus.ts";

const EXTRA_FILE = path.resolve(import.meta.dirname, "..", "..", "data", "holidays-extra.json");

/** 규정 제2조 호 번호 — 대체공휴일 요건이 호마다 다르다 */
type Kind = "국경일" | "신정" | "설" | "부처님오신날" | "노동절" | "어린이날" | "현충일" | "추석" | "기독탄신일" | "선거일" | "임시";

interface Base {
  date: string;
  name: string;
  kind: Kind;
}

const lunarFmt = new Intl.DateTimeFormat("ko-KR-u-ca-dangi", { month: "numeric", day: "numeric", timeZone: "Asia/Seoul" });

function lunar(d: Date): { month: number; leap: boolean; day: number } {
  const p = lunarFmt.formatToParts(d);
  const m = p.find((x) => x.type === "month")!.value;
  return { month: Number(m.replace(/\D/g, "")), leap: m.includes("윤"), day: Number(p.find((x) => x.type === "day")!.value) };
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const addDays = (s: string, n: number) => iso(new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000));
const weekday = (s: string) => new Date(`${s}T00:00:00Z`).getUTCDay(); // 0 일 ~ 6 토

export interface ExtraDay {
  /** YYYY-MM-DD */
  date: string;
  name: string;
  kind: "선거일" | "임시";
}

/**
 * 사람이 손으로 고치는 임시공휴일 파일을 읽는다. 쉼표 하나가 틀려도 예외로 세무일정 전체를 죽이지 않고(CLAUDE.md 8),
 * 읽은 만큼과 읽지 못한 이유를 함께 돌려준다 — 호출 쪽(deadlines)이 "순연을 확인할 수 없음"으로 밝힌다.
 * 날짜는 YYYY-MM-DD 그대로여야 한다("2026-6-3"은 startsWith 비교에서 빠져 조용히 무시되므로 오류로 알린다).
 */
export function loadExtras(file: string): { days: ExtraDay[]; error?: string } {
  if (!existsSync(file)) return { days: [] };
  let raw: any;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    return { days: [], error: `${path.basename(file)} JSON 해석 실패 — ${(e as Error).message}` };
  }
  const list: unknown[] = Array.isArray(raw?.days) ? raw.days : [];
  const days: ExtraDay[] = [];
  const bad: string[] = [];
  for (const x of list) {
    const o = (x ?? {}) as { date?: unknown; name?: unknown; kind?: unknown };
    const ok = typeof o.date === "string" && normalizeDate(o.date) === o.date && typeof o.name === "string";
    if (!ok) {
      bad.push(JSON.stringify(x));
      continue;
    }
    days.push({ date: o.date as string, name: o.name as string, kind: o.kind === "선거일" ? "선거일" : "임시" });
  }
  return { days, ...(bad.length && { error: `${path.basename(file)}에서 날짜(YYYY-MM-DD) · 이름이 맞지 않는 항목 ${bad.length}개를 뺌 — ${bad.join(", ")}` }) };
}

let extrasLoaded: { days: ExtraDay[]; error?: string } | undefined;
const extrasAll = () => (extrasLoaded ??= loadExtras(EXTRA_FILE));

/** 임시공휴일 파일을 온전히 읽지 못했으면 그 이유. 세무일정이 "순연을 확인할 수 없음"으로 밝히는 데 쓴다. */
export function extrasProblem(): string | undefined {
  return extrasAll().error;
}

function extras(year: number): Base[] {
  return extrasAll()
    .days.filter((x) => x.date.startsWith(`${year}-`))
    .map((x) => ({ date: x.date, name: x.name, kind: x.kind }));
}

function baseHolidays(year: number): Base[] {
  const out: Base[] = [
    { date: `${year}-01-01`, name: "1월 1일", kind: "신정" },
    { date: `${year}-03-01`, name: "삼일절", kind: "국경일" },
    { date: `${year}-05-01`, name: "노동절", kind: "노동절" },
    { date: `${year}-05-05`, name: "어린이날", kind: "어린이날" },
    { date: `${year}-06-06`, name: "현충일", kind: "현충일" },
    ...(year < 2008 || year >= 2026 ? [{ date: `${year}-07-17`, name: "제헌절", kind: "국경일" as const }] : []),
    { date: `${year}-08-15`, name: "광복절", kind: "국경일" },
    { date: `${year}-10-03`, name: "개천절", kind: "국경일" },
    ...(year >= 2013 ? [{ date: `${year}-10-09`, name: "한글날", kind: "국경일" as const }] : []),
    { date: `${year}-12-25`, name: "기독탄신일", kind: "기독탄신일" },
  ];
  for (let t = utc(year, 1, 1).getTime(); t < utc(year + 1, 1, 1).getTime(); t += 86_400_000) {
    const d = new Date(t);
    const l = lunar(d);
    if (l.leap) continue;
    const s = iso(d);
    if (l.month === 1 && l.day === 1) {
      out.push({ date: addDays(s, -1), name: "설날 전날", kind: "설" }, { date: s, name: "설날", kind: "설" }, { date: addDays(s, 1), name: "설날 다음 날", kind: "설" });
    }
    if (l.month === 4 && l.day === 8) out.push({ date: s, name: "부처님 오신 날", kind: "부처님오신날" });
    if (l.month === 8 && l.day === 15) {
      out.push({ date: addDays(s, -1), name: "추석 전날", kind: "추석" }, { date: s, name: "추석", kind: "추석" }, { date: addDays(s, 1), name: "추석 다음 날", kind: "추석" });
    }
  }
  return [...out, ...extras(year)].filter((x) => x.date.startsWith(`${year}-`));
}

/** 제3조 ① 1호: 토 · 일과 겹치면 대체 / 2호: 설 · 추석은 일요일과 겹칠 때만 / 3호: 평일에 다른 공휴일과 겹치면 대체 */
const SAT_SUN: Kind[] = ["국경일", "부처님오신날", "노동절", "어린이날", "기독탄신일"];
const SUN_ONLY: Kind[] = ["설", "추석"];
const OVERLAP: Kind[] = ["국경일", "설", "부처님오신날", "노동절", "어린이날", "추석", "기독탄신일"];

// 개정 시행 전의 휴일에 새 대체공휴일 규칙을 소급하지 않는다.
// 2013.11.5 설·추석·어린이날 / 2021.8.4 공휴일인 국경일 /
// 2023.5.4 부처님오신날·기독탄신일 / 2026.4.30 노동절.
function substituteApplies(b: Base): boolean {
  if (["설", "추석", "어린이날"].includes(b.kind)) return b.date >= "2013-11-05";
  if (b.kind === "국경일") return b.date >= "2021-08-04";
  if (["부처님오신날", "기독탄신일"].includes(b.kind)) return b.date >= "2023-05-04";
  return b.kind === "노동절" && b.date >= "2026-04-30";
}

const cache = new Map<number, Map<string, string>>();

/** 그해 공휴일(일요일 제외) · 대체공휴일: 날짜 → 이름 */
export function holidays(year: number): Map<string, string> {
  const hit = cache.get(year);
  if (hit) return hit;
  const base = baseHolidays(year);
  const map = new Map<string, string>();
  for (const b of base) map.set(b.date, map.has(b.date) ? `${map.get(b.date)} · ${b.name}` : b.name);

  const byDate = new Map<string, Base[]>();
  for (const b of base) byDate.set(b.date, [...(byDate.get(b.date) ?? []), b]);

  const needs: Base[] = [];
  for (const [date, list] of [...byDate].sort(([a], [b]) => a.localeCompare(b))) {
    const wd = weekday(date);
    const sat = wd === 6;
    const sun = wd === 0;
    const eligible = list.filter((b) => substituteApplies(b) && ((SAT_SUN.includes(b.kind) && (sat || sun)) || (SUN_ONLY.includes(b.kind) && sun)));
    needs.push(...eligible);
    if (!sat && !sun && list.length > 1) {
      // 평일에 공휴일이 겹치면: 대체 대상 호끼리만 겹쳤으면 하나는 그날 쉬므로 (수 - 1)개,
      // 대체 대상이 아닌 공휴일(1월 1일 · 현충일 · 선거일)과 겹쳤으면 대상 호 전부
      const over = list.filter((b) => substituteApplies(b) && OVERLAP.includes(b.kind));
      const onlyEligible = over.length === list.length;
      needs.push(...(onlyEligible ? over.slice(1) : over));
    }
  }
  // 다음의 첫 번째 비공휴일(일요일 · 공휴일 아님), 토요일이면 그다음(③), 이미 대체공휴일이면 그다음(②)
  for (const b of needs) {
    let d = addDays(b.date, 1);
    while (weekday(d) === 0 || weekday(d) === 6 || map.has(d)) d = addDays(d, 1);
    map.set(d, `대체공휴일(${b.name})`);
  }
  cache.set(year, map);
  return map;
}

/** 국세기본법 제5조의 "기한 특례일"인가: 토 · 일 · 공휴일 · 대체공휴일 · 노동절 */
export function isNonBusinessDay(date: string): { off: boolean; why?: string } {
  const wd = weekday(date);
  if (wd === 6) return { off: true, why: "토요일" };
  if (wd === 0) return { off: true, why: "일요일" };
  const h = holidays(Number(date.slice(0, 4))).get(date);
  return h ? { off: true, why: h } : { off: false };
}

/** 기한이 쉬는 날이면 그다음 날(국세기본법 제5조) */
export function nextBusinessDay(date: string): { date: string; skipped: string[] } {
  const skipped: string[] = [];
  let d = date;
  for (let r = isNonBusinessDay(d); r.off; r = isNonBusinessDay(d)) {
    skipped.push(`${d} ${r.why}`);
    d = addDays(d, 1);
  }
  return { date: d, skipped };
}
