// 재결례 · 판례 색인 조회: (1) 조문 → 그 조문을 다룬 재결례 · 판례, (2) 키워드 → 제목 · 요지 검색.
//
// 색인은 scripts/index-rulings.ts가 DATA_DIR/index/rulings.jsonl 로 만든다(원본은 손대지 않는다).
// 원칙(CLAUDE.md 8 · 9): 예외를 던지지 않고, 추정하지 않는다. 색인이 없으면 없다고, 0건이면 0건이라고 돌려준다.
import { existsSync, readFileSync } from "node:fs";
import { eachLineSync } from "./jsonl.ts";
import { makeIntern, shared } from "./intern.ts";
import path from "node:path";
import { compact, formatRef, hasIgnoringSpace, indexIgnoringSpace, normalizeDate, parseRef, resolveLaw, type Ref } from "./corpus.ts";
import { DATA_DIR } from "./paths.ts";
import type { RulingRef } from "./rulingRefs.ts";

export const RULINGS_INDEX = path.join(DATA_DIR, "index", "rulings.jsonl");
/**
 * 예규 → 조문 색인(2026-10-05). 예규는 본문이 대부분 없어(목록 13.6만 건 중 본문 약 4천 건) 목록 제목 · 요지 · 받아 둔 본문의
 * 관련법령에서 조문 표기를 뽑는다(parseNtsRefs). 조문을 하나라도 맞춘 예규만 싣는다. 만드는 곳: scripts/index-rulings.ts.
 * 조문 → 사건 찾기(findRulings)에만 쓴다 — 키워드 검색 · 의미 검색에는 예규 목록이 따로 있다.
 */
export const RULINGS_NTS_INDEX = path.join(DATA_DIR, "index", "rulings-nts.jsonl");

/** 조세심판원 재결례 · 판례 · 법제처 법령해석례 · 헌재결정례. 행정규칙은 버전이 있는 별도 문서(admrul.ts). */
export type RulingSourceKind = "ttSpecialDecc" | "prec" | "expc" | "detc";
/** 조문 → 선례 찾기(findRulings)가 고를 수 있는 종류: 위 넷 + 국세청 예규 */
export type RulingKind = RulingSourceKind | "ntsCgmExpc";
/** sources를 주지 않았을 때(검색 화면 · 기존 호출): 예규는 넣지 않는다 */
const DEFAULT_SOURCES: RulingKind[] = ["ttSpecialDecc", "prec", "expc", "detc"];

/** 색인 한 줄 = 재결례 · 판례 한 건 */
export interface RulingEntry {
  src: RulingSourceKind;
  id: string;
  /** YYYYMMDD (의결일자 · 선고일자 · 해석일자 · 종국일자). 없으면 "" */
  date: string;
  title: string;
  /** 재결례: 청구번호(조심 2026서0879) / 판례 · 헌재: 사건번호 / 해석례: 안건번호 */
  caseNo: string;
  /** 재결례: 세목 / 판례: 법원명 / 해석례: 질의기관명 / 헌재: 사건종류명(헌바 · 헌마 · 헌가) */
  tag: string;
  /**
   * 재결례: 주문 · 재결요지 / 판례: 판시사항 · 판결요지 / 해석례: 질의요지 · 회답 / 헌재: 판시사항 · 결정요지(없으면 전문 앞부분)
   * — 답변에 쓸 만큼만(원문은 body에)
   */
  summary: string;
  refs: RulingRef[];
}

/** 예규 색인 한 줄. id는 법제처 예규 목록 일련번호, 국세법령정보시스템 목록에만 있는 해석은 "qa:문서ID" */
export interface NtsRulingEntry extends Omit<RulingEntry, "src"> {
  src: "ntsCgmExpc";
  /** get_document · 문서 화면에 넘기는 값: "ntsCgmExpc:일련번호" 또는 "ntsQa:문서ID" */
  ref: string;
}

export interface RulingHit {
  src: RulingKind;
  srcLabel: string;
  /** get_document · 문서 화면에 넘기는 값("종류:일련번호") */
  ref: string;
  id: string;
  date: string;
  caseNo: string;
  tag: string;
  title: string;
  summary: string;
  /** 이 건이 요청 조문을 가리킨 표기 */
  cited: string;
  /** 판례가 "구 …법(개정되기 전의 것)"으로 인용했으면 그 표기 */
  oldVersionNote?: string;
  /** 재결례 결정 결과(인용 · 기각 · 각하) */
  outcome?: Outcome;
}

export interface RulingsFound {
  status: "found";
  law: string;
  article: string;
  /** 요청 범위(항 · 호 · 키워드)에 맞는 전체 건수 */
  total: number;
  /** total의 종류별 건수(limit과 상관없이) */
  bySource: Partial<Record<RulingKind, number>>;
  /** 싣지 못한 건이 있을 때: 맞은 건 전체의 제목에 자주 나오는 낱말과 건수(많은 순) — keywords로 좁히는 안내 */
  topics?: { word: string; n: number }[];
  /** 최신순, limit까지(mix: "bySource"면 종류별 묶음 — FindOptions.mix) */
  hits: RulingHit[];
  /** 색인을 만든 시각 */
  indexedAt: string;
  notes: string[];
}

