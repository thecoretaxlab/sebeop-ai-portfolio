// 질문 모드 도구의 조회 부분: 키워드로 자료 찾기 · 번호로 문서 열기 · 조문에 달린 통칙/집행기준 · 행정규칙 · 개정 한 건.
// 검색 모드(src/search)의 함수를 그대로 쓴다 — 직원이 화면에서 보는 것과 모델이 읽는 것이 같은 원문이다.
// 어떤 경우에도 예외를 던지지 않고 found / not_available을 돌려준다(CLAUDE.md 8).
import { getAdmrul, searchAdmrul } from "../corpus/admrul.ts";
import { bscForArticle } from "../corpus/bsc.ts";
import { compact, formatRef, normalizeDate, parseRef, resolveLaw } from "../corpus/corpus.ts";
import { exeForArticle, getExeItem } from "../corpus/exeBase.ts";
import { fetchNtsBody, ntstDcmIdOf } from "../corpus/ntsBody.ts";
import { rulingEntry, type RulingSourceKind } from "../corpus/rulings.ts";
import { fetchTaxlawBody, taxlawEntry } from "../corpus/taxlawList.ts";
import { getAmendment } from "../search/amendment.ts";
import type { DiffLine } from "../search/diff.ts";
import { findByCaseNo, getDocument, SOURCE_LABEL, type Doc, type DocMiss } from "../search/documents.ts";
import { stripKindWords, type SearchSource } from "../search/query.ts";
import { parse, runKeywordSearch, type KeywordSection, type SearchOptions } from "../search/search.ts";

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());
const dash = (ymd: string) => (/^\d{8}$/.test(ymd) ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}` : ymd);
const clip = (s: string, n: number) => {
  const t = s.replace(/[ \t]+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…(이하 생략)` : t;
};

export interface Miss {
  status: "not_available";
  reason: string;
  message: string;
}

// ── search_materials ─────────────────────────────────────────────

export const KINDS = ["조문", "통칙", "집행기준", "예규", "재결례", "판례", "심사례", "해석례", "헌재"] as const;
export type Kind = (typeof KINDS)[number];

const SECTION: Record<Kind, KeywordSection> = {
  조문: "articles",
  통칙: "bsc",
  집행기준: "exe",
  예규: "ntsCgmExpc",
  재결례: "ttSpecialDecc",
  판례: "prec",
  심사례: "ntsDcs",
  해석례: "expc",
  헌재: "detc",
};
/** 검색어의 종류 낱말 → 이 도구의 종류. 행정규칙은 이 도구가 찾지 않아 없다(search_admrul) */
const KIND_OF = Object.fromEntries(KINDS.map((k) => [SECTION[k], k])) as Partial<Record<SearchSource, Kind>>;

export interface MaterialHit {
  kind: Kind;
  /** 조문 · 통칙 · 집행기준은 이름, 예규 · 사건은 번호 */
  number: string;
  date?: string;
  title: string;
  /** 요지 · 본문 앞부분 */
  summary: string;
  outcome?: string;
  /** get_document에 넘기는 값(예규 · 사건) */
  ref?: string;
  /** 낱말을 빼서 찾은 결과면 실제로 든 낱말 */
  matched?: string[];
}

/** 낱말을 빼고 찾은 조합 하나: 남긴 낱말 · 뺀 낱말 · 종류별 건수 */
export interface RelaxCombo {
  matched: string[];
  dropped: string[];
  totals: Partial<Record<Kind, number>>;
}

export type MaterialsResult =
  | {
      status: "found";
      query: string;
      /** 종류별 전체 건수. 낱말을 빼고 찾았으면 결과를 낸 조합들의 합(겹치는 자료를 두 번 셀 수 있다 — 조합별은 relaxed.combos) */
      totals: Partial<Record<Kind, number>>;
      hits: MaterialHit[];
      note: string;
      /** 검색어 속 날짜를 조건으로 읽었거나 until을 줬으면 실제로 쓴 날짜 범위(YYYY-MM-DD) */
      range?: { since?: string; until?: string };
      /** 모든 낱말이 든 자료가 없어 낱말을 일부 빼고 찾았으면 그 사실(어느 낱말까지 썼는지는 hits[].matched) */
      relaxed?: { dropped: number; tried: number; termTotals: Record<string, number>; combos: RelaxCombo[] };
    }
  | Miss;

/** 검색어 속 조문 이름("조세특례제한법 제97조의3", "소법 97조") — 키워드 검색에서는 빼고, 조문은 get_article로 보게 한다.
 *  바로 뒤에 한글이 붙으면("1조원") 조문이 아니다. */
const ARTICLE_REF = /(?:[가-힣ㆍ·]+(?:법|령|규칙)(?:\s?시행령|\s?시행규칙)?\s*)?제?\d+조(?:의\d+)?(?:제?\d+항)?(?:제?\d+호)?(?![가-힣])/g;
const stripArticleRefs = (q: string) => q.replace(ARTICLE_REF, " ").replace(/\s+/g, " ").trim();

/** 낱말 하나로는 뜻이 없는 말. 그대로 두면 낱말 빼기 재검색이 이 말은 지키고 쟁점어를 뺀다(평가 15번). 낱말 단위로만 뗀다(낱말 속 글자 · 조사는 건드리지 않음) */
const FUNCTION_WORDS = new Set(["및", "또는", "등", "것으로", "하지", "않은", "않는", "경우", "여부", "대한", "관한", "따른", "있는", "없는", "한", "후", "보아"]);

export function dropFunctionWords(terms: string[]): { kept: string[]; dropped: string[] } {
  const kept = terms.filter((t) => !FUNCTION_WORDS.has(t));
  // 기능어뿐이면 그대로 둔다(빈 검색어를 만들지 않음)
  if (!kept.length) return { kept: terms, dropped: [] };
  return { kept, dropped: terms.filter((t) => FUNCTION_WORDS.has(t)) };
}

/** n개 중 k개를 고르는 모든 조합(순서 유지) */
function combos<T>(items: T[], k: number): T[][] {
  if (k === 0) return [[]];
  if (items.length < k) return [];
  const [head, ...rest] = items;
  return [...combos(rest, k - 1).map((c) => [head, ...c]), ...combos(rest, k)];
}

/**
 * 낱말 k개를 남기는 조합을, 남긴 낱말이 드문 것부터(= 흔한 낱말을 먼저 뺀다) 늘어놓는다. 드문 낱말이 쟁점어다.
 * 건수 0인 낱말은 어느 조합에도 넣지 않는다(그 낱말이 든 AND 검색은 반드시 0건).
 */
export function relaxCombos(terms: string[], termTotals: Record<string, number>, k: number): string[][] {
  const live = terms.filter((t) => (termTotals[t] ?? 0) > 0);
  const weight = (c: string[]) => c.reduce((s, t) => s + Math.log1p(termTotals[t]), 0);
  return combos(live, k)
    .map((c) => ({ c, w: weight(c) }))
    .sort((a, b) => a.w - b.w)
    .map((x) => x.c);
}

/** 낱말을 빼 가며 다시 찾을 때 검색을 부르는 횟수 상한(낱말별 건수를 재는 검색은 따로, 낱말 하나짜리 조합은 그 결과를 다시 쓴다) */
const RELAX_MAX_CALLS = 10;

