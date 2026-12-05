// 검색 모드 진입점: 검색어 하나 → 화면에 그릴 결과 묶음. LLM 없이, 받아 둔 원문 · 색인만 쓴다.
import { existsSync } from "node:fs";
import { getAddenda, type AddendaResult } from "../corpus/addenda.ts";
import { compact, resolveLaw } from "../corpus/corpus.ts";
import { getArticle, type LookupResult } from "../corpus/lookup.ts";
import { searchAdmrul, type AdmrulSearchResult } from "../corpus/admrul.ts";
import { bscForArticle, searchBsc, type BscHit, type BscResult } from "../corpus/bsc.ts";
import { TAXLAW_KINDS } from "../corpus/taxlaw.ts";
import { exeForArticle, getExeItem, searchExe, type ExeHit, type ExeListResult, type ExeSearchResult } from "../corpus/exeBase.ts";
import { normalizeCourtNo } from "../eval/caseNumbers.ts";
import { hasTaxlawBody, searchTaxlaw, taxlawListReady, type TaxlawEntry } from "../corpus/taxlawList.ts";
import { searchAnnexes, type AnnexSearchResult } from "../corpus/annexes.ts";

/** 조문 → 사건 색인(rulings.jsonl)에 있는 종류 */
const RULING_KINDS: RulingSourceKind[] = ["ttSpecialDecc", "prec", "expc", "detc"];

/** 검색어에 적은 종류 중 사건 종류만. 하나도 없으면 undefined(= 거르지 않음). */
function rulingSources(sources: SearchSource[] | undefined): RulingSourceKind[] | undefined {
  const s = (sources ?? []).filter((x): x is RulingSourceKind => RULING_KINDS.includes(x as RulingSourceKind));
  return s.length ? s : undefined;
}
import { findRulings, rulingBodyPath, searchRulings, type Outcome, type RulingSourceKind, type RulingsResult, type SearchResult } from "../corpus/rulings.ts";
import { getToc, getUpcoming, liveStatus, searchArticles, type ArticleSearch, type Miss, type Toc } from "./browse.ts";
import { findByCaseNo, isNtsNo, precBodyIdFor, searchNts, taxlawPrecFor, type CaseLookup, type NtsSearch } from "./documents.ts";
import { parseQuery, type ParsedQuery, type SearchSource } from "./query.ts";
import { readable } from "./text.ts";

export type KeywordSection = "articles" | "annexes" | SearchSource;

export type SearchResponse =
  | { type: "empty"; query: ParsedQuery }
  | {
      type: "article";
      query: ParsedQuery;
      article: LookupResult;
      addenda: AddendaResult;
      rulings: RulingsResult;
      /** 기준일이 오늘 이후일 때: 이 조문을 바꾸는 시행예정 개정의 시행일 */
      upcoming: { effectiveDate: string }[];
      /** 이 조문의 국세 기본통칙(기준일 판) */
      bsc: BscResult;
      /** 이 조문의 세법집행기준(최신 판, 항목마다 본문 포함) */
      exe: ExeArticle;
    }
  | { type: "law"; query: ParsedQuery; toc: Toc | Miss }
  | { type: "case"; query: ParsedQuery; results: CaseLookup[] }
  | {
      type: "keyword";
      query: ParsedQuery;
      /** 종류를 지정하지 않은 섹션은 비운다 */
      articles?: ArticleSearch;
      annexes?: AnnexSearchResult;
      ttSpecialDecc?: SearchResult;
      prec?: SearchResult | DocHits;
      ntsCgmExpc?: NtsSearch;
      ntsDcs?: DocHits;
      expc?: SearchResult;
      detc?: SearchResult;
      admrul?: AdmrulSearchResult;
      bsc?: { total: number; hits: BscHit[] };
      exe?: ExeSearchResult;
    };