export interface RulingsMiss {
  status: "not_available";
  reason: "unknown_law" | "not_collected" | "unparseable_ref" | "invalid_input" | "index_missing";
  message: string;
  law: string;
  article: string;
}

export type RulingsResult = RulingsFound | RulingsMiss;

// ── 키워드 검색 결과 ──────────────────────────────────────────────

export interface KeywordMatch {
  term: string;
  in: "title" | "summary" | "tag";
}

export interface SearchHit {
  src: RulingSourceKind;
  srcLabel: string;
  id: string;
  date: string;
  caseNo: string;
  tag: string;
  title: string;
  /** 검색어가 든 자리 앞뒤 */
  snippet: string;
  matched: KeywordMatch[];
  /** 이 건이 관련법령 · 참조조문으로 적은 조문들 */
  cites: string[];
  outcome?: Outcome;
}

export interface SearchFound {
  status: "found";
  query: string;
  terms: string[];
  total: number;
  /** 제목 일치 우선, 그다음 최신순, limit까지 */
  hits: SearchHit[];
  /** 0건일 때: 검색어를 하나 뺀 검색의 건수(많은 순) */
  suggestions?: { query: string; total: number }[];
  /** 걸러 볼 수 있는 값과 건수(세목 · 법원, 결정 결과) */
  facets: { tag: { value: string; n: number }[]; outcome: { value: Outcome; n: number }[] };
  indexedAt: string;
  notes: string[];
}

export interface SearchMiss {
  status: "not_available";
  reason: "invalid_input" | "index_missing";
  message: string;
  query: string;
}

export type SearchResult = SearchFound | SearchMiss;

const SRC_LABEL: Record<RulingKind, string> = {
  ttSpecialDecc: "조세심판원 재결례",
  prec: "판례",
  expc: "법제처 해석례",
  detc: "헌재 결정례",
  ntsCgmExpc: "국세청 예규",
};

// ── 색인 적재 ─────────────────────────────────────────────────────

interface Indexed<E extends RulingEntry | NtsRulingEntry = RulingEntry | NtsRulingEntry> {
  entry: E;
  // 띄어쓰기 뺀 제목 · 요지 복사본은 두지 않는다(15만 건 × 요지 — 약 100MB). 검색은 hasIgnoringSpace로 원문을 훑는다(2026-10-06).
  /** 결정 결과 묶음: 인용 · 기각 · 각하 · "" (모름) */
  outcome: Outcome;
}

export type Outcome = "인용" | "기각" | "각하" | "";

/**
 * 재결례 결정 결과. 제목 끝 괄호("…당부(기각)")가 있으면 그것, 없으면 주문(요지 앞부분) 문구로 정한다.
 * 취소 · 경정 · 재조사 · 인용은 청구인 쪽 결과라 "인용"으로 묶는다. 판례는 "".
 */
export function outcomeOf(e: RulingEntry | NtsRulingEntry): Outcome {
  if (e.src !== "ttSpecialDecc") return "";
  const paren = e.title.match(/\(([^()]{1,12})\)\s*$/)?.[1] ?? "";
  const order = e.summary.split(" — ")[0];
  const text = /^(기각|경정|취소|인용|각하|취하|재조사|직권취소)/.test(paren) ? paren : order;
  if (/각하|취하/.test(text)) return "각하";
  if (/취소|경정|재조사|인용/.test(text)) return "인용";
  if (/기각/.test(text)) return "기각";
  return "";
}

interface Index {
  indexedAt: string;
  /** 재결례 · 판례 · 해석례 · 헌재(키워드 검색 · 의미 검색 대상). 예규는 들지 않는다 */
  entries: Indexed<RulingEntry>[];
  /** `${lawId}|${no}|${branch}` → 그 조문을 가리키는 항목들(예규 포함) */
  byArticle: Map<string, { ix: Indexed; ref: RulingRef }[]>;
  /** `${src}|${id}` → 항목 (처음 찾을 때 만든다) */
  byKey?: Map<string, RulingEntry>;
  /** 예규 색인: 없으면 indexedAt "" · 0건 */
  nts: { indexedAt: string; entries: number };
}

let index: Index | undefined;

/** 색인을 다시 만든 뒤 새로 읽게 한다(검색 서버의 매일 갱신). */
export function resetRulingsIndex(): void {
  index = undefined;
}

/** 색인의 재결례 · 판례 · 해석례 · 헌재 전부(의미 검색 색인용). 색인이 없으면 []. */
export function rulingEntries(): RulingEntry[] {
  return loadIndex()?.entries.map((ix) => ix.entry) ?? [];
}

/** 한 건 찾기: `${src}|${id}` */
export function rulingEntry(src: RulingSourceKind, id: string): RulingEntry | undefined {
  const idx = loadIndex();
  if (!idx) return undefined;
  idx.byKey ??= new Map(idx.entries.map((ix) => [`${ix.entry.src}|${ix.entry.id}`, ix.entry]));
  return idx.byKey.get(`${src}|${id}`);
}

/** 색인을 만든 시각 · 건수(재결례 등 / 예규). 색인이 없으면 빈 값 */
export function rulingIndexInfo(): { indexedAt: string; entries: number; ntsIndexedAt: string; ntsEntries: number } {
  const idx = loadIndex();
  return { indexedAt: idx?.indexedAt ?? "", entries: idx?.entries.length ?? 0, ntsIndexedAt: idx?.nts.indexedAt ?? "", ntsEntries: idx?.nts.entries ?? 0 };
}