/** 끝 글자에 받침이 있으면 a, 없으면 b(은/는 · 을/를 · 이/가). 숫자는 읽는 소리로(1 일 · 3 삼 …) */
const josa = (w: string, a: string, b: string) => {
  const ch = w.trim().slice(-1);
  const c = ch.charCodeAt(0);
  if (c >= 0xac00 && c <= 0xd7a3) return (c - 0xac00) % 28 ? a : b;
  return "013678".includes(ch) && ch !== "" ? a : b;
};
const quoted = (ws: string[], a?: string, b?: string) => ws.map((w) => `'${w}'`).join(" · ") + (a && b ? josa(ws.at(-1) ?? "", a, b) : "");
const sum = (t: Partial<Record<Kind, number>>) => Object.values(t).reduce((s: number, n) => s + (n ?? 0), 0);

export async function searchMaterials(query: string, kinds?: Kind[] | null, until?: string | null): Promise<MaterialsResult> {
  const q = (query ?? "").replace(/\s+/g, " ").trim();
  if (!q) return { status: "not_available", reason: "invalid_input", message: "검색어가 비어 있습니다." };
  // 모르는 종류를 조용히 버리면 남은 종류만 찾고도 '없다'가 된다(모두 모르면 아무 종류도 안 찾는다)
  const unknownKinds = (kinds ?? []).filter((k) => !KINDS.includes(k));
  if (unknownKinds.length) {
    return { status: "not_available", reason: "invalid_input", message: `kinds의 ${quoted(unknownKinds.map(String), "은", "는")} 이 도구의 종류가 아닙니다. ${KINDS.join(" · ")} 중에서 고르세요(행정규칙은 search_admrul).` };
  }
  // 날짜는 normalizeDate를 거친다(lessons 3): "2015.12.31"을 그대로 "YYYYMMDD"와 글자 비교하면 엉뚱한 것이 걸러진다
  if (until && !normalizeDate(until)) {
    return { status: "not_available", reason: "invalid_input", message: `until "${until}"을 날짜로 읽지 못했습니다. YYYY-MM-DD로 적거나 null로 두세요.` };
  }
  until = until ? normalizeDate(until) : undefined;
  const day = today();
  const notes: string[] = [];

  // 1. 검색어 해석은 검색 모드와 같은 규칙(종류 낱말 · 날짜 · '부칙'을 떼어 조건으로). 한 번만 해석하고, 다시 찾을 때는 해석한 조건을 그대로 넘긴다
  //    — 낱말을 빼서 문자열로 다시 해석하면 처음에 떼어 낸 날짜 · 종류가 사라진다.
  let base = q;
  let pq = parse(base, day);
  const ARTICLE_NOTE = "검색어의 조문 이름은 빼고 낱말로 찾았습니다(실제로 쓴 낱말은 query). 그 조문 자체는 get_article로 조회하세요.";
  // "사업자등록 임대개시일 조세특례제한법 제97조의3"처럼 조문 이름이 섞이면 조문 조회로 읽힌다 — 조문 이름은 빼고 낱말로 찾는다
  if (pq.kind === "article" || pq.kind === "law") {
    const stripped = stripArticleRefs(q);
    if (stripped && stripped !== q) {
      base = stripped;
      pq = parse(base, day);
      notes.push(ARTICLE_NOTE);
    }
  }
  const flags = stripKindWords(base);
  const addendaNote = flags.addenda ? "'부칙'은 키워드 검색에서 빠집니다. 부칙 · 적용례 · 경과조치는 get_addenda(law, article)로 조회하세요." : undefined;
  if (pq.kind !== "keyword") {
    const what = pq.kind === "article" || pq.kind === "law" ? "법령 · 조문 이름" : pq.kind === "case" ? "사건 · 예규 번호" : "빈 검색어(종류 낱말 · 날짜 · '부칙'은 조건으로 읽고 뺌)";
    return {
      status: "not_available",
      reason: "not_keyword",
      message: [`"${q}"${josa(q, "은", "는")} 키워드가 아니라 ${what}로 읽힙니다. 조문은 get_article, 번호는 get_document로 조회하세요.`, addendaNote].filter(Boolean).join(" "),
    };
  }

  // 2. 낱말: 키워드로 읽혔어도 낱말 사이에 조문 이름이 있으면 뺀다 · 기능어를 뗀다
  let terms = pq.terms.split(" ").filter(Boolean);
  const noRefs = stripArticleRefs(pq.terms);
  if (noRefs !== pq.terms) {
    if (!noRefs) {
      return { status: "not_available", reason: "not_keyword", message: [`"${q}"에는 조문 이름 말고 찾을 낱말이 없습니다. 조문은 get_article로 조회하세요.`, addendaNote].filter(Boolean).join(" ") };
    }
    terms = noRefs.split(" ");
    if (!notes.includes(ARTICLE_NOTE)) notes.push(ARTICLE_NOTE);
  }
  const fw = dropFunctionWords(terms);
  terms = fw.kept;
  if (fw.dropped.length) notes.push(`기능어 ${quoted(fw.dropped, "은", "는")} 검색어에서 뺐습니다.`);

  // 3. 종류: kinds가 이긴다. kinds가 없으면 검색어의 종류 낱말로 좁힌다 — 어느 쪽이든 종류 낱말은 검색 낱말이 아니다
  const asked = kinds?.length ? kinds.filter((k) => KINDS.includes(k)) : undefined;
  const fromWords = [...new Set((pq.sources ?? []).map((s) => KIND_OF[s]).filter((k): k is Kind => !!k))];
  const want: Kind[] = asked ?? (fromWords.length ? fromWords : [...KINDS]);
  if (flags.kindWords.length) {
    const ws = flags.kindWords;
    notes.push(
      asked
        ? `${quoted(ws, "은", "는")} 종류 낱말이라 검색어에서 뺐습니다(종류는 kinds로 지정 — 이번 검색: ${want.join(" · ")}).`
        : fromWords.length
          ? `검색어의 ${quoted(ws, "을", "를")} 종류로 읽어 ${want.join(" · ")}만 찾았습니다. 종류는 검색어 대신 kinds로 지정하세요.`
          : `${quoted(ws, "은", "는")} 이 도구가 찾지 않는 종류(행정규칙 — search_admrul)의 낱말이라 검색어에서 뺐습니다.`,
    );
  }

  // 4. 날짜: 검색어 속 날짜(연도 = 그해, 날짜 = 그날까지)와 until 중 이른 쪽. until만 준 검색은 지금처럼 조문도 찾는다(오늘 시행본)
  const since = pq.since;
  const qUntil = pq.until && until && until < pq.until ? until : pq.until;
  const lastDay = qUntil ?? until;
  if (pq.since && pq.until) notes.push(`검색어의 연도를 ${pq.since}~${pq.until}에 나온 예규 · 사건 범위로 봤습니다(조문 · 별표는 날짜 검색에서 뺌). 그해 자료로 좁히려던 것이 아니면 연도를 빼고 다시 찾으세요.`);
  else if (pq.until) notes.push(`검색어의 날짜를 ${pq.until} 이전 예규 · 사건만 찾는 조건으로 봤습니다(조문 · 별표는 날짜 검색에서 뺌). 그런 뜻이 아니면 날짜를 빼고 다시 찾으세요.`);
  if (addendaNote) notes.push(addendaNote);
  const range = since || lastDay ? { ...(since && { since }), ...(lastDay && { until: lastDay }) } : undefined;
  const scope = `${want.join(" · ")}${range ? `, ${range.since ?? ""}~${range.until ?? ""}` : ""}`;
  const fromDate = since?.replaceAll("-", "");
  const toDate = lastDay?.replaceAll("-", "");
  const inRange = (date: string) => (!toDate || (!!date && date <= toDate)) && (!fromDate || (!!date && date >= fromDate));

  const opts: SearchOptions = { today: day, limit: 12, sections: want.map((k) => SECTION[k]), ...(until && { until }) };
  const per = asked || fromWords.length ? 10 : 4;
  const search = async (ts: string[]) =>
    collect(await runKeywordSearch({ kind: "keyword", terms: ts.join(" "), ...(since && { since }), ...(qUntil && { until: qUntil }) }, opts), want, per, inRange);

  // 5. 모든 낱말로 먼저 찾는다
  let { hits, totals } = await search(terms);
  let relaxed: Extract<MaterialsResult, { status: "found" }>["relaxed"];
  // 6. 모든 낱말이 든 자료가 없으면 낱말을 빼 가며 찾는다. 모델이 긴 검색어를 써서 0건을 받고 포기하는 일을 막는다.
  //    흔한 낱말을 먼저 빼고(드문 낱말이 쟁점어), 어느 자료에도 없는 낱말은 바로 뺀다.
  if (!hits.length && terms.length > 1) {
    const single = new Map<string, Collected>();
    const termTotals: Record<string, number> = {};
    for (const t of terms) {
      const got = await search([t]);
      single.set(t, got);
      termTotals[t] = sum(got.totals);
    }
    const live = terms.filter((t) => termTotals[t] > 0);
    const zero = terms.filter((t) => !(termTotals[t] > 0));
    let tried = 0;
    let level: { matched: string[]; got: Collected }[] = [];
    let k = zero.length ? live.length : live.length - 1;
    for (; k >= 1; k--) {
      level = [];
      for (const c of relaxCombos(terms, termTotals, k)) {
        if (k > 1 && tried >= RELAX_MAX_CALLS) break;
        tried++;
        const got = k === 1 ? single.get(c[0])! : await search(c);
        if (got.hits.length) level.push({ matched: c, got });
      }
      if (level.length) break;
      // 상한에 걸리면 사이 단계는 건너뛰고 낱말 하나짜리(이미 찾아 둔 것)로
      if (tried >= RELAX_MAX_CALLS && k > 2) k = 2;
    }
    if (level.length) {
      // 조합은 드문 낱말을 남긴 것부터라, 그 순서대로 종류마다 per건까지 싣는다
      const seen = new Set<string>();
      const shown: Partial<Record<Kind, number>> = {};
      totals = {};
      for (const { matched, got } of level) {
        for (const [kind, n] of Object.entries(got.totals)) totals[kind as Kind] = (totals[kind as Kind] ?? 0) + (n ?? 0);
        for (const h of got.hits) {
          const key = h.ref ?? `${h.kind}|${h.number}`;
          if (seen.has(key) || (shown[h.kind] ?? 0) >= per) continue;
          seen.add(key);
          shown[h.kind] = (shown[h.kind] ?? 0) + 1;
          hits.push({ ...h, matched });
        }
      }
      relaxed = {
        dropped: terms.length - k,
        tried,
        termTotals,
        combos: level.map(({ matched, got }) => ({
          matched,
          dropped: terms.filter((t) => !matched.includes(t)),
          totals: Object.fromEntries(Object.entries(got.totals).filter(([, n]) => n)) as Partial<Record<Kind, number>>,
        })),
      };
      notes.push(
        `"${terms.join(" ")}"의 낱말이 모두 든 자료는 없어(그 낱말 전부로 먼저 찾음), 낱말을 ${relaxed.dropped}개 뺀 검색 결과입니다. ` +
          `흔한 낱말부터 뺐고(낱말별 건수는 relaxed.termTotals), 각 결과의 matched가 실제로 든 낱말입니다. ` +
          (zero.length ? `${quoted(zero, "은", "는")} 찾은 범위(${scope})의 자료 어디에도 없는 낱말입니다. ` : "") +
          "쟁점과 맞는지 확인하고, 다른 낱말로도 찾아보세요.",
      );
    }
  }
  if (!hits.length) {
    return {
      status: "not_available",
      reason: "no_match",
      message: [
        terms.length > 1
          ? `"${terms.join(" ")}"의 낱말이 모두 든 자료가 없고, 낱말을 빼 가며 찾아도 없습니다(${scope}).`
          : `"${terms[0]}"${josa(terms[0], "이", "가")} 든 자료가 없습니다(${scope}).`,
        "법령 · 예규가 쓰는 용어로 바꿔 다시 찾으세요. 0건은 자료가 없다는 근거가 아닙니다.",
        ...notes,
      ].join(" "),
    };
  }
  return {
    status: "found",
    query: terms.join(" "),
    totals,
    hits,
    ...(range && { range }),
    ...(relaxed && { relaxed }),
    note: [...notes, "요지만 실었습니다. 근거로 쓰려면 get_document(ref)로 원문을 열어 확인하세요. 조문은 오늘 시행본에서 찾은 것이니 기준일 시행본은 get_article로 확인하세요."].join(" "),
  };
}

