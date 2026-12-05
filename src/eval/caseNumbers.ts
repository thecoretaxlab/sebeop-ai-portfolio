// 답변 속 재결례 청구번호 · 판례 사건번호가 실제로 있는지 수집 목록과 대조한다(CLAUDE.md 3: 판례 번호도 검증 대상).
//
// 대조 기준(DATA_DIR):
//   재결례: ttSpecialDecc/index.jsonl 의 청구번호 — 조세심판원 재결례 전체 목록(14만 건)이라 없으면 지어냈을 가능성이 크다.
//   판례:   prec/index.jsonl(법제처 세법 판례 6만) · detc/index.jsonl(헌재) · taxlaw/list/09.jsonl(국세법령정보시스템 판례 5.6만)의
//           사건번호 — 세법 밖 판례는 목록에 없으므로 "목록에 없음"은 단정하지 않는다.
// 번호 표기는 선례 본문 · 목록이 쓰는 모양을 모두 읽는다: "조심 2024서5563" · "조심-2021-중-2852" · "조세심판원 2019지3518",
// "대법원 2013두18438" · "대법원-2022-두-69223" · "91헌바1"(끝 번호 한 자리) · "2023가단5314292"(일곱 자리).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../corpus/paths.ts";

export interface CaseCheck {
  /** 답변에 쓰인 표기 그대로 */
  cited: string;
  /** 정규화한 번호. 예: "조심2024서5563", "2013두18438" */
  key: string;
  kind: "재결례" | "판례";
  /**
   * found:     수집 목록에 있다
   * not_found: 재결례 전체 목록에 없다 — 지어낸 번호일 가능성이 크다
   * not_listed: 판례 목록에 없다 — 세법 밖 판례이거나 목록 누락일 수 있어 단정하지 않는다
   */
  status: "found" | "not_found" | "not_listed";
  /** 목록에 있으면 그 건의 결정일 · 제목 */
  date?: string;
  title?: string;
}

const compactKey = (s: string) => s.replace(/[\s\-·.]/g, "");

/**
 * "대법원-2025-두-34754" · "2013두18438" · "대법원 2013. 1. 16. 선고 2013두18438" → "2013두18438".
 * 목록 번호 끝의 "(2023.11.30.)"(선고일)은 떼고, 끝 번호는 한 자리("73누5") ~ 일곱 자리("2023가단5314292")까지 본다.
 */
export function normalizeCourtNo(s: string): string | undefined {
  const m = compactKey(s.replace(/\s*\([^()]*\)\s*$/, "")).match(/(\d{2,4})([가-힣]{1,3})(\d{1,7})$/);
  return m ? `${m[1]}${m[2]}${m[3]}` : undefined;
}

/** 심판원 이름으로 쓴 접두. 2008년 국세심판원이 조세심판원으로 바뀌었다. "심판원"만 쓰면 연도로 가른다. */
const TRIBUNAL_PREFIX: Record<string, string> = { 조세심판원: "조심", 국세심판원: "국심", 국세심판소: "국심" };

/** "조심 2024서5563" · "조심2024서5563" · "국심1991서2156" · "조심-2021-중-2852" · "조세심판원 2019지3518" → "조심2024서5563" 꼴 */
export function normalizeTribunalNo(s: string): string | undefined {
  const m = compactKey(s).match(/^(조심|국심|조세심판원|국세심판원|국세심판소|심판원)(\d{4})([가-힣]{1,2})(\d{2,5})$/);
  if (!m) return undefined;
  const prefix = m[1] === "심판원" ? (Number(m[2]) <= 2007 ? "국심" : "조심") : (TRIBUNAL_PREFIX[m[1]] ?? m[1]);
  return `${prefix}${m[2]}${m[3]}${Number(m[4])}`;
}

/**
 * 청구번호로 찾을 열쇠들. 2008년 개편 때 걸친 사건(2006~2008년 청구)은 목록에는 "조심 2007서3533"인데 인용은 "국심"으로
 * (또는 그 반대로) 적힌다 — 그 해들만 다른 접두로도 찾는다. 다른 해는 접두가 다르면 다른 사건일 수 있어 바꾸지 않는다.
 */