/** JSONL 색인 한 파일을 읽는다. 첫 줄 { meta }의 indexedAt을 돌려준다. 잘린 줄은 건너뛰고 알린다(예외 없음). */
function readIndexFile(file: string, each: (o: any) => void): string {
  let indexedAt = "";
  let broken = 0;
  // 139MB 파일을 통째로 올리지 않고 조각으로 읽는다(서버 메모리 봉우리, src/corpus/jsonl.ts)
  eachLineSync(file, (line) => {
    if (!line) return;
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      broken++; // 색인을 쓰다 꺼져 잘린 줄 — 그 한 건만 빠지고, 색인은 다음 갱신 때 다시 만들어진다
      return;
    }
    if (o.meta) indexedAt = o.meta.indexedAt ?? "";
    else each(o);
  });
  if (broken) console.error(`[색인] ${file}: 읽지 못한 줄 ${broken}개를 건너뜀(끊긴 줄 — npm run index:rulings로 다시 만들면 사라짐)`);
  return indexedAt;
}

function loadIndex(): Index | undefined {
  if (index) return index;
  if (!existsSync(RULINGS_INDEX)) return undefined;
  const entries: Indexed<RulingEntry>[] = [];
  const byArticle = new Map<string, { ix: Indexed; ref: RulingRef }[]>();
  // 15만 건 · 참조 24만 개의 짧은 값(종류 · 세목 · 날짜 · 법령명 · 법령ID · 조 번호 · 구법 표기)을 한 개씩만 둔다 — JSON.parse는
  // 줄마다 새 문자열을 만든다(2026-11 용량 점검, src/corpus/intern.ts). 표는 다 읽고 나면 버려진다.
  const I = makeIntern();
  const add = <E extends RulingEntry | NtsRulingEntry>(entry: E): Indexed<E> | undefined => {
    if (!entry || typeof entry !== "object" || !Array.isArray(entry.refs)) return undefined;
    entry.src = I(entry.src) as E["src"];
    entry.tag = I(entry.tag);
    entry.date = I(entry.date);
    // 같은 문서의 제목 · 예규 요지를 이미 올린 목록(사건 목록 · 국세청 목록)과 글자가 같으면 그 문자열을 쓴다(서버에서만, intern.ts)
    entry.title = shared("title", entry.src, entry.id, entry.title);
    if (entry.src === "ntsCgmExpc") entry.summary = shared("summary", entry.src, entry.id, entry.summary);
    for (const ref of entry.refs) {
      if (!ref || typeof ref !== "object") continue;
      ref.lawName = I(ref.lawName);
      if (ref.lawId) ref.lawId = I(ref.lawId);
      ref.no = I(ref.no);
      ref.branch = I(ref.branch);
      if (ref.item) ref.item = I(ref.item);
      if (ref.oldVersionNote) ref.oldVersionNote = I(ref.oldVersionNote);
    }
    const ix: Indexed<E> = { entry, outcome: outcomeOf(entry) };
    for (const ref of entry.refs) {
      if (!ref?.lawId) continue;
      const key = `${ref.lawId}|${ref.no}|${ref.branch}`;
      const list = byArticle.get(key) ?? [];
      list.push({ ix, ref });
      byArticle.set(key, list);
    }
    return ix;
  };
  const indexedAt = readIndexFile(RULINGS_INDEX, (o) => {
    const ix = add(o as RulingEntry);
    if (ix) entries.push(ix);
  });
  // 예규는 조문 → 선례 찾기에만(entries에 넣지 않는다 — 키워드 검색 · 의미 검색은 예규 목록을 따로 본다)
  const nts = { indexedAt: "", entries: 0 };
  if (existsSync(RULINGS_NTS_INDEX)) {
    nts.indexedAt = readIndexFile(RULINGS_NTS_INDEX, (o) => {
      if (o?.src === "ntsCgmExpc" && add(o as NtsRulingEntry)) nts.entries++;
    });
  }
  index = { indexedAt, entries, byArticle, nts };
  return index;
}

// ── 공통 ─────────────────────────────────────────────────────────

/** 요청이 항 · 호를 지정했으면, 조문 전체를 가리키거나 그 항 · 호를 가리키는 인용만 남긴다. */
function inScope(ref: RulingRef, want: Ref): boolean {
  if (want.paragraph === undefined) return true;
  if (ref.paragraph === undefined) return true;
  if (ref.paragraph !== want.paragraph) return false;
  if (want.item === undefined || ref.item === undefined) return true;
  return ref.item === want.item;
}

const citedText = (r: RulingRef) =>
  `${r.lawName} 제${r.no}조${r.branch ? `의${r.branch}` : ""}${r.paragraph ? `제${r.paragraph}항` : ""}${r.item ? `제${r.item}호` : ""}`;

function ymd(input: string | undefined): { value?: string; bad?: string } {
  if (!input) return {};
  const v = normalizeDate(input)?.replaceAll("-", "");
  return v ? { value: v } : { bad: input };
}

interface DateFilter {
  since?: string;
  until?: string;
}