type Collected = { hits: MaterialHit[]; totals: Partial<Record<Kind, number>> };

/** 키워드 검색 결과에서 원하는 종류의 자료를 모은다 */
function collect(r: Awaited<ReturnType<typeof runKeywordSearch>>, want: Kind[], per: number, inRange: (date: string) => boolean): Collected {
  const hits: MaterialHit[] = [];
  const totals: Partial<Record<Kind, number>> = {};
  for (const kind of want) {
    const sec: any = (r as any)[SECTION[kind]];
    if (!sec || sec.status === "not_available") continue;
    totals[kind] = sec.total ?? 0;
    const rows: any[] = sec.hits ?? [];
    if (kind === "조문") {
      for (const h of rows.slice(0, per)) hits.push({ kind, number: `${h.law} ${h.article}`, title: h.title, summary: clip(h.snippet, 300) });
    } else if (kind === "통칙") {
      for (const h of rows.slice(0, per)) hits.push({ kind, number: `${h.law} 기본통칙 ${h.no}`, title: h.title, summary: clip(h.text, 900) });
    } else if (kind === "집행기준") {
      for (const h of rows.slice(0, per)) {
        const it = getExeItem(h.sn, undefined, h.bookTitle);
        hits.push({ kind, number: `${h.law} 집행기준 ${h.no}`, title: h.title, summary: clip(it.status === "found" ? it.item.text : h.snippet, 900) });
      }
    } else if (kind === "예규") {
      for (const h of rows.filter((x) => inRange(x.date)).slice(0, per)) {
        hits.push({ kind, number: h.caseNo, date: dash(h.date), title: h.title, summary: clip(h.gist ?? "(요지를 받아 두지 않음 — get_document로 열면 본문을 받아 옵니다)", 700), ref: `ntsCgmExpc:${h.id}` });
      }
    } else {
      for (const h of rows.filter((x) => inRange(x.date)).slice(0, per)) {
        const summary = h.src === "ntsPrec" || h.src === "ntsDcs" ? taxlawEntry(h.id)?.gist : rulingEntry(h.src as RulingSourceKind, h.id)?.summary;
        hits.push({ kind, number: h.caseNo, date: dash(h.date), title: h.title, summary: clip(summary || h.snippet || "", 700), ...(h.outcome && { outcome: h.outcome }), ref: `${h.src}:${h.id}` });
      }
    }
  }
  return { hits, totals };
}

