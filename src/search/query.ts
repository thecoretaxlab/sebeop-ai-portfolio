// 검색 모드 검색어 해석: 검색창 하나에 친 말을 조문 조회 · 법령 목차 · 사건번호 · 키워드 검색으로 나눈다.
//
// 결정적 코드다(LLM 없음). 법령명인지 아닌지만 isLaw로 물어본다(테스트 · 서버가 resolveLaw를 넘긴다).
// 기준일(CLAUDE.md 2): 날짜가 없으면 오늘로 보되 asOfFrom="today"로 남겨 화면이 가정임을 밝히게 한다.
// 연도만 있으면 그해 12월 31일(과세기간 종료일) 시행본이다.
import { formatRef, normalizeDate, parseRef } from "../corpus/corpus.ts";
import { COURT_SIGNS, extractCaseNumbers, normalizeDcsNo } from "../eval/caseNumbers.ts";

export type SearchSource = "ttSpecialDecc" | "prec" | "ntsCgmExpc" | "ntsDcs" | "expc" | "detc" | "admrul" | "bsc" | "exe";

/** input: 검색어에 날짜를 적었다 / year: 연도만 적어 그해 말로 봤다 / today: 날짜가 없어 오늘로 봤다 */
export type AsOfFrom = "input" | "year" | "today";

export type ParsedQuery =
  | { kind: "empty" }
  | {
      kind: "article";
      /** 입력한 법령명 그대로(약칭 · 옛 명칭 포함). 해석은 조회 단계가 한다. */
      law: string;
      /** 정규화한 조문. 예: "제97조의2", "제154조제1항" */
      article: string;
      asOf: string;
      asOfFrom: AsOfFrom;
      /** 화면에서 앞에 보일 부분 */
      focus: "text" | "addenda" | "rulings" | "bsc";
      sources?: SearchSource[];
    }
  | { kind: "law"; law: string; asOf: string; asOfFrom: AsOfFrom }
  | {
      kind: "case";
      cases: {
        key: string;
        kind: "재결례" | "판례" | "예규" | "심사례";
        /** 예규 · 심사례 번호와 함께 적은 날짜 YYYYMMDD(옛 예규 번호는 같은 번호가 여럿) */
        date?: string;
      }[];
    }
  | { kind: "keyword"; terms: string; sources?: SearchSource[]; since?: string; until?: string };

export interface ParseOptions {
  /** 오늘 YYYY-MM-DD */
  today: string;
  /** 법령명 · 약칭 · 옛 명칭이면 true */
  isLaw: (name: string) => boolean;
  /**
   * 받아 둔 예규 번호인지(옛 번호 "소득세과-3054" · 부서를 뺀 새 번호 "서면-2016-5479"를 키워드와 구별할 때,
   * 부서 이름에 "심사"가 든 새 번호를 심사례 번호와 구별할 때). 없으면 그런 번호는 알아보지 않는다.
   */
  isRuling?: (key: string) => boolean;
}

// ── 종류 낱말 ─────────────────────────────────────────────────────

const SOURCE_WORDS: [RegExp, SearchSource][] = [
  [/^(재결례|심판례|재결|심판결정|결정례)$/, "ttSpecialDecc"],
  [/^(판례|판결)$/, "prec"],
  [/^(예규|해석|질의회신|유권해석)$/, "ntsCgmExpc"],
  [/^(해석례|법령해석례|법제처해석)$/, "expc"],
  [/^(헌재|헌법재판소|헌재결정|헌재결정례|위헌)$/, "detc"],
  [/^(행정규칙|고시|훈령)$/, "admrul"],
  [/^(통칙|기본통칙)$/, "bsc"],
  // 국세청 심사례(심사청구 · 이의신청 · 과세적부 결정). "이의신청" · "심사청구"는 제도 자체를 찾는 검색이 많아 종류 낱말로 쓰지 않는다.
  [/^(심사례|심사결정|심사결정례)$/, "ntsDcs"],
  [/^(집행기준|세법집행기준)$/, "exe"],
];

/**
 * 검색어에서 종류 낱말 · "부칙" · "현행"을 낱말 단위로 떼어낸다(parseQuery 2단계). 날짜는 rest에 남긴다.
 * 질문 모드 자료 검색도 이 함수로 떼어 검색 모드와 같은 규칙을 쓴다.
 */