function dateOk(e: { date: string }, f: DateFilter): boolean {
  if (f.until && !(e.date && e.date <= f.until)) return false;
  if (f.since && !(e.date && e.date >= f.since)) return false;
  return true;
}

/** 검색어 → 띄어쓰기 뺀 용어 목록. 쉼표 · 공백으로 나눈다. */
function toTerms(query: string): string[] {
  return [...new Set(query.split(/[\s,、·ㆍ]+/).map(compact).filter((t) => t.length > 0))];
}

/** 모든 용어가 제목 · 요지 · 세목 어딘가에 있어야 한다(AND). 없으면 undefined. */
function matchTerms(ix: Indexed, terms: string[]): KeywordMatch[] | undefined {
  const out: KeywordMatch[] = [];
  const e = ix.entry;
  for (const term of terms) {
    if (hasIgnoringSpace(e.title ?? "", term)) out.push({ term, in: "title" });
    else if (hasIgnoringSpace(e.summary ?? "", term)) out.push({ term, in: "summary" });
    else if (hasIgnoringSpace(e.tag ?? "", term)) out.push({ term, in: "tag" });
    else return undefined;
  }
  return out;
}

/** 띄어쓰기 뺀 문자열에서의 위치 → 원문 위치 */
function originalIndex(original: string, compactPos: number): number {
  let seen = 0;
  for (let i = 0; i < original.length; i++) {
    if (/\s/.test(original[i])) continue;
    if (seen === compactPos) return i;
    seen++;
  }
  return original.length;
}

const SNIPPET_BEFORE = 40;
const SNIPPET_AFTER = 110;