// ── get_document ─────────────────────────────────────────────────

const DOC_SOURCES = Object.keys(SOURCE_LABEL);
/** 이유 · 전문은 이만큼(글자)까지. 넘으면 cutLong이 덜 중요한 부분부터 뺀다. */
const LONG_MAX = 18_000;
/** 구조 표지를 못 찾았을 때 앞에 남길 글자(나머지는 뒤) */
const LONG_HEAD = 8_000;
const SHORT_MAX = 4_000;
/** 재결례 이유에서 먼저 남길 몫: 처분개요(맨 앞) · 쟁점(심리 및 판단 첫머리) · 판단이 길 때 끝(결론) */
const FACTS_MIN = 3_000;
const ISSUE_MIN = 1_500;
const CONCLUSION = 4_000;
/** 결정 뒤 별지가 이보다 짧으면 따로 떼지 않는다 */
const APPENDIX_MIN = 1_000;
/** 자르는 자리를 문장 끝으로 옮길 때 찾는 범위 */
const SNAP = 300;

export interface Cut {
  text: string;
  /** 뺀 부분과 글자 수(원문 기준) */
  omitted: { where: string; chars: number }[];
  /** 구조 표지 없이 글자 수로만 잘랐으면 true */
  byLength: boolean;
}

/** 문장 끝("다." · 줄바꿈) — 재결례 이유는 95%가 줄바꿈 없는 한 덩어리라 "다."가 거의 유일한 경계다 */
const SENTENCE_END = /다\.\s*|\n+/;

/** text[from, to)에서 re에 맞는 곳들(위치는 text 기준, end는 맞은 글 바로 뒤) */
const matches = (text: string, re: RegExp, from = 0, to = text.length) =>
  [...text.slice(from, to).matchAll(new RegExp(re.source, "g"))].map((m) => ({ at: from + m.index!, end: from + m.index! + m[0].length }));

/** 자르는 자리 pos를 바로 앞(SNAP 안, floor 아래로는 안 감) 문장 끝으로 당긴다. 없으면 그대로. */
const snapBack = (text: string, pos: number, floor: number) => matches(text, SENTENCE_END, Math.max(floor, pos - SNAP), pos).at(-1)?.end ?? pos;

/** 남길 꼬리의 시작 pos를 바로 뒤(SNAP 안) 문장 끝 다음으로 민다 — 꼬리가 문장 가운데서 시작하지 않게. 없으면 그대로. */
const snapForward = (text: string, pos: number, ceil: number) => matches(text, SENTENCE_END, pos, Math.min(ceil, pos + SNAP))[0]?.end ?? pos;

/**
 * 긴 이유 · 전문을 LONG_MAX 안으로 줄인다. 재결례 이유는 "처분개요 → 청구인 주장 · 처분청 의견 → 심리 및 판단(쟁점 · 관련 법령 ·
 * 사실관계 및 판단) → 결론 → 별지" 순서라, 판단을 먼저 남기고 별지 → 주장 · 의견 → 관련 법령 순으로 뺀다.
 * 앞 8,000 · 뒤 10,000자만 남기면 긴 이유의 1/3에서 판단 시작이 빠졌다(lessons 25). 판례 전문 등 표지를 못 찾으면 앞 · 뒤를 남긴다.
 */
export function cutLong(label: string, text: string): Cut {
  if (text.length <= LONG_MAX) return { text, omitted: [], byLength: false };
  const marks = label === "이유" ? reasonMarks(text) : undefined;
  if (!marks) {
    const head = snapBack(text, LONG_HEAD, 0);
    const tail = snapForward(text, text.length - (LONG_MAX - LONG_HEAD), text.length);
    return { text: `${text.slice(0, head)}${gap("가운데", tail - head)}${text.slice(tail)}`, omitted: [{ where: "가운데", chars: tail - head }], byLength: true };
  }
  // 조각: A 처분개요 · 주장 · 의견 / B 쟁점 · 관련 법령 / C 사실관계 및 판단 · 결론 / D 결정 뒤 별지(대개 관련 법령 원문)
  const { judge, facts, end } = marks;
  const A = { from: 0, to: judge };
  const B = { from: judge, to: facts };
  const C = { from: facts, to: end };
  const D = { from: end, to: text.length };
  const len = (p: { from: number; to: number }) => p.to - p.from;
  // 몫 나누기: 처분개요 · 쟁점의 최소 몫을 떼어 두고 판단(C)에 먼저 준 뒤, 남는 자리를 B → A → D 순으로
  let a = Math.min(len(A), FACTS_MIN);
  let b = Math.min(len(B), ISSUE_MIN);
  const c = Math.min(len(C), LONG_MAX - a - b);
  let left = LONG_MAX - a - b - c;
  const take = (want: number) => {
    const n = Math.min(want, left);
    left -= n;
    return n;
  };
  b += take(len(B) - b);
  a += take(len(A) - a);
  const d = take(len(D));

  const omitted: Cut["omitted"] = [];
  let out = "";
  /** p의 앞 n자를 남기고(문장 끝에서) 나머지를 뺀다. where는 실제 자른 자리로 정한다. */
  const keepHead = (p: { from: number; to: number }, n: number, where: (cut: number) => string) => {
    if (n >= len(p)) return void (out += text.slice(p.from, p.to));
    const cut = snapBack(text, p.from + n, p.from);
    out += text.slice(p.from, cut);
    omitted.push({ where: where(cut), chars: p.to - cut });
    out += gap(where(cut), p.to - cut);
  };
  const claim = text.slice(0, judge).search(/청구(?:인|법인)?\s*주장/);
  keepHead(A, a, (cut) => (marks.bySalpi ? "'살피건대' 앞부분 중" : claim >= 0 && cut >= claim ? "청구인 주장 · 처분청 의견 중" : "처분개요 · 청구인 주장 · 처분청 의견 중"));
  const laws = text.slice(judge, facts).search(/관련\s*법령/);
  keepHead(B, b, (cut) => (laws >= 0 && cut >= judge + laws ? "관련 법령 중" : "쟁점 · 관련 법령 중"));
  if (c >= len(C)) out += text.slice(C.from, C.to);
  else {
    const head = snapBack(text, C.from + c - CONCLUSION, C.from);
    const tail = snapForward(text, C.to - CONCLUSION, C.to);
    omitted.push({ where: "판단 가운데", chars: tail - head });
    out += `${text.slice(C.from, head)}${gap("판단 가운데", tail - head)}${text.slice(tail, C.to)}`;
  }
  keepHead(D, d, () => "결정 뒤 별지 중");
  return { text: out, omitted, byLength: false };
}