export function stripKindWords(input: string): { rest: string; sources: SearchSource[]; kindWords: string[]; addenda: boolean; current: boolean } {
  const sources: SearchSource[] = [];
  const kindWords: string[] = [];
  let addenda = false;
  let current = false;
  const kept: string[] = [];
  for (const w of (input ?? "").replace(/\s+/g, " ").trim().split(" ")) {
    const src = SOURCE_WORDS.find(([re]) => re.test(w))?.[1];
    if (src) {
      if (!sources.includes(src)) sources.push(src);
      kindWords.push(w);
    } else if (w === "부칙") addenda = true;
    else if (w === "현행") current = true;
    else if (w) kept.push(w);
  }
  return { rest: kept.join(" "), sources, kindWords, addenda, current };
}

// ── 날짜 ─────────────────────────────────────────────────────────

interface DateHit {
  asOf: string;
  from: "input" | "year";
  year?: string;
}

/** 검색어에서 날짜 하나를 찾아 떼어낸다. 없으면 undefined. */
function takeDate(s: string): { rest: string; date: DateHit } | undefined {
  const full: RegExp[] = [
    /(?<!\d)(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일?/, // 2024년 1월 1일
    /(?<!\d)(\d{4})[.\-/]\s*(\d{1,2})[.\-/]\s*(\d{1,2})\.?(?!\d)/, // 2021.6.1 · 2021-06-01 · 2019.12.31.
    /(?<![\d가-힣])(\d{4})(\d{2})(\d{2})(?!\d)/, // 20230101
  ];
  for (const re of full) {
    const m = s.match(re);
    if (!m) continue;
    const asOf = normalizeDate(`${m[1]}-${m[2]}-${m[3]}`);
    if (!asOf) continue;
    return { rest: s.replace(m[0], " "), date: { asOf, from: "input" } };
  }
  // 연도: "2022년", "2022년 귀속", 또는 따로 떨어진 1900~2099
  const y = s.match(/(?<![\d가-힣])((?:19|20)\d{2})(?:\s*년)?(?:\s*귀속)?(?![\d가-힣])/);
  if (y) return { rest: s.replace(y[0], " "), date: { asOf: `${y[1]}-12-31`, from: "year", year: y[1] } };
  return undefined;
}

// ── 조문 ─────────────────────────────────────────────────────────

// 법령명 뒤의 조문 표기: 제97조의2 · 97의2 · 45조 3항 · 154① · 제89조제1항제3호의2 · 45
// 뒤에 한글이 바로 붙으면("1세대", "10년") 조문이 아니다.
const ARTICLE = /(제?\s*\d+\s*조?(?:\s*의\s*\d+)?(?:\s*제?\s*\d+\s*항|\s*[①-⑳㉑-㉟㊱-㊿])?(?:\s*제?\s*\d+\s*호(?:\s*의\s*\d+)?)?)(?=\s|$)/u;

function canonicalArticle(token: string): string | undefined {
  const ref = parseRef(token);
  if (!ref) return undefined;
  return formatRef(ref) + (ref.paragraph !== undefined ? `제${ref.paragraph}항` : "") + (ref.item ? `제${ref.item}호` : "");
}

// ── 사건번호 · 예규 번호 ──────────────────────────────────────────
// 선례 본문 · 국세법령정보시스템 목록이 쓰는 표기를 그대로 넣어도 번호로 읽는다(평가 15번 비교 작업: 본문 속 인용의 대부분이
// 뒤에 붙은 날짜 · 법원명 · 줄표 표기 때문에 키워드로 빠졌다). 번호 말고 다른 낱말이 남으면 번호로 보지 않는다.

type CaseRef = Extract<ParsedQuery, { kind: "case" }>["cases"][number];

// 번호 뒤에 붙여 쓴 날짜: ", 2023.3.8." · " (2023.03.08.)" · "(2023.3.8" · ", 2023.3.8.)" · " 2023. 3. 8." · " 2023년 3월 8일" · " (2000-04-22)"
const DATE_TAIL = /[\s,(]+(\d{4})\s?[.\-/년]\s?(\d{1,2})\s?[.\-/월]\s?(\d{1,2})\s?[.일]?\s?\)?$/;
// 사건번호 앞뒤의 선고일 · 결정일
const DATE_ANY = /(?<!\d)\d{4}\s?[.\-/년]\s?\d{1,2}\s?[.\-/월]\s?\d{1,2}(?!\d)\s?[.일]?/g;
// 법원 · 심판원 이름 전체(지원 이름 · "(창원)" 같은 원외재판부 포함). 일부만 지우면 "서울행정법원"의 "서울"이 남는다.
const COURT_NAME = /헌법재판소|헌재|[가-힣]{1,8}(?:법원|고법|지법|행법)(?:\s?\([가-힣]{1,4}\))?(?:\s?[가-힣]{1,6}지원)?|[가-힣]{1,4}지원|조세심판원|국세심판원|국세심판소|심판원|조심|국심/g;
const IS_COURT_NAME = new RegExp(`^(?:${COURT_NAME.source})$`);
// 사건번호와 같이 쓰는 말(낱말 단위로만 — "등기"의 "등"은 지우지 않는다)
const CASE_WORDS = new Set(["선고", "판결", "결정", "전원합의체", "전합", "참조", "등", "병합"]);
// 예규 새 번호 "서면-2022-부동산-1930" · 부서를 뺀 새 번호 "서면-2016-5479" · 옛 번호 "소득세과-3054" · "소득46011-485" · "소득세과 - 3054"
// · 가지 번호 "부가46015-3864-1" · 소수점 분류 번호 "재소비1265.3-1416"
const RULING_NEW = /^([가-힣]{1,6})-\d{4}-[가-힣A-Za-z0-9]{1,12}-\d{1,6}$/;
const RULING_SHORT = /^[가-힣]{1,6}-\d{4}-\d{1,6}$/;
const RULING_OLD = /^([가-힣]+(?: ?\d+(?:\.\d{1,2})?[가-힣]*)?) ?- ?(\d{1,6}(?:-\d{1,2})?)$/;
// 옛 번호 앞에 붙은 기관명 "기획재정부 재산세제과-720" — 목록은 기관명을 뗀 번호로도 찾는다(documents.ts agencyNoKeys). 같은 번호가 해마다 있으니 날짜를 같이 적는 것이 좋다
const AGENCY_HEAD = /^(?:기획재정부|재정경제부|재경부|재무부|국세청|행정안전부|행안부|행정자치부|내무부)\s+/;
// 국세법령정보시스템식 판례 번호 "법원-연도-부호-번호". 법원 칸은 "광주고등법원전주부" · "전주부" · "서울고등" · "(창원)" 등 제각각이라
// 셋째 칸이 사건부호인지로 가른다(예규 새 번호의 부서 칸과 겹치는 부호가 없다). 드문 부호 루(가사) · 아(행정 신청)도.
// 심판원 접두("조심-2021-구-6096")는 뺀다 — 재결례 지역 부호(구 · 중 · 서 …)가 사건부호와 글자가 같다.
const DASHED_COURT = new RegExp(`^(?!(?:조심|국심|조세심판원|국세심판원|국세심판소|심판원)-)[가-힣()（）△\\s]{1,20}-(\\d{2,4})-(${COURT_SIGNS}|루|아)-(\\d{1,7})$`);

/** 끝에 붙은 날짜를 떼어 YYYYMMDD로. 없는 날짜(2월 30일)는 날짜로 보지 않는다(번호로도 읽히지 않는다). */
function splitDateTail(s: string): { core: string; date?: string } {
  const m = s.match(DATE_TAIL);
  const d = m && normalizeDate(`${m[1]}-${m[2]}-${m[3]}`);
  return m && d ? { core: s.slice(0, m.index).trim(), date: d.replaceAll("-", "") } : { core: s };
}

function parseCaseRef(s: string, opts: ParseOptions): ParsedQuery | undefined {
  const one = (ref: CaseRef): ParsedQuery => ({ kind: "case", cases: [ref] });
  const { core, date } = splitDateTail(s);
  const dated = date ? { date } : {};
  // 목록 표기 그대로 붙여 넣은 "새 번호[옛 번호]"는 앞의 새 번호로 연다(목록은 두 표기 모두로 찾을 수 있다)
  const no = core.replace(/\s?\[[^\]]*\]$/, "");
  const dashed = no.match(DASHED_COURT);
  if (dashed) return one({ key: `${dashed[1]}${dashed[2]}${dashed[3]}`, kind: "판례" });
  // 예규 새 번호. 같은 모양의 "대법원-2022-두-69223" · "조심-2021-중-2852"(국세법령정보시스템 표기)는 사건번호로,
  // "심사-양도-2025-0012"처럼 심사례 번호 모양인데 예규 목록에 없는 것은 심사례로 아래에서 읽는다.
  const ruling = no.match(RULING_NEW);
  if (ruling && !IS_COURT_NAME.test(ruling[1]) && (!normalizeDcsNo(no) || opts.isRuling?.(no))) return one({ key: no, kind: "예규", ...dated });
  // 부서를 뺀 새 번호 · 옛 번호는 목록에 있을 때만("코로나-2020-19" · "이월결손금-10"은 키워드)
  if (RULING_SHORT.test(no) && opts.isRuling?.(no)) return one({ key: no, kind: "예규", ...dated });
  const old = no.replace(AGENCY_HEAD, "").match(RULING_OLD);
  const oldKey = old && `${old[1].replace(/\s/g, "")}-${old[2]}`;
  if (oldKey && opts.isRuling?.(oldKey)) return one({ key: oldKey, kind: "예규", ...dated });
  // 국세청 심사례 번호: 종류 낱말(심사 · 이의 · 적부)과 연도-번호가 함께 있으면. 연도를 날짜로 떼어 키워드로 만들지 않는다.
  if (normalizeDcsNo(no)) return one({ key: no, kind: "심사례", ...dated });
  // 재결례 · 판례: 번호를 지우고 법원명 · 날짜 · "선고/판결" · 문장부호만 남으면 번호다
  const cases = extractCaseNumbers(s);
  if (!cases.length) return undefined;
  let rest = s;
  for (const c of cases) rest = rest.replace(c.cited, " ");
  rest = rest.replace(DATE_ANY, " ").replace(COURT_NAME, " ").replace(/[,.()（）[\]·;:~-]/g, " ");
  if (rest.split(" ").some((w) => w && !CASE_WORDS.has(w))) return undefined;
  return { kind: "case", cases: cases.map(({ key, kind }) => ({ key, kind })) };
}