export interface SearchOptions {
  today: string;
  /** 키워드 검색에서 한 섹션만 더 받을 때 */
  section?: KeywordSection;
  /** 키워드 검색에서 이 섹션들만(조문 · 별표 포함). 질문 모드가 고른 종류만 찾을 때 — 전체 0.4~1.5초가 한 섹션 0.1초가 된다 */
  sections?: KeywordSection[];
  offset?: number;
  limit?: number;
  /** 재결례 · 판례 · 심사례 섹션을 세목(법원) · 결과로 거른다. 결과: 재결례는 인용 · 기각 · 각하, 국세청 자료는 국승 · 국패 등 */
  tag?: string;
  outcome?: string;
  /** 예규 · 사건을 이 날짜(YYYY-MM-DD) 이전 것으로 거른다(검색어에 연도가 없어도) */
  until?: string;
}

/** 국세법령정보시스템 판례 · 심사례 목록 결과(화면의 사건 목록과 같은 모양) */
export interface DocHits {
  status: "found";
  total: number;
  hits: DocHit[];
  facets: { tag: { value: string; n: number }[]; outcome: { value: string; n: number }[] };
  notes: string[];
}

export interface DocHit {
  src: string;
  id: string;
  date: string;
  caseNo: string;
  tag: string;
  title: string;
  snippet: string;
  outcome?: string;
  /** 열면 바로 전문이 나오는가(받아 둔 본문, 판례는 같은 사건의 법제처 본문 포함). false면 열 때 국세법령정보시스템에서 받는다. */
  hasBody: boolean;
}

/** 목록 한 쪽의 결과에만 본문 유무를 단다(파일 확인이라 전체 결과에는 하지 않는다) */
function withBody(h: Omit<DocHit, "hasBody">): DocHit {
  const hasBody =
    h.src === "prec" ? existsSync(rulingBodyPath("prec", h.id)) : hasTaxlawBody(h.id) || (h.src === "ntsPrec" && !!precBodyIdFor({ no: h.caseNo, date: h.date }));
  return { ...h, hasBody };
}

const OUTCOMES: Outcome[] = ["인용", "기각", "각하"];

export type ExeArticle =
  | { status: "found"; total: number; hits: (ExeHit & { text: string })[]; notes: string[] }
  | Extract<ExeListResult, { status: "not_available" }>;

/** 조문에 달린 집행기준(법률 조문은 번호 첫 마디, 시행령 조문은 둘째 마디 — exeForArticle이 잇는다)에 본문을 붙인다. */
function exeArticle(law: string, article: string): ExeArticle {
  const r = exeForArticle(law, article);
  if (r.status !== "found") return r;
  const withText = r.hits.map((h) => {
    const it = getExeItem(h.sn, undefined, h.bookTitle);
    return { ...h, text: it.status === "found" ? it.item.text : "" };
  });
  return { status: "found", total: withText.length, hits: withText, notes: r.notes };
}

function taxlawHit(src: string, e: TaxlawEntry & { snippet: string }): Omit<DocHit, "hasBody"> {
  const kind = src === "ntsDcs" ? TAXLAW_KINDS[e.cl]?.label : "";
  return {
    src,
    id: e.id,
    date: e.date,
    caseNo: e.no,
    tag: [kind, e.tlaw].filter(Boolean).join(" · "),
    title: e.title,
    snippet: e.snippet,
    ...(e.result && { outcome: e.result }),
  };
}

const isLaw = (name: string) => resolveLaw(name).ok;

export function parse(q: string, today: string): ParsedQuery {
  return parseQuery(q, { today, isLaw, isRuling: isNtsNo });
}