const gap = (where: string, chars: number) => `\n\n…(${where} ${chars.toLocaleString()}자 생략)…\n\n`;

/**
 * 재결례 이유의 구조 표지(전수 조사: 18,000자 넘는 3,675건 중 '사실관계 및 판단'이 마지막 '심리 및 판단' 뒤에 있는 것 3,570건).
 * judge: 마지막 "심리 및 판단" — 이유가 통째로 되풀이된 자료(같은 '처분개요'가 여러 번)가 있어 마지막 것을 쓴다.
 * facts: 그 뒤 첫 "사실관계 및 판단"(판단 본론). end: 마지막 "주문과 같이 결정한다." 뒤 — 그 뒤에 긴 별지가 붙은 것이 절반이다.
 * 두 표지가 다 없으면 마지막 "살피건대"를 판단 시작으로, 그것도 없으면 undefined(글자 수로 자른다).
 */
function reasonMarks(text: string): { judge: number; facts: number; end: number; bySalpi: boolean } | undefined {
  const judgeAt = matches(text, /심리\s*및\s*판단/).at(-1)?.at;
  const factsAt = matches(text, /사실관계\s*(?:및|와)\s*판단/, judgeAt ?? 0)[0]?.at ?? matches(text, /사실관계\s*(?:및|와)\s*판단/)[0]?.at;
  const salpi = judgeAt === undefined && factsAt === undefined ? matches(text, /살피건대/).at(-1)?.at : undefined;
  const facts = factsAt ?? judgeAt ?? salpi;
  if (facts === undefined) return undefined;
  const judge = judgeAt !== undefined && judgeAt <= facts ? judgeAt : facts;
  const done = matches(text, /주문과\s*같이\s*결정한다\.?/, facts).at(-1);
  const end = done && text.length - done.end >= APPENDIX_MIN ? done.end : text.length;
  return { judge, facts, end, bySalpi: salpi !== undefined };
}

export interface OpenedDoc {
  kind: string;
  number: string;
  date: string;
  title: string;
  outcome?: string;
  /** 판단 이유까지 본 것인가. 본문 파일이 있어도 이유 칸이 비었으면 false(Doc.hasBody는 "본문 파일을 받아 뒀는가") — 도구 기록 opened · openedGist가 이것을 따른다 */
  hasBody: boolean;
  sections: { label: string; text: string }[];
  note?: string;
}

export type DocumentResult =
  | {
      status: "found";
      docs: OpenedDoc[];
      /** 같은 번호가 여러 해에 있어(옛 예규 · 기재부 해석) 열지 않고 고르게 한 목록 — 날짜나 ref로 다시 연다 */
      candidates?: { number: string; date: string; title: string; ref: string }[];
      note?: string;
    }
  | Miss;

/** 문서 한 건을 연다. 본문을 받아 두지 않았으면 그 한 건만 국세법령정보시스템에서 받아 저장한다(화면에서 열 때와 같다). */
async function open(src: string, id: string): Promise<Doc | DocMiss> {
  let d = getDocument(src, id);
  if (d.status === "found" && !d.hasBody && d.taxlawId && (await fetchTaxlawBody(d.taxlawId)).ok) d = getDocument(src, id);
  const dcm = d.status === "found" && d.src === "ntsCgmExpc" && !d.hasBody ? ntstDcmIdOf(d.link) : undefined;
  if (dcm && (await fetchNtsBody(id, dcm)).ok) d = getDocument(src, id);
  return d;
}