// ── 해석 ─────────────────────────────────────────────────────────

export function parseQuery(input: string, opts: ParseOptions): ParsedQuery {
  let s = (input ?? "").replace(/\s+/g, " ").trim();
  if (!s) return { kind: "empty" };

  // 1. 사건번호 · 예규 안건번호 — 검색어가 번호뿐일 때(앞뒤에 법원명 · 선고일 · "판결" 정도는 허용)
  const c = parseCaseRef(s, opts);
  if (c) return c;

  // 2. 종류 낱말 · "부칙" · "현행"
  const kinds = stripKindWords(s);
  const { sources, addenda, current } = kinds;
  s = kinds.rest;

  // 3. 날짜
  const d = current ? undefined : takeDate(s);
  if (d) s = d.rest.replace(/\s+/g, " ").trim();
  const asOf = d?.date.asOf ?? opts.today;
  const asOfFrom: AsOfFrom = d?.date.from ?? "today";

  if (!s) return { kind: "empty" };

  // 4. 법령명 + 조문
  const m = s.match(ARTICLE);
  if (m && m.index! > 0) {
    const law = s.slice(0, m.index).trim();
    const tail = s.slice(m.index! + m[0].length).trim();
    const token = m[1];
    const explicit = /조|제|항|호|[①-㊿]/u.test(token);
    const article = canonicalArticle(token);
    if (law && !tail && article && (explicit || opts.isLaw(law))) {
      return {
        kind: "article",
        law,
        article,
        asOf,
        asOfFrom,
        focus: addenda ? "addenda" : sources.includes("bsc") || sources.includes("exe") ? "bsc" : sources.length ? "rulings" : "text",
        ...(sources.length && { sources }),
      };
    }
  }

  // 5. 법령명만
  if (opts.isLaw(s)) return { kind: "law", law: s, asOf, asOfFrom };

  // 6. 키워드 — 날짜를 적었으면 그해(또는 그날까지) 결정으로 좁힌다
  const q: ParsedQuery = { kind: "keyword", terms: s, ...(sources.length && { sources }) };
  if (d?.date.from === "year") return { ...q, since: `${d.date.year}-01-01`, until: `${d.date.year}-12-31` };
  if (d?.date.from === "input") return { ...q, until: d.date.asOf };
  return q;
}