export async function runSearch(q: string, opts: SearchOptions): Promise<SearchResponse> {
  const query = parse(q, opts.today);
  switch (query.kind) {
    case "empty":
      return { type: "empty", query };
    case "article": {
      const [article, addenda, rulings] = await Promise.all([
        getArticle(query.law, query.article, query.asOf),
        getAddenda(query.law, query.article),
        findRulings(query.law, query.article, {
          limit: 30,
          // 조문 → 사건 색인에 있는 종류만(예규 · 행정규칙은 조문 색인이 없다)
          // "통칙"처럼 사건이 아닌 종류만 적었으면 거르지 않는다(빈 목록으로 거르면 0건이 된다)
          ...(rulingSources(query.sources) && { sources: rulingSources(query.sources) }),
        }),
      ]);
      if (article.status === "found") {
        article.version.status = liveStatus(article.law, article.version.effectiveDate, opts.today);
        // 화면용: 조문 속 표(<img>…</img>)를 행 단위 줄로
        article.text = readable(article.text);
        if (article.focus) article.focus.text = readable(article.focus.text);
      }
      const upcoming = article.status === "found" && query.asOf >= opts.today ? getUpcoming(query.law, query.article, query.asOf) : [];
      const bsc = bscForArticle(query.law, query.article, query.asOf);
      const exe = exeArticle(article.status === "found" ? article.law : query.law, article.status === "found" ? article.article : query.article);
      return { type: "article", query, article, addenda, rulings, upcoming, bsc, exe };
    }
    case "law":
    {
      const toc = getToc(query.law, query.asOf);
      if (toc.status === "found") toc.version.status = liveStatus(toc.law, toc.version.effectiveDate, opts.today);
      return { type: "law", query, toc };
    }
    case "case":
      return { type: "case", query, results: query.cases.map((c) => findByCaseNo(c.key, c.kind, c.date)) };
    case "keyword":
      return runKeywordSearch(query, opts);
  }
}

export type KeywordQuery = Extract<ParsedQuery, { kind: "keyword" }>;

/**
 * 키워드 검색. 이미 해석한 검색어(낱말 · 종류 · 날짜)를 그대로 받는다 — 낱말을 빼 가며 다시 찾을 때
 * 문자열로 다시 해석하면 처음에 떼어 낸 조건(날짜 · 종류)이 사라진다.
 */