function snippetOf(ix: Indexed, matched: KeywordMatch[]): string {
  const first = matched.find((m) => m.in === "summary") ?? matched[0];
  const text = first.in === "summary" ? ix.entry.summary : ix.entry.title;
  const found = indexIgnoringSpace(text, first.term);
  const at = found >= 0 ? found : originalIndex(text, 0);
  const start = Math.max(0, at - SNIPPET_BEFORE);
  const end = Math.min(text.length, at + SNIPPET_AFTER);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

/** 제목 일치가 많을수록, 그다음 최신순 */
function rank(a: { ix: Indexed; matched: KeywordMatch[] }, b: { ix: Indexed; matched: KeywordMatch[] }): number {
  const score = (m: KeywordMatch[]) => m.reduce((s, x) => s + (x.in === "title" ? 3 : x.in === "summary" ? 1 : 0), 0);
  return score(b.matched) - score(a.matched) || b.ix.entry.date.localeCompare(a.ix.entry.date);
}

// ── 조문 → 재결례 · 판례 ─────────────────────────────────────────

export interface FindOptions {
  /** 최신순 상위 몇 건 (기본 10) */
  limit?: number;
  /** 이 날짜 이전 결정만 (YYYY-MM-DD) */
  until?: string;
  /** 이 날짜 이후 결정만 (YYYY-MM-DD) */
  since?: string;
  /** 자료 종류 제한. 없으면 재결례 · 판례 · 해석례 · 헌재(예규는 ntsCgmExpc를 적어 고를 때만) */
  sources?: RulingKind[];
  /** 제목 · 요지에 이 말이 든 건으로 좁힌다 (공백 구분 AND) */
  keywords?: string;
  /**
   * latest(기본): 전체 최신순. bySource: 종류마다 최신 몇 건씩(MIX_SHARE) — 재결례가 수십 배 많아 최신순으로는 판례 · 헌재가 밀려난다.
   * 종류가 하나뿐이면 latest와 같다.
   */
  mix?: "latest" | "bySource";
}

/** 섞을 때 limit 중 종류별 몫(최소 1건). 재결례는 나머지 — 판례 4 · 헌재 1 · 해석례 1 · 재결례 4(limit 10, 모두 있을 때) */
const MIX_SHARE: Partial<Record<RulingKind, number>> = { prec: 0.4, detc: 0.1, expc: 0.1 };
/**
 * 예규가 섞이면 예규 · 재결례에도 몫을 둔다(예규가 최신순 나머지를 다 가져가 재결례가 0건이 되지 않게).
 * limit 12: 판례 5 · 헌재 1 · 해석례 1 · 예규 3 · 재결례 2. 예규가 없을 때의 결과는 위 몫 그대로다.
 */
const MIX_SHARE_NTS: Partial<Record<RulingKind, number>> = { ntsCgmExpc: 0.25, ttSpecialDecc: 0.2 };
/** 섞은 결과의 묶음 순서: 법원 → 헌재 → 해석례 → 재결례 → 예규(효력이 큰 것부터), 묶음 안은 최신순 */
const MIX_ORDER: RulingKind[] = ["prec", "detc", "expc", "ttSpecialDecc", "ntsCgmExpc"];

export interface ArticleRuling {
  src: RulingKind;
  id: string;
  ref: string;
  date: string;
  caseNo: string;
  title: string;
  tag: string;
  summary: string;
  outcome: Outcome;
}

/**
 * 조문을 적은 선례 전부(최신순, 날짜 · 종류만 거름, 낱말 거르기 · 싣는 수 제한 없음) — 선례 지도(precedentMap)의 재료.
 * findRulings와 같은 색인 · 같은 범위 규칙(항 · 호를 주면 그 범위)이다.
 */
export function articleRulings(law: string, article: string, opts: Pick<FindOptions, "until" | "since" | "sources"> = {}): { status: "found"; law: string; article: string; entries: ArticleRuling[] } | RulingsMiss {
  const miss = (reason: RulingsMiss["reason"], message: string): RulingsMiss => ({ status: "not_available", reason, message, law, article });
  if (!law?.trim() || !article?.trim()) return miss("invalid_input", "법령명과 조문을 모두 입력해야 조회할 수 있습니다.");
  const ref = parseRef(article);
  if (!ref) return miss("unparseable_ref", `조문 표기 "${article}"을 해석하지 못했습니다. 예: 제97조의2, 제45조제3항`);
  const resolved = resolveLaw(law);
  if (!resolved.ok) return miss(resolved.reason, resolved.message);
  const idx = loadIndex();
  if (!idx) return miss("index_missing", "재결례 · 판례 색인이 아직 만들어지지 않아 확인할 수 없습니다(npm run index:rulings).");
  const until = ymd(opts.until);
  const since = ymd(opts.since);
  const sources = opts.sources?.length ? opts.sources : [...DEFAULT_SOURCES, "ntsCgmExpc" as RulingKind];
  const seen = new Set<string>();
  const entries: ArticleRuling[] = [];
  for (const { ix, ref: r } of idx.byArticle.get(`${resolved.law.lawId}|${ref.no}|${ref.branch}`) ?? []) {
    if (!inScope(r, ref) || !sources.includes(ix.entry.src) || !dateOk(ix.entry, { until: until.value, since: since.value })) continue;
    const key = `${ix.entry.src}|${ix.entry.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const e = ix.entry;
    entries.push({ src: e.src, id: e.id, ref: "ref" in e ? e.ref : `${e.src}:${e.id}`, date: e.date, caseNo: e.caseNo, title: e.title ?? "", tag: e.tag ?? "", summary: e.summary ?? "", outcome: ix.outcome });
  }
  entries.sort((a, b) => b.date.localeCompare(a.date));
  const scope = formatRef(ref) + (ref.paragraph !== undefined ? `제${ref.paragraph}항` : "") + (ref.item ? `제${ref.item}호` : "");
  return { status: "found", law: resolved.law.currentName, article: scope, entries };
}

/**
 * 조문의 항 · 호별로 그것을 적은 선례 수와 제목(요건표 뼈대용). 열쇠 `${항}|${호}`("" = 조 전체 · 항만). 같은 문서가 같은 범위를 두 번 적어도 한 번.
 */
export function articleScopeCounts(law: string, article: string): { status: "found"; law: string; article: string; scopes: Map<string, { docs: number; titles: string[] }> } | RulingsMiss {
  const miss = (reason: RulingsMiss["reason"], message: string): RulingsMiss => ({ status: "not_available", reason, message, law, article });
  const ref = parseRef(article);
  if (!ref) return miss("unparseable_ref", `조문 표기 "${article}"을 해석하지 못했습니다. 예: 제97조의2`);
  const resolved = resolveLaw(law);
  if (!resolved.ok) return miss(resolved.reason, resolved.message);
  const idx = loadIndex();
  if (!idx) return miss("index_missing", "재결례 · 판례 색인이 아직 만들어지지 않아 확인할 수 없습니다(npm run index:rulings).");
  const scopes = new Map<string, { docs: number; titles: string[]; seen: Set<string> }>();
  for (const { ix, ref: r } of idx.byArticle.get(`${resolved.law.lawId}|${ref.no}|${ref.branch}`) ?? []) {
    const key = `${r.paragraph ?? ""}|${r.item ?? ""}`;
    const s = scopes.get(key) ?? { docs: 0, titles: [], seen: new Set<string>() };
    const id = `${ix.entry.src}|${ix.entry.id}`;
    if (s.seen.has(id)) continue;
    s.seen.add(id);
    s.docs++;
    if (s.titles.length < 400) s.titles.push(ix.entry.title ?? "");
    scopes.set(key, s);
  }
  return { status: "found", law: resolved.law.currentName, article: formatRef(ref), scopes: new Map([...scopes].map(([k, v]) => [k, { docs: v.docs, titles: v.titles }])) };
}

/**
 * 조문을 다룬 재결례 · 판례.
 * @param law 법령명 · 약칭 · 옛 명칭
 * @param article "제97조의2" · "제45조제3항" (항 · 호를 주면 그 범위로 좁힌다)
 */
export async function findRulings(law: string, article: string, opts: FindOptions = {}): Promise<RulingsResult> {
  const miss = (reason: RulingsMiss["reason"], message: string): RulingsMiss => ({ status: "not_available", reason, message, law, article });

  if (!law?.trim() || !article?.trim()) return miss("invalid_input", "법령명과 조문을 모두 입력해야 조회할 수 있습니다.");
  const ref = parseRef(article);
  if (!ref) return miss("unparseable_ref", `조문 표기 "${article}"을 해석하지 못했습니다. 예: 제97조의2, 제45조제3항`);
  const resolved = resolveLaw(law);
  if (!resolved.ok) return miss(resolved.reason, resolved.message);

  const idx = loadIndex();
  if (!idx) return miss("index_missing", "재결례 · 판례 색인이 아직 만들어지지 않아 확인할 수 없습니다(npm run index:rulings).");

  const notes: string[] = [];
  const until = ymd(opts.until);
  const since = ymd(opts.since);
  if (until.bad) notes.push(`until "${until.bad}"을 날짜로 해석하지 못해 무시했습니다.`);
  if (since.bad) notes.push(`since "${since.bad}"을 날짜로 해석하지 못해 무시했습니다.`);
  const terms = opts.keywords ? toTerms(opts.keywords) : [];
  const sources = opts.sources?.length ? opts.sources : DEFAULT_SOURCES;
  const wantNts = sources.includes("ntsCgmExpc");
  if (wantNts && !idx.nts.indexedAt && !idx.nts.entries) notes.push("예규 조문 색인이 아직 만들어지지 않아 예규는 찾지 못했습니다(npm run index:rulings). 예규는 search_materials로 찾으세요.");

  const all = idx.byArticle.get(`${resolved.law.lawId}|${ref.no}|${ref.branch}`) ?? [];
  // 한 건이 같은 조문을 여러 번(제101조제1항 · 제2항) 적으면 첫 인용 하나만 남긴다.
  const seenIds = new Set<string>();
  const matched = all.filter(({ ix, ref: r }) => {
    if (!inScope(r, ref)) return false;
    if (!sources.includes(ix.entry.src)) return false;
    if (!dateOk(ix.entry, { until: until.value, since: since.value })) return false;
    if (terms.length && matchTerms(ix, terms) === undefined) return false;
    const id = `${ix.entry.src}|${ix.entry.id}`;
    if (seenIds.has(id)) return false;
    seenIds.add(id);
    return true;
  });
  matched.sort((a, b) => b.ix.entry.date.localeCompare(a.ix.entry.date));
  const bySource: Partial<Record<RulingKind, number>> = {};
  for (const { ix } of matched) bySource[ix.entry.src] = (bySource[ix.entry.src] ?? 0) + 1;
  const kinds = MIX_ORDER.filter((k) => bySource[k]);

  const limit = opts.limit ?? 10;
  const mixed = opts.mix === "bySource" && kinds.length > 1;
  const picked = mixed ? mixBySource(matched, limit) : matched.slice(0, limit);
  const hits: RulingHit[] = picked.map(({ ix, ref: r }) => ({
    src: ix.entry.src,
    srcLabel: SRC_LABEL[ix.entry.src],
    ref: "ref" in ix.entry ? ix.entry.ref : `${ix.entry.src}:${ix.entry.id}`,
    id: ix.entry.id,
    date: ix.entry.date,
    caseNo: ix.entry.caseNo,
    tag: ix.entry.tag,
    title: ix.entry.title,
    summary: ix.entry.summary,
    cited: citedText(r),
    ...(r.oldVersionNote && { oldVersionNote: r.oldVersionNote }),
    ...(ix.outcome && { outcome: ix.outcome }),
  }));
  const counts = (n: (k: RulingKind) => number) =>
    kinds
      .filter((k) => n(k))
      .map((k) => `${SHORT_LABEL[k]} ${n(k).toLocaleString()}`)
      .join(" · ");
  if (matched.length > hits.length) {
    notes.push(
      mixed
        ? `${matched.length.toLocaleString()}건 중 ${counts((k) => hits.filter((h) => h.src === k).length)}건을 실었습니다(종류별 최신순, ${kinds.map((k) => SHORT_LABEL[k]).join(" → ")} 묶음).`
        : `${matched.length}건 중 최신 ${hits.length}건만 실었습니다.`,
    );
  }
  if (kinds.length > 1) notes.push(`종류별 전체: ${counts((k) => bySource[k] ?? 0)}건. 한 종류를 더 보려면 sources로 그 종류만 고르세요.`);
  // 싣지 못한 건이 있으면 전체 제목의 낱말 분포를 알린다 — 최신 몇 건만 보고 "선례 없음"으로 결론짓지 않게(2026-10-06, 평가 15번 재실행에서 놓친 원인)
  let topics: { word: string; n: number }[] | undefined;
  const exclude = new Set([...terms, ...compact(resolved.law.currentName).split(/시행령|시행규칙/)]);
  if (matched.length > hits.length) {
    topics = titleTopics(
      matched.map(({ ix }) => ix.entry.title ?? ""),
      exclude,
    );
    if (topics.length) notes.push(`제목에 자주 나오는 낱말: ${topics.slice(0, 8).map((t) => `${t.word} ${t.n}`).join(" · ")}. 사안에 맞는 낱말을 keywords로 넣어 다시 찾으세요.`);
  }
  // keywords로 좁혀 찾았을 때는 좁히기 전 전체의 낱말 분포도 알린다 — 한 낱말로 바로 들어가면 다른 쟁점(평가 15번: '공실')이 안 보인다(2026-10-06)
  if (terms.length) {
    const wide = all.filter(({ ix, ref: r }) => inScope(r, ref) && sources.includes(ix.entry.src) && dateOk(ix.entry, { until: until.value, since: since.value }));
    const wideIds = new Set<string>();
    const wideTitles: string[] = [];
    for (const { ix } of wide) {
      const id = `${ix.entry.src}|${ix.entry.id}`;
      if (wideIds.has(id)) continue;
      wideIds.add(id);
      wideTitles.push(ix.entry.title ?? "");
    }
    if (wideTitles.length > matched.length) {
      const wideTopics = titleTopics(wideTitles, exclude, 24).filter((t) => !topics?.some((x) => x.word === t.word));
      if (wideTopics.length) notes.push(`keywords 없이 이 조문 전체 ${wideTitles.length}건의 제목 낱말: ${wideTopics.slice(0, 14).map((t) => `${t.word} ${t.n}`).join(" · ")}. 사안에 다른 사정이 있으면 그 낱말로도 찾으세요.`);
    }
  }
  if (wantNts && idx.nts.entries) {
    notes.push("예규는 제목 · 요지 · (본문을 받아 둔 것은) 관련법령에 이 조문을 적은 것만 잡힙니다. 조문을 적지 않은 예규는 search_materials로 찾으세요.");
  }
  if (matched.length === 0) {
    notes.push(
      terms.length
        ? `이 조문을 적은 건 중에 "${terms.join(" ")}"가 제목 · 요지에 든 건이 없습니다.`
        : `색인에 이 조문을 관련법령 · 참조조문으로 적은 ${wantNts ? "재결례 · 판례 · 예규" : "재결례 · 판례"}가 없습니다. 본문에서만 언급한 건은 잡히지 않습니다.`,
    );
  }

  const scope = formatRef(ref) + (ref.paragraph !== undefined ? `제${ref.paragraph}항` : "") + (ref.item ? `제${ref.item}호` : "");
  return { status: "found", law: resolved.law.currentName, article: scope, total: matched.length, bySource, ...(topics?.length && { topics }), hits, indexedAt: idx.indexedAt, notes };
}

const SHORT_LABEL: Record<RulingKind, string> = { ttSpecialDecc: "재결례", prec: "판례", detc: "헌재", expc: "해석례", ntsCgmExpc: "예규" };

/** 제목 낱말 안내에서 뺄 흔한 말(어느 조문에서나 나오는 낱말 · 종류 이름) */
const TOPIC_STOP = new Set(
  "여부 적용 해당 경우 관련 대한 대하여 따른 따라 규정 해석 질의 회신 가능 불가 대상 요건 시행령 시행규칙 법률 법령 판단 처분 청구 사건 결정 포함 계산 산정 방법 기준 범위 시점 이후 이전 당시 전후 산입 불산입 해당하는 보는 보아 경우의 등의 대해 관한 및 또는 기타 위헌 소원 헌법 사항 발생 취득 양도 증여 상속 과세 납세 신고 납부 부과 세액 공제 감면 특례 기한 요지 의미 의의 구체 해석례 재결 심판 판결 판시 대법원 고등법원 지방법원 행정법원 조세 국세 지방세 세법".split(
    " ",
  ),
);
/** 낱말 끝의 토씨 · 어미. 한 번만 뗀다(너무 깎으면 다른 말이 된다) */
const TOPIC_TAIL = /(으로부터|에서는|에게는|으로는|로서는|에게|으로|로써|로서|에는|에서|부터|까지|이나|이며|이고|하여|하는|하지|하고|되는|되어|된|한|인|의|에|을|를|이|가|은|는|과|와|도|만)$/;

/**
 * 제목들에서 자주 나오는 낱말(문서 수 기준, 많은 순 12개). 흔한 말 · 검색한 낱말 · 거의 모든 제목에 있는 낱말(6할 이상)은 뺀다.
 * 모델이 keywords로 좁힐 때 쓰는 안내다 — 낱말을 맞게 고르는 것은 모델의 몫이고 여기서는 분포만 센다.
 */
export function titleTopics(titles: string[], exclude: Set<string> = new Set(), max = 12): { word: string; n: number }[] {
  const n = titles.length;
  if (n < 2) return [];
  const docs = new Map<string, number>();
  for (const title of titles) {
    const seen = new Set<string>();
    for (const raw of title.split(/[^가-힣0-9]+/)) {
      let w = raw;
      if (!/^[가-힣]{2,}$/.test(w)) continue;
      const stripped = w.replace(TOPIC_TAIL, "");
      if (stripped.length >= 2) w = stripped;
      if (w.length < 2 || TOPIC_STOP.has(w) || exclude.has(w)) continue;
      seen.add(w);
    }
    for (const w of seen) docs.set(w, (docs.get(w) ?? 0) + 1);
  }
  return [...docs]
    .filter(([, c]) => c >= 2 && c <= Math.max(2, Math.floor(n * 0.6)))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([word, c]) => ({ word, n: c }));
}

/** 최신순으로 정렬된 건에서 종류마다 몫만큼 먼저 고르고, 남은 자리는 전체 최신순으로 채운다. 결과는 MIX_ORDER 묶음 · 묶음 안 최신순. */
function mixBySource<T extends { ix: Indexed }>(sorted: T[], limit: number): T[] {
  const picked = new Set<T>();
  const withNts = sorted.some((x) => x.ix.entry.src === "ntsCgmExpc");
  for (const [src, share] of Object.entries({ ...MIX_SHARE, ...(withNts && MIX_SHARE_NTS) }) as [RulingKind, number][]) {
    const quota = Math.min(Math.max(1, Math.round(limit * share)), limit - picked.size);
    for (const m of sorted.filter((x) => x.ix.entry.src === src).slice(0, quota)) picked.add(m);
  }
  for (const m of sorted) {
    if (picked.size >= limit) break;
    picked.add(m);
  }
  const order = (m: T) => MIX_ORDER.indexOf(m.ix.entry.src);
  return [...picked].sort((a, b) => order(a) - order(b) || b.ix.entry.date.localeCompare(a.ix.entry.date));
}

// ── 키워드 → 재결례 · 판례 (검색 모드) ─────────────────────────────

export interface SearchOptions {
  /** 상위 몇 건 (기본 10) */
  limit?: number;
  sources?: RulingSourceKind[];
  /** 재결례 세목("양도", "종합소득" …) 또는 판례 법원명 */
  tag?: string;
  /** 재결례 결정 결과 */
  outcome?: Outcome;
  until?: string;
  since?: string;
}

/**
 * 제목 · 요지 키워드 검색. 공백으로 나눈 모든 말이 들어 있어야 한다. 띄어쓰기는 무시한다.
 * @param query 예: "이월결손금 부동산임대", "가산세 정당한 사유"
 */
export async function searchRulings(query: string, opts: SearchOptions = {}): Promise<SearchResult> {
  const miss = (reason: SearchMiss["reason"], message: string): SearchMiss => ({ status: "not_available", reason, message, query });
  const terms = toTerms(query ?? "");
  if (terms.length === 0) return miss("invalid_input", "검색어를 입력해 주세요.");

  const idx = loadIndex();
  if (!idx) return miss("index_missing", "재결례 · 판례 색인이 아직 만들어지지 않아 검색할 수 없습니다(npm run index:rulings).");

  const notes: string[] = [];
  const until = ymd(opts.until);
  const since = ymd(opts.since);
  if (until.bad) notes.push(`until "${until.bad}"을 날짜로 해석하지 못해 무시했습니다.`);
  if (since.bad) notes.push(`since "${since.bad}"을 날짜로 해석하지 못해 무시했습니다.`);
  const tagC = opts.tag ? compact(opts.tag) : undefined;

  const matched: { ix: Indexed<RulingEntry>; matched: KeywordMatch[] }[] = [];
  for (const ix of idx.entries) {
    if (opts.sources && !opts.sources.includes(ix.entry.src)) continue;
    if (tagC && compact(ix.entry.tag ?? "") !== tagC) continue;
    if (opts.outcome && ix.outcome !== opts.outcome) continue;
    if (!dateOk(ix.entry, { until: until.value, since: since.value })) continue;
    const m = matchTerms(ix, terms);
    if (m) matched.push({ ix, matched: m });
  }
  matched.sort(rank);

  const limit = opts.limit ?? 10;
  const hits: SearchHit[] = matched.slice(0, limit).map(({ ix, matched: m }) => ({
    src: ix.entry.src,
    srcLabel: SRC_LABEL[ix.entry.src],
    id: ix.entry.id,
    date: ix.entry.date,
    caseNo: ix.entry.caseNo,
    tag: ix.entry.tag,
    title: ix.entry.title,
    snippet: snippetOf(ix, m),
    matched: m,
    cites: [...new Set(ix.entry.refs.map(citedText))],
    ...(ix.outcome && { outcome: ix.outcome }),
  }));
  if (matched.length > hits.length) notes.push(`${matched.length}건 중 ${hits.length}건만 실었습니다.`);
  let suggestions: SearchFound["suggestions"];
  if (matched.length === 0) {
    notes.push(`"${terms.join(" ")}"가 제목 · 요지에 모두 든 재결례 · 판례가 없습니다.`);
    // 검색어를 하나씩 빼 보고 몇 건이 나오는지 알려준다(AND 검색에서 흔한 막힘).
    if (terms.length > 1) {
      suggestions = terms
        .map((drop) => {
          const rest = terms.filter((t) => t !== drop);
          let n = 0;
          for (const ix of idx.entries) {
            if (opts.sources && !opts.sources.includes(ix.entry.src)) continue;
            if (tagC && compact(ix.entry.tag ?? "") !== tagC) continue;
    if (opts.outcome && ix.outcome !== opts.outcome) continue;
            if (!dateOk(ix.entry, { until: until.value, since: since.value })) continue;
            if (matchTerms(ix, rest)) n++;
          }
          return { query: rest.join(" "), total: n };
        })
        .filter((s) => s.total > 0)
        .sort((a, b) => b.total - a.total);
    }
  }

  const count = <T extends string>(xs: T[]) =>
    [...xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<T, number>())].filter(([v]) => v).map(([value, n]) => ({ value, n })).sort((a, b) => b.n - a.n);
  const facets = { tag: count(matched.map((m) => m.ix.entry.tag)).slice(0, 12), outcome: count(matched.map((m) => m.ix.outcome)) };
  return { status: "found", query, terms, total: matched.length, hits, facets, ...(suggestions?.length && { suggestions }), indexedAt: idx.indexedAt, notes };
}

/** 색인에서 재결례 · 판례 한 건의 원문 파일 경로 (본문 전체가 필요할 때) */
export function rulingBodyPath(src: RulingSourceKind, id: string): string {
  return path.join(DATA_DIR, src, "body", id.slice(-2), `${id}.json.gz`);
}