/** 판단 이유가 담기는 칸: 재결례 · 해석례는 "이유", 판례 · 헌재 · 심사례는 "전문". 예규는 회신이 본론이라 따지지 않는다. */
const REASON_LABEL: Partial<Record<string, string>> = { ttSpecialDecc: "이유", expc: "이유", prec: "전문", detc: "전문", ntsPrec: "전문", ntsDcs: "전문" };
/** 법제처 자료의 빈 칸: '(내용없음)' · 틀 자리표시('@f_str2#'). 재결례 이유의 2.1%가 이렇다(전수 조사, 2026-10-05). */
const isBlank = (text: string) => {
  const c = text.replace(/@f_\w*#/g, "").replace(/\s/g, "");
  return !c || /^\(?내용없음\)?$/.test(c);
};
/** 이 글자 수(공백 뺌)보다 짧은 이유는 짧다고 알린다(취하 통지 · 한 줄 기각) */
const REASON_SHORT = 100;

function shape(d: Doc): OpenedDoc {
  const omitted: Cut["omitted"] = [];
  let byLength = false;
  const sections = d.sections
    .filter((s) => !isBlank(s.text))
    .map((s) => {
      if (s.label === "이유" || s.label === "전문") {
        const c = cutLong(s.label, s.text);
        omitted.push(...c.omitted.map((o) => ({ ...o, where: `${s.label}의 ${o.where}` })));
        byLength ||= c.byLength;
        return { label: s.label, text: c.text };
      }
      if (s.text.length <= SHORT_MAX) return { label: s.label, text: s.text };
      omitted.push({ where: `${s.label} 뒷부분`, chars: s.text.length - SHORT_MAX });
      return { label: s.label, text: `${s.text.slice(0, SHORT_MAX)}…(이하 생략)` };
    });
  // 본문 파일이 있어도 이유 칸이 비었으면 판단 이유를 본 것이 아니다(lessons 26). 국세법령정보시스템 문서(d.source)는
  // 전문 대신 결정 칸에 본문이 오기도 해서, 칸이 아예 없는 것은 따지지 않고 빈 표시만 따진다.
  const label = REASON_LABEL[d.src];
  const reason = label ? d.sections.find((s) => s.label === label) : undefined;
  const emptyReason = !!label && d.hasBody && (reason ? isBlank(reason.text) : !d.source);
  const reasonLen = reason && !emptyReason ? reason.text.replace(/\s/g, "").length : undefined;
  const josa = label === "이유" ? "가" : "이";
  const notes = [
    !d.hasBody && "본문을 받아 두지 못해 목록 정보(제목 · 요지)만 있습니다. 이 문서의 판단 이유는 확인할 수 없습니다.",
    emptyReason &&
      `${label} 본문이 비어 있습니다(법제처 자료 결함: ${reason ? "'(내용없음)' · 틀 자리표시뿐" : `${label} 칸이 없음`}). 주문 · 요지 등 남은 칸만 있고 판단 이유는 확인할 수 없습니다.`,
    reasonLen !== undefined && reasonLen < REASON_SHORT && `${label}${josa} ${reasonLen}자로 매우 짧습니다(취하 · 각하 등 간단한 결정일 수 있음).`,
    d.sections.some((s) => /\?{3,}/.test(s.text)) && "일부 기호(①② 같은 원문자 등)가 자료에서 '????'로 깨져 있어 그 자리의 번호 · 기호는 확인할 수 없습니다.",
    omitted.length &&
      `긴 본문의 일부를 생략했습니다: ${omitted.map((o) => `${o.where} ${o.chars.toLocaleString()}자`).join(", ")}${byLength ? (label === "이유" ? "(구조 표지를 찾지 못해 글자 수로 잘랐습니다)" : "(문서 구조를 보지 않고 글자 수로 앞 · 뒤만 남겼습니다)") : ""}. 생략된 부분의 내용은 확인하지 못한 것입니다.`,
  ].filter(Boolean);
  return {
    kind: SOURCE_LABEL[d.src],
    number: d.caseNo,
    date: dash(d.date),
    title: d.title,
    ...(d.outcome && { outcome: d.outcome }),
    hasBody: d.hasBody && !emptyReason,
    sections,
    ...(notes.length && { note: notes.join(" ") }),
  };
}

const MAX_DOCS = 3;

export async function openDocuments(ref: string): Promise<DocumentResult> {
  const s = (ref ?? "").trim();
  if (!s) return { status: "not_available", reason: "invalid_input", message: "번호가 비어 있습니다." };
  // 검색 결과의 ref("src:id")
  const m = s.match(/^([A-Za-z]+):(.+)$/);
  if (m && DOC_SOURCES.includes(m[1])) {
    const d = await open(m[1], m[2]);
    return d.status === "found" ? { status: "found", docs: [shape(d)] } : { status: "not_available", reason: d.reason, message: d.message };
  }
  const q = parse(s, today());
  if (q.kind !== "case") {
    return { status: "not_available", reason: "unparseable_ref", message: `"${s}"를 사건번호 · 예규 번호로 읽지 못했습니다. 번호를 모르면 search_materials로 찾은 뒤 결과의 ref를 넘기세요.` };
  }
  const found = q.cases.map((c) => findByCaseNo(c.key, c.kind, c.date));
  const list = found.flatMap((f) => f.docs);
  if (!list.length) {
    return { status: "not_available", reason: "not_found", message: found.map((f) => f.message).filter(Boolean).join(" ") || `${s}를 받아 둔 목록에서 찾지 못했습니다.` };
  }
  // 같은 번호가 여러 해에 있으면(옛 예규 번호 · "재산세제과-720" 같은 기재부 해석) 다 열지 않고 목록만 준다 — 날짜 없이 세 건을 다 열면 글만 길어진다(2026-10-06)
  const dates = new Set(list.map((x) => x.date));
  if (list.length > 1 && dates.size > 1 && !q.cases.some((c) => c.date)) {
    const candidates = list.slice(0, 10).map((x) => ({ number: x.caseNo, date: dash(x.date), title: x.title, ref: `${x.src}:${x.id}` }));
    return {
      status: "found",
      docs: [],
      candidates,
      note: `같은 번호의 문서가 ${list.length}건입니다(옛 예규 번호 · 기재부 해석 번호는 해마다 다시 매깁니다). 날짜를 같이 적거나(예: "${list[0].caseNo}, ${dash(list[0].date)}") candidates의 ref로 한 건을 여세요.`,
    };
  }
  const docs: OpenedDoc[] = [];
  for (const x of list.slice(0, MAX_DOCS)) {
    const d = await open(x.src, x.id);
    if (d.status === "found") docs.push(shape(d));
  }
  if (!docs.length) return { status: "not_available", reason: "not_found", message: `${s}를 열지 못했습니다.` };
  const note =
    list.length > 1
      ? `같은 번호의 문서가 ${list.length}건입니다(옛 예규 번호는 해마다 다시 매깁니다): ${list.map((x) => `${x.caseNo} ${dash(x.date)}`).join(", ")}. 날짜를 같이 적으면 그 한 건만 엽니다.`
      : undefined;
  return { status: "found", docs, ...(note && { note }) };
}

// ── get_interpretations ──────────────────────────────────────────

const MAX_ITEMS = 15;
const ITEM_MAX = 2_500;

export type InterpretationsResult =
  | {
      status: "found";
      bsc: { edition?: string; items: { number: string; title: string; text: string }[]; message?: string };
      exe: { items: { number: string; title: string; text: string; edition: string }[]; message?: string };
      note?: string;
    }
  | Miss;

export function interpretations(law: string, article: string, asOf: string): InterpretationsResult {
  const b = bscForArticle(law, article, asOf);
  const e = exeForArticle(law, article);
  const bscItems = b.status === "found" ? b.items.slice(0, MAX_ITEMS).map((it) => ({ number: `${it.law} 기본통칙 ${it.no}`, title: it.title, text: clip(it.text, ITEM_MAX) })) : [];
  const exeItems =
    e.status === "found"
      ? e.hits.slice(0, MAX_ITEMS).map((h) => {
          const it = getExeItem(h.sn, undefined, h.bookTitle);
          return { number: `${h.law} 집행기준 ${h.no}`, title: h.title, text: clip(it.status === "found" ? it.item.text : h.snippet, ITEM_MAX), edition: `${h.rgtYr}년 판` };
        })
      : [];
  // 0건이면 판 이름까지 든 "그 조문에 대한 항목이 없습니다"(exeForArticle의 notes)를 그대로 넘긴다
  const exeMessage = e.status !== "found" ? e.message : exeItems.length ? undefined : (e.notes[0] ?? "이 조문에 달린 집행기준이 없습니다.");
  if (!bscItems.length && !exeItems.length) {
    const why = [b.status !== "found" ? b.message : "이 조문에 달린 기본통칙이 없습니다.", exeMessage].join(" ");
    return { status: "not_available", reason: "no_interpretations", message: why };
  }
  const more = (b.status === "found" && b.items.length > MAX_ITEMS) || (e.status === "found" && e.hits.length > MAX_ITEMS);
  const byDecree = e.status === "found" && exeItems.length > 0 && /시행령$/.test(e.law);
  return {
    status: "found",
    bsc: { ...(b.status === "found" && { edition: `${b.edition}년 판(기준일 판)` }), items: bscItems, ...(b.status !== "found" && { message: b.message }) },
    exe: { items: exeItems, ...(exeMessage && { message: exeMessage }) },
    note: `집행기준은 최신 판입니다(기준일 당시 판이 아닐 수 있음). 통칙 · 집행기준은 과세관청의 해석 기준이며 법원을 구속하지 않습니다.${byDecree ? " 시행령 조문은 집행기준 번호의 둘째 마디(법 조문-시행령 조문-일련번호)로 이었습니다." : ""}${more ? ` 항목이 많아 ${MAX_ITEMS}건까지만 실었습니다.` : ""}`,
  };
}

// ── search_admrul · get_admrul (행정규칙: 국세청 훈령 · 고시 등) ─────────────
// 과세관청의 절차(해석 신청 · 각종 신청의 요건 · 기한 · 효력)는 법령이 아니라 훈령 · 고시에 있다. 평가 15번 비교에서 답들이
// 그 절차를 권하면서 요건 · 효력을 적지 못했다(행정규칙을 읽는 도구가 없었음). 조회는 검색 모드와 같은 admrul.ts.

/** 본문 · 부칙을 모델에 넘기는 상한(글자) */
const ADMRUL_TEXT_MAX = 6_000;
const ADMRUL_ADDENDA_MAX = 2_000;
const ADMRUL_NOTE =
  "행정규칙(훈령 · 고시)은 과세관청 내부의 사무 처리 기준으로, 원칙적으로 법원과 납세자를 구속하지 않습니다(법령의 위임을 받아 그 내용을 보충하는 고시 등은 다를 수 있음). 근거로 쓸 때는 그 성격과 시행일을 함께 밝히세요.";

export type AdmrulSearchToolResult =
  | {
      status: "found";
      query: string;
      total: number;
      hits: { id: string; name: string; kind: string; org: string; effective: string; issued: string; current: boolean; abolished?: string; snippet: string }[];
      note: string;
    }
  | Miss;

export function admrulSearch(query: string, asOf?: string | null): AdmrulSearchToolResult {
  const q = (query ?? "").replace(/\s+/g, " ").trim();
  if (!q) return { status: "not_available", reason: "invalid_input", message: "검색어가 비어 있습니다." };
  const date = asOf ? normalizeDate(asOf) : undefined;
  if (asOf && !date) return { status: "not_available", reason: "invalid_input", message: `as_of "${asOf}"을 날짜로 읽지 못했습니다. YYYY-MM-DD로 적거나 null로 두세요.` };
  const r = searchAdmrul(q, { limit: 10, ...(date && { asOf: date }) });
  if (r.status !== "found") return { status: "not_available", reason: r.reason, message: r.message };
  if (!r.total) return { status: "not_available", reason: "no_match", message: [...r.notes, "다른 낱말(규칙 이름의 일부 · 절차 이름)로 다시 찾으세요."].join(" ") };
  return {
    status: "found",
    query: q,
    total: r.total,
    hits: r.hits.map((h) => ({
      id: h.id,
      name: h.name,
      kind: h.kind,
      org: h.org,
      effective: dash(h.effective),
      issued: dash(h.issued),
      current: h.current,
      ...(h.abolished && { abolished: dash(h.abolished) }),
      snippet: h.snippet,
    })),
    note: [...r.notes, `${r.total > r.hits.length ? `${r.total}건 중 ${r.hits.length}건만 실었습니다. ` : ""}원문은 get_admrul(id, 조문, as_of)로 여세요.`, ADMRUL_NOTE].join(" "),
  };
}

export type AdmrulToolResult =
  | {
      status: "found";
      id: string;
      serial: string;
      name: string;
      kind: string;
      org: string;
      /** 고른 버전의 시행일 · 발령일(YYYY-MM-DD) */
      effective: string;
      issued: string;
      current: boolean;
      abolished?: string;
      /** 조문을 지정했으면 그 조문들 */
      articles?: { article: string; text: string }[];
      /** 조문을 지정하지 않았으면 목차와 앞부분 */
      toc?: string[];
      text?: string;
      addenda: string;
      /** 제개정이유 원문(있을 때) — 지역 지정 공고처럼 조문이 없는 규칙은 내용이 여기에 있다 */
      reason?: string;
      link: string;
      note: string;
    }
  | Miss;

const ADMRUL_REASON_MAX = 3_000;

/** "제18조, 제20조의2" · "18조" → ["제18조", "제20조의2"] */
const articleLabels = (s: string) => [...new Set([...s.matchAll(/제?\s*(\d+)\s*조(?:\s*의\s*(\d+))?/g)].map((m) => `제${Number(m[1])}조${m[2] ? `의${Number(m[2])}` : ""}`))];

/** 행정규칙 한 건을 기준일 시행본으로. rule은 행정규칙ID · 일련번호 · 이름. article은 "제N조"(여럿이면 쉼표로) 또는 null(목차 + 앞부분). */
export function admrulArticles(rule: string, article?: string | null, asOf?: string | null): AdmrulToolResult {
  const key = (rule ?? "").trim();
  if (!key) return { status: "not_available", reason: "invalid_input", message: "행정규칙 이름이나 ID가 비어 있습니다." };
  const date = asOf ? normalizeDate(asOf) : undefined;
  if (asOf && !date) return { status: "not_available", reason: "invalid_input", message: `as_of "${asOf}"을 날짜로 읽지 못했습니다. YYYY-MM-DD로 적거나 null로 두세요.` };
  const wanted = article ? articleLabels(article) : [];
  if (article && !wanted.length) return { status: "not_available", reason: "invalid_input", message: `조문 "${article}"을 읽지 못했습니다. "제59조" · "제59조, 제59조의2"처럼 적으세요.` };

  // 이름이면 이름(어느 버전의 이름이든)으로 규칙을 찾는다. 이름이 같은 규칙이 하나가 아니면 고르지 않는다.
  let id = key;
  if (!/^\d+$/.test(key)) {
    const s = searchAdmrul(key, { currentOnly: false, limit: 50 });
    const hits = s.status === "found" ? s.hits : [];
    const exact = hits.filter((h) => compact(h.name) === compact(key));
    const pick = exact.length === 1 ? exact[0] : !exact.length && hits.length === 1 ? hits[0] : undefined;
    if (!pick) {
      return {
        status: "not_available",
        reason: hits.length ? "ambiguous_rule" : "not_found",
        message: hits.length
          ? `"${key}"에 맞는 행정규칙이 여럿입니다: ${hits.slice(0, 8).map((h) => `${h.name}(id ${h.id})`).join(", ")}. id로 다시 여세요.`
          : `"${key}"이라는 행정규칙을 받아 둔 목록에서 찾지 못했습니다. search_admrul로 이름을 찾은 뒤 id로 여세요.`,
      };
    }
    id = pick.id;
  }
  const r = getAdmrul(id, date);
  if (r.status !== "found") return { status: "not_available", reason: r.reason, message: r.message };

  const notes = [...r.notes];
  const units = r.articles.map((t) => ({ label: t.match(/^\s*(제\d+조(?:의\d+)?)/)?.[1], text: t.trim() }));
  const at = `「${r.name}」(${dash(r.effective)} 시행본)`;
  let articles: { article: string; text: string }[] | undefined;
  let toc: string[] | undefined;
  let text: string | undefined;
  if (wanted.length) {
    const found = wanted.map((w) => ({ w, u: units.find((u) => u.label === w) }));
    const missing = found.filter((f) => !f.u).map((f) => f.w);
    if (missing.length === wanted.length) {
      return { status: "not_available", reason: "not_found", message: `${at}에 ${missing.join(" · ")}${josa(missing.at(-1) ?? "", "이", "가")} 없습니다. 조문을 비우고(null) 열면 목차가 옵니다.` };
    }
    if (missing.length) notes.push(`${at}에 ${missing.join(" · ")}${josa(missing.at(-1) ?? "", "은", "는")} 없습니다.`);
    articles = [];
    let used = 0;
    for (const { w, u } of found) {
      if (!u) continue;
      const room = ADMRUL_TEXT_MAX - used;
      if (room <= 0) {
        notes.push(`글자 상한(${ADMRUL_TEXT_MAX.toLocaleString()}자)에 걸려 ${w}부터는 싣지 못했습니다. 나눠서 다시 여세요.`);
        break;
      }
      const t = u.text.length > room ? `${u.text.slice(0, room)}…(이하 생략)` : u.text;
      if (u.text.length > room) notes.push(`${w}는 앞 ${room.toLocaleString()}자만 실었습니다.`);
      articles.push({ article: w, text: t });
      used += t.length;
    }
  } else {
    toc = units.filter((u) => u.label).map((u) => u.text.match(/^(제\d+조(?:의\d+)?(?:\s*\([^)]*\))?)/)![1]);
    const full = r.articles.join("\n");
    if (full.length <= ADMRUL_TEXT_MAX) text = full;
    else {
      // 조문 경계에서 자른다
      let cut = 0;
      for (const t of r.articles) {
        if (cut + t.length + 1 > ADMRUL_TEXT_MAX) break;
        cut += t.length + 1;
      }
      text = full.slice(0, cut || ADMRUL_TEXT_MAX);
      notes.push(`본문 ${full.length.toLocaleString()}자 중 앞 ${text.length.toLocaleString()}자만 싣고 나머지는 생략했습니다. 필요한 조문은 article로 지정해 다시 여세요(목차는 toc).`);
    }
  }
  const addenda = r.addenda.length > ADMRUL_ADDENDA_MAX ? `${r.addenda.slice(0, ADMRUL_ADDENDA_MAX)}…(이하 생략)` : r.addenda;
  if (r.addenda.length > ADMRUL_ADDENDA_MAX) notes.push(`부칙 ${r.addenda.length.toLocaleString()}자 중 앞 ${ADMRUL_ADDENDA_MAX.toLocaleString()}자만 실었습니다.`);
  if (r.annexes.length) notes.push(`별표 · 서식 ${r.annexes.length}건은 싣지 않았습니다.`);
  const reason = r.reason.length > ADMRUL_REASON_MAX ? `${r.reason.slice(0, ADMRUL_REASON_MAX)}…(이하 생략)` : r.reason;
  if (r.reason.length > ADMRUL_REASON_MAX) notes.push(`제개정이유 ${r.reason.length.toLocaleString()}자 중 앞 ${ADMRUL_REASON_MAX.toLocaleString()}자만 실었습니다.`);
  notes.push(`버전 ${r.versions.length}개 중 기준일에 시행 중이던 것입니다.`, ADMRUL_NOTE);
  return {
    status: "found",
    id: r.id,
    serial: r.serial,
    name: r.name,
    kind: r.kind,
    org: r.org,
    effective: dash(r.effective),
    issued: dash(r.issued),
    current: r.current,
    ...(r.abolished && { abolished: dash(r.abolished) }),
    ...(articles && { articles }),
    ...(toc && { toc, text }),
    addenda,
    ...(reason && { reason }),
    link: r.link,
    note: notes.join(" "),
  };
}