export async function runKeywordSearch(query: KeywordQuery, opts: SearchOptions): Promise<Extract<SearchResponse, { type: "keyword" }>> {
  const terms = [...new Set(query.terms.split(" ").map(compact).filter(Boolean))];
  const want = (s: KeywordSection) =>
    (opts.section ? opts.section === s : true) &&
    (opts.sections ? opts.sections.includes(s) : true) &&
    (query.sources ? s !== "articles" && s !== "annexes" && query.sources.includes(s) : true);
  const limit = opts.limit ?? 20;
  const offset = opts.offset ?? 0;
  const until = query.until ?? opts.until;
  const dates = { ...(query.since && { since: query.since }), ...(until && { until }) };
  const rulings = async (src: RulingSourceKind) => {
    const r = await searchRulings(query.terms, {
      sources: [src],
      limit: offset + limit,
      ...dates,
      ...(opts.tag && { tag: opts.tag }),
      ...(OUTCOMES.includes(opts.outcome as Outcome) && { outcome: opts.outcome as Outcome }),
    });
    return r.status === "found" ? { ...r, hits: r.hits.slice(offset) } : r;
  };
  // 국세법령정보시스템 목록: 심사례, 판례
  const taxlaw = (cls: string[], src: string, lim = limit, off = offset) => {
    const t = searchTaxlaw(terms, { cls, ...dates, ...(opts.outcome && { result: opts.outcome }), ...(opts.tag && { tlaw: opts.tag }), limit: lim, offset: off });
    return { total: t.total, hits: t.hits.map((e) => taxlawHit(src, e)), facets: { tag: t.facets.tlaw, outcome: t.facets.result } };
  };
  // 판례: 국세법령정보시스템 판례(요지 · 국승/국패가 다 있음) + 거기 없는 법제처 판례(법원 출처)를 합친다.
  // 출처로 줄 세우지 않는다 — 두 목록 모두 제목 일치를 먼저, 같은 묶음 안에서는 최신순(법제처에만 있는 판례가 맨 뒤로 밀리지 않게).
  const precMerged = async (): Promise<DocHits | SearchResult> => {
    if (!taxlawListReady()) return rulings("prec");
    const t = taxlaw(["09"], "ntsPrec", 1_000_000, 0);
    const filtered = !!(opts.outcome || opts.tag);
    // 제목 일치는 searchTaxlaw와 같은 기준(제목 · 번호에 낱말이 다 있음)
    const rows = t.hits.map((h) => ({ hit: h, inTitle: terms.every((x) => compact(h.title).includes(x) || compact(h.caseNo).includes(x)) }));
    if (!filtered) {
      const r = await searchRulings(query.terms, { sources: ["prec"], limit: 1_000_000, ...dates });
      if (r.status === "found") {
        // 법제처 목록 안에도 같은 사건이 일련번호만 달리 두 번 있는 경우가 있다(예: 92누3472)
        const seen = new Set<string>();
        for (const h of r.hits) {
          // 같은 사건이 국세법령정보시스템에 있으면 그쪽 한 건만(열면 법제처 본문도 붙는다). 번호만 같은 다른 법원 사건은 남긴다.
          if (taxlawPrecFor(h)) continue;
          const k = `${normalizeCourtNo(h.caseNo) ?? h.caseNo}|${h.date}`;
          if (seen.has(k)) continue;
          seen.add(k);
          rows.push({
            hit: { src: h.src, id: h.id, date: h.date, caseNo: h.caseNo, tag: h.tag, title: h.title, snippet: h.snippet },
            inTitle: h.matched.every((m) => m.in === "title"),
          });
        }
      }
    }
    rows.sort((a, b) => Number(b.inTitle) - Number(a.inTitle) || b.hit.date.localeCompare(a.hit.date));
    return { status: "found", total: rows.length, hits: rows.slice(offset, offset + limit).map((x) => withBody(x.hit)), facets: t.facets, notes: [] };
  };
  const dcsPage = (): DocHits => {
    const t = taxlaw(["05", "06", "07"], "ntsDcs");
    return { status: "found", notes: [], ...t, hits: t.hits.map(withBody) };
  };
  return {
    type: "keyword",
    query,
    // 조문 검색은 오늘 시행본 기준이라 날짜 범위를 준 검색에서는 뺀다.
    ...(want("articles") && !query.since && !query.until && { articles: searchArticles(terms, opts.today, limit, offset) }),
    ...(want("ttSpecialDecc") && { ttSpecialDecc: await rulings("ttSpecialDecc") }),
    ...(want("prec") && { prec: await precMerged() }),
    ...(want("ntsDcs") && taxlawListReady() && { ntsDcs: dcsPage() }),
    ...(want("ntsCgmExpc") && { ntsCgmExpc: searchNts(terms, { ...dates, limit, offset }) }),
    ...(want("expc") && { expc: await rulings("expc") }),
    ...(want("detc") && { detc: await rulings("detc") }),
    ...(want("admrul") && { admrul: searchAdmrul(query.terms, { limit, offset }) }),
    ...(want("bsc") && { bsc: searchBsc(terms, { limit, offset }) }),
    ...(want("exe") && { exe: searchExe(terms, { limit, offset }) }),
    // 별표 · 서식은 오늘 시행본의 제목에서 찾는다
    ...(want("annexes") && !query.since && !query.until && { annexes: annexPage(searchAnnexes(terms, { limit: offset + limit }), offset) }),
  };
}

function annexPage(r: AnnexSearchResult, offset: number): AnnexSearchResult {
  return r.status === "found" ? { ...r, hits: r.hits.slice(offset) } : r;
}

/** "확인할 수 없음"이 난 부분(CLAUDE.md 9: 기록하고 원인을 고친다) */
export function missesOf(r: SearchResponse): { part: string; reason: string; message: string }[] {
  const out: { part: string; reason: string; message: string }[] = [];
  const add = (part: string, x: { status: string; reason?: string; message?: string } | undefined) => {
    if (x && x.status === "not_available") out.push({ part, reason: x.reason ?? "", message: x.message ?? "" });
  };
  if (r.type === "article") {
    add("article", r.article);
    add("addenda", r.addenda);
    add("rulings", r.rulings);
  } else if (r.type === "law") add("toc", r.toc);
  else if (r.type === "case") for (const c of r.results) if (!c.docs.length) out.push({ part: "case", reason: "not_found", message: c.message ?? "" });
  return out;
}