export function tribunalKeys(key: string): string[] {
  const m = key.match(/^(조심|국심)(\d{4})(.+)$/);
  if (!m || Number(m[2]) < 2006 || Number(m[2]) > 2008) return [key];
  return [key, `${m[1] === "조심" ? "국심" : "조심"}${m[2]}${m[3]}`];
}

/**
 * 국세청 심사례(심사청구 · 이의신청 · 과세적부 · 감사원 심사) 번호 → 비교 열쇠 "종류|기관 · 세목|연도|번호".
 * 목록 표기가 제각각이다: "심사-양도-2025-0012" · "심사양도2014-0164" · "심사 양도 2014-0164" · "부산청이의2007-0209" ·
 * "이의-2024-부산청-0020" · "감사원-2012-감심-147" — 종류 낱말과 나머지 이름, 연도, 끝 번호만 뽑아 순서 · 줄표 · 0 채움을 없앤다.
 * 종류 낱말(심사 · 이의 · 적부 · 감심)과 "연도-번호"가 없으면 심사례 번호가 아니다(undefined).
 */
export function normalizeDcsNo(s: string): string | undefined {
  const t = (s ?? "").trim();
  if (!/^[가-힣\d\s-]+$/.test(t) || !/\d$/.test(t)) return undefined;
  const hangul = (t.match(/[가-힣]+/g) ?? []).join("");
  const nums = t.match(/\d+/g) ?? [];
  const kind = hangul.match(/심사|이의|적부|감심/)?.[0];
  if (!kind || nums.length < 2 || nums.length > 3) return undefined;
  // 심사청구는 모두 국세청 것이라 "국세청 심사부가…"의 "국세청"은 뗀다(과세적부 "적부-국세청"은 기관 이름이라 둔다)
  const rest = kind === "심사" ? hangul.replace(kind, "").replace(/^국세청/, "") : hangul.replace(kind, "");
  const [y, n, sub] = nums as [string, string, string?];
  const year = y.length === 4 && /^(19|20)/.test(y) ? y : y.length === 2 ? `${Number(y) >= 50 ? "19" : "20"}${y}` : undefined;
  if (!year || rest.length > 8 || n.length > 5) return undefined;
  return `${kind}|${rest}|${year}|${Number(n)}${sub ? `-${Number(sub)}` : ""}`;
}

interface Lists {
  tribunal: Map<string, { date: string; title: string }>;
  court: Map<string, { date: string; title: string }>;
}

let lists: Lists | undefined;

/** 목록이 늘어난 뒤 새로 읽게 한다(검색 서버의 매일 갱신). */
export function resetCaseLists(): void {
  lists = undefined;
}

/** 수집이 도중에 끊겨 잘린 줄은 건너뛴다(예외로 서버 · 평가를 죽이지 않는다). */
function readLines(file: string): any[] {
  if (!existsSync(file)) return [];
  const out: any[] = [];
  for (const l of readFileSync(file, "utf8").split("\n")) {
    if (!l) continue;
    try {
      out.push(JSON.parse(l));
    } catch {
      // 끊긴 줄
    }
  }
  return out;
}

function loadLists(): Lists {
  if (lists) return lists;
  const tribunal = new Map<string, { date: string; title: string }>();
  for (const o of readLines(path.join(DATA_DIR, "ttSpecialDecc", "index.jsonl"))) {
    const key = normalizeTribunalNo(String(o.item?.청구번호 ?? ""));
    if (key && !tribunal.has(key)) tribunal.set(key, { date: o.date ?? "", title: o.title ?? "" });
  }
  const court = new Map<string, { date: string; title: string }>();
  const addCourt = (no: string, date: string, title: string) => {
    const key = normalizeCourtNo(no);
    if (key && !court.has(key)) court.set(key, { date, title });
  };
  for (const o of readLines(path.join(DATA_DIR, "prec", "index.jsonl"))) addCourt(String(o.item?.사건번호 ?? ""), o.date ?? "", o.title ?? "");
  // 검색 모드 번호 찾기(findByCaseNo)가 보는 목록과 같게: 헌재 결정례, 법제처 목록에 없는 국세법령정보시스템 판례
  for (const o of readLines(path.join(DATA_DIR, "detc", "index.jsonl"))) addCourt(String(o.item?.사건번호 ?? ""), o.date ?? "", o.title ?? "");
  for (const o of readLines(path.join(DATA_DIR, "taxlaw", "list", "09.jsonl"))) {
    const d = String(o.date ?? "");
    addCourt(String(o.no ?? ""), d.length === 8 ? `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6)}` : d, o.title ?? "");
  }
  lists = { tribunal, court };
  return lists;
}