// ── get_amendment (개정 한 건: 개정이유 · 바뀐 조문 · 부칙) ───────────────

const REASON_MAX = 6_000;
const AMEND_ADDENDA_MAX = 2_000;

export type AmendmentToolResult =
  | {
      status: "found";
      law: string;
      promulgationDate: string;
      revisionType: string;
      number: string;
      /** 제개정이유(개정이유 · 주요내용) 원문 */
      reason: string;
      /** 시행일마다 바뀐 조문. diff는 article을 지정했을 때 그 조문만 */
      groups: { effectiveDate: string; previous: string; changes: { article: string; title: string; kind: string; diff?: DiffLine[]; tablesSkipped?: true }[] }[];
      addenda: string;
      note: string;
    }
  | Miss;

/** date: 공포일. 공포일이 아니고 어느 시행본의 시행일이면 그 시행본을 연 공포로 본다(그렇게 했다고 밝힌다). */
export function amendment(law: string, date: string, article?: string | null): AmendmentToolResult {
  const d = normalizeDate(date ?? "");
  if (!d) return { status: "not_available", reason: "invalid_input", message: `date "${date}"을 날짜로 읽지 못했습니다. 공포일(또는 시행일)을 YYYY-MM-DD로 적으세요.` };
  const want = article ? parseRef(article) : undefined;
  if (article && !want) return { status: "not_available", reason: "invalid_input", message: `조문 "${article}"을 읽지 못했습니다. 예: "제59조의2". 없으면 null.` };
  const r = resolveLaw(law ?? "");
  if (!r.ok) return { status: "not_available", reason: r.reason, message: r.message };
  const notes: string[] = [];
  const ymd = d.replaceAll("-", "");
  let prom = ymd;
  if (!r.law.versions.some((v) => v.promulgationDate === ymd)) {
    const v = r.law.versions.find((x) => x.effectiveDate === ymd);
    if (v) {
      prom = v.promulgationDate;
      notes.push(`${d}은 공포일이 아니라 시행일이라, 그 시행본을 연 공포(${dash(prom)})의 개정으로 보았습니다. 같은 날 시행된 다른 공포의 개정분이 섞일 수 있습니다.`);
    }
  }
  const a = getAmendment(r.law.currentName, prom);
  if (a.status !== "found") return { status: "not_available", reason: a.reason, message: a.message };
  const label = want ? formatRef(want) : undefined;
  const reasonText = a.reason.join("\n").trim();
  const reason = reasonText.length > REASON_MAX ? `${reasonText.slice(0, REASON_MAX)}…(이하 생략)` : reasonText;
  if (reasonText.length > REASON_MAX) notes.push(`개정이유 ${reasonText.length.toLocaleString()}자 중 앞 ${REASON_MAX.toLocaleString()}자만 실었습니다.`);
  if (!reasonText) notes.push("받아 둔 시행본에 개정이유가 없습니다(타법개정 등).");
  const groups = a.groups.map((g) => ({
    effectiveDate: dash(g.effectiveDate),
    previous: dash(g.previous),
    changes: g.changes.map((c) => ({
      article: c.article,
      title: c.title,
      kind: c.kind,
      ...(label && c.article === label && { diff: c.diff, ...(c.tablesSkipped && { tablesSkipped: true as const }) }),
    })),
  }));
  if (label && !a.groups.some((g) => g.changes.some((c) => c.article === label))) notes.push(`이 개정에서 ${label}의 글자는 바뀌지 않았습니다(바뀐 조문은 groups).`);
  notes.push("바뀐 조문은 그 시행본과 바로 앞 시행본을 비교한 것이라, 같은 날 시행된 다른 공포의 개정분이 섞일 수 있습니다.");
  const addenda = a.addenda.length > AMEND_ADDENDA_MAX ? `${a.addenda.slice(0, AMEND_ADDENDA_MAX)}…(이하 생략)` : a.addenda;
  notes.push(
    `${a.addenda.length > AMEND_ADDENDA_MAX ? `부칙 ${a.addenda.length.toLocaleString()}자 중 앞 ${AMEND_ADDENDA_MAX.toLocaleString()}자만 실었습니다. ` : ""}조문별 적용례 · 경과조치는 get_addenda(law, article)로 확인하세요.`,
  );
  return { status: "found", law: a.law, promulgationDate: dash(a.promulgationDate), revisionType: a.revisionType, number: a.number, reason, groups, addenda, note: notes.join(" ") };
}