// 접두 뒤 줄표는 국세법령정보시스템 표기("조심-2021-중-2852")
const TRIBUNAL = /(조심|국심|조세심판원|국세심판원|국세심판소|심판원)\s*-?\s*(\d{4})\s*-?\s*([가-힣]{1,2})\s*-?\s*(\d{2,5})/g;
/**
 * 판례 사건부호: 두 · 누 · 구합 · 구단 · 구 · 다 · 도 · 재두 · 헌바 · 헌마 · 헌가 …(받아 둔 판례 목록에 30건 넘게 나오는 부호).
 * 긴 부호를 앞에(구합 · 구단 → 구). 예규 새 번호의 부서 칸(부동산 · 법인 · 원천 …)과 겹치는 것이 없다(목록 확인 2026-10-05).
 */
export const COURT_SIGNS = "두|누|구합|구단|구|다카|다|도|재두|재누|재구합|재구단|재나|재다|헌바|헌마|헌가|헌아|헌라|헌사|나|가합|가단|가소|노|고합|고단|마";
// 줄표 표기("2022-두-69223")도. 앞에 법원 이름을 붙여 쓴 "대법원2026두30931"(목록에 2천 건)도.
// 끝 번호 한 자리("73누5" · "91헌바1")는 부호에 붙여 쓴 것만 — 띄어 쓴 "도 1"은 사건번호가 아니다.
const COURT = new RegExp(
  `(?:(?<![\\d가-힣])|(?<=법원|고법|지법|행법|지원))(\\d{2,4})\\s*-?\\s*(${COURT_SIGNS})\\s*-?\\s*(\\d{2,7}|(?<=[가-힣])\\d)(?!\\d)`,
  "g",
);

export function extractCaseNumbers(text: string): { cited: string; key: string; kind: CaseCheck["kind"] }[] {
  const out: { cited: string; key: string; kind: CaseCheck["kind"] }[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(TRIBUNAL)) {
    const key = normalizeTribunalNo(m[0]);
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push({ cited: m[0], key, kind: "재결례" });
    }
  }
  // 재결례 번호 안의 숫자("2024서5563")를 판례로 다시 잡지 않도록 재결례 부분을 지우고 찾는다.
  const rest = text.replace(TRIBUNAL, " ");
  for (const m of rest.matchAll(COURT)) {
    // 연도가 1950~2099이거나 두 자리(옛 사건번호 "88누1234")인 것만 사건번호로 본다.
    const y = m[1];
    if (y.length === 4 && (Number(y) < 1950 || Number(y) > 2099)) continue;
    if (y.length === 3) continue;
    const key = `${y}${m[2]}${m[3]}`;
    // "조심 2025구2083"을 뒤에서 "2025구2083"만 다시 적은 경우는 같은 재결례다(구 · 서 · 중 등은 심판원 지역 부호).
    if ([...seen].some((k) => /^(조심|국심)/.test(k) && k.endsWith(`${y}${m[2]}${Number(m[3])}`))) continue;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ cited: m[0], key, kind: "판례" });
    }
  }
  return out;
}

export function checkCaseNumbers(text: string): CaseCheck[] {
  const { tribunal, court } = loadLists();
  return extractCaseNumbers(text).map((c) => {
    const hit = c.kind === "재결례" ? tribunalKeys(c.key).map((k) => tribunal.get(k)).find(Boolean) : court.get(c.key);
    if (hit) return { ...c, status: "found", date: hit.date, title: hit.title };
    return { ...c, status: c.kind === "재결례" ? "not_found" : "not_listed" };
  });
}
