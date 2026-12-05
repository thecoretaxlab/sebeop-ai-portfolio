// 검색 모드의 법령 둘러보기: 목차, 조문 개정 연혁, 조문 제목 · 본문 키워드 검색.
// 원칙(CLAUDE.md 8 · 9): 예외를 던지지 않고, 추정하지 않는다.
import {
  compact,
  hasIgnoringSpace,
  flat,
  formatDate,
  list,
  loadCorpus,
  loadVersion,
  normalizeDate,
  parseRef,
  resolveLaw,
  findArticle,
  type LawIndex,
  type ManifestEntry,
} from "../corpus/corpus.ts";
import { articleText } from "../corpus/lookup.ts";
import { LOCAL_TAX_LAWS, NATIONAL_TAX_LAWS, withSubordinates } from "../corpus/targets.ts";

export interface Miss {
  status: "not_available";
  reason: string;
  message: string;
}

const articleLabel = (u: any) => `제${u.조문번호}조${u.조문가지번호 ? `의${u.조문가지번호}` : ""}`;
const isArticle = (u: any) => (u.조문여부 ?? "조문") === "조문";

/**
 * 오늘 기준 시행본 상태. 매니페스트의 상태는 받은 날 기준이라(시행예정이 시행일이 지나도 시행예정으로 남는다) 날짜로 다시 판정한다.
 */
export function liveStatus(law: string, effectiveDate: string, today: string): "현행" | "시행예정" | "연혁" {
  const ymd = today.replaceAll("-", "");
  if (effectiveDate > ymd) return "시행예정";
  const r = resolveLaw(law);
  const current = r.ok ? versionAt(r.law, ymd) : undefined;
  return current && current.effectiveDate === effectiveDate ? "현행" : "연혁";
}

/** 최근 공포된 개정(법령 · 공포일별로 묶음). 매니페스트에서 바로 뽑는다. */
const TAX_LAWS = new Set([...NATIONAL_TAX_LAWS, ...LOCAL_TAX_LAWS, "세무사법"].flatMap(withSubordinates).map(compact));

export function recentPromulgations(
  today: string,
  days = 45,
): { name: string; promulgationDate: string; revisionType: string; effectiveDates: string[]; tax: boolean }[] {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  const since = d.toISOString().slice(0, 10).replaceAll("-", "");
  const groups = new Map<string, { name: string; promulgationDate: string; revisionType: string; effectiveDates: string[] }>();
  for (const idx of loadCorpus().byId.values()) {
    for (const v of idx.versions) {
      if (!v.promulgationDate || v.promulgationDate < since) continue;
      const key = `${idx.currentName}|${v.promulgationDate}`;
      const g = groups.get(key) ?? { name: idx.currentName, promulgationDate: v.promulgationDate, revisionType: v.revisionType ?? "", effectiveDates: [] };
      g.effectiveDates.push(v.effectiveDate);
      groups.set(key, g);
    }
  }
  // 세법이 먼저, 그 안에서 최근 공포순
  return [...groups.values()]
    .map((g) => ({ ...g, effectiveDates: [...new Set(g.effectiveDates)].sort(), tax: TAX_LAWS.has(compact(g.name)) }))
    .sort((a, b) => Number(b.tax) - Number(a.tax) || b.promulgationDate.localeCompare(a.promulgationDate) || a.name.localeCompare(b.name));
}

/** 기준일에 시행 중인 시행본 */
function versionAt(idx: LawIndex, ymd: string): ManifestEntry | undefined {
  return idx.versions.findLast((v) => v.effectiveDate <= ymd);
}

// ── 목차 ─────────────────────────────────────────────────────────

export interface TocItem {
  kind: "heading" | "article";
  /** 조문이면 "제45조", 장 · 절이면 "" */
  article: string;
  title: string;
  /** "제13조 삭제 <2009.12.31>"처럼 삭제된 조문 */
  deleted?: boolean;
}

export interface Toc {
  status: "found";
  law: string;
  nameAtDate: string;
  asOf: string;
  version: { effectiveDate: string; mst: string; status: string };
  items: TocItem[];
}

export function getToc(law: string, asOf: string): Toc | Miss {
  const date = normalizeDate(asOf ?? "");
  if (!date) return { status: "not_available", reason: "invalid_input", message: `기준일 "${asOf}"을 날짜로 해석하지 못했습니다.` };
  const r = resolveLaw(law);
  if (!r.ok) return { status: "not_available", reason: r.reason, message: r.message };
  const v = versionAt(r.law, date.replaceAll("-", ""));
  if (!v) {
    return {
      status: "not_available",
      reason: "before_coverage",
      message: `${r.law.currentName}은 ${formatDate(r.law.versions[0].effectiveDate)} 시행본부터 수집되어 있어, ${date} 당시 목차는 확인할 수 없습니다.`,
    };
  }
  const items: TocItem[] = list<any>(loadVersion(v).조문?.조문단위).map((u) =>
    isArticle(u)
      ? { kind: "article", article: articleLabel(u), title: flat(u.조문제목), ...(/^제\d+조(의\d+)?\s*삭제/.test(flat(u.조문내용).trim()) && { deleted: true }) }
      : { kind: "heading", article: "", title: flat(u.조문내용).trim() },
  );
  return {
    status: "found",
    law: r.law.currentName,
    nameAtDate: v.name,
    asOf: date,
    version: { effectiveDate: v.effectiveDate, mst: v.mst, status: v.status },
    items,
  };
}

// ── 조문 개정 연혁 ────────────────────────────────────────────────

export interface HistoryPeriod {
  /** 이 글자가 시행된 첫 시행일 YYYYMMDD */
  from: string;
  /** 다음 글자가 시행되기 전날까지. 마지막 구간이면 "" */
  until: string;
  /** 그 구간 첫 시행본 */
  mst: string;
  status: string;
  /** 조문이 없던 구간(신설 전 · 번호 없음) */
  absent: boolean;
  /** 이 구간을 연 시행본의 제개정구분. "전부개정"이면 그 전 같은 번호는 다른 조문일 수 있다. */
  revisionType: string;
  title: string;
}

export interface History {
  status: "found";
  law: string;
  article: string;
  /** 최신 구간이 앞 */
  periods: HistoryPeriod[];
  /** 수집된 첫 시행본 — 그 전 연혁은 모른다 */
  coveredFrom: string;
}

const historyCache = new Map<string, History>();

/** 수집된 시행본을 모두 훑어 이 조문의 글자가 바뀐 시점을 모은다. 부칙 · 항 단위는 보지 않는다(조문 전체 기준). */
export function getHistory(law: string, article: string): History | Miss {
  const ref = parseRef(article ?? "");
  if (!ref) return { status: "not_available", reason: "unparseable_ref", message: `조문 표기 "${article}"을 해석하지 못했습니다.` };
  const r = resolveLaw(law);
  if (!r.ok) return { status: "not_available", reason: r.reason, message: r.message };
  const label = `제${ref.no}조${ref.branch ? `의${ref.branch}` : ""}`;
  const key = `${r.law.lawId}|${label}`;
  const cached = historyCache.get(key);
  if (cached) return cached;

  const periods: HistoryPeriod[] = [];
  let prev: string | undefined;
  for (const v of r.law.versions) {
    // 법령의 모든 시행본(소득세법 776개)을 훑는다 — 캐시에 넣지 않는다(상한을 넘어 자주 쓰는 시행본을 밀어내지 않게)
    const j = findArticle(loadVersion(v, { cache: false }), { no: ref.no, branch: ref.branch });
    // 시행본마다 제목 괄호 · 줄바꿈 표기가 달라 같은 글자가 개정처럼 보이므로 괄호 · 공백을 뺀 형태로 비교한다.
    const title = j ? plainTitle(j.조문제목) : "";
    const text = j ? compact(`${title}${articleText(j)}`) : "";
    if (prev !== undefined && text === prev) continue;
    const last = periods.at(-1);
    if (last) last.until = dayBefore(v.effectiveDate);
    periods.push({ from: v.effectiveDate, until: "", mst: v.mst, status: v.status, absent: !j, revisionType: v.revisionType ?? "", title });
    prev = text;
  }
  // 수집 첫 구간이 "없음"이면 의미가 없으니 뺀다(수집 전이라 모르는 것과 구분하려고 coveredFrom을 준다).
  while (periods[0]?.absent) periods.shift();
  const h: History = {
    status: "found",
    law: r.law.currentName,
    article: label,
    periods: periods.reverse(),
    coveredFrom: r.law.versions[0].effectiveDate,
  };
  historyCache.set(key, h);
  return h;
}

/**
 * 기준일 뒤에 시행될(시행예정) 시행본 중 이 조문 글자가 바뀌는 첫 시행일들.
 * 공포는 됐지만 아직 시행 전인 개정을 조문 화면에서 놓치지 않게 한다.
 */
export function getUpcoming(law: string, article: string, asOf: string): { effectiveDate: string }[] {
  const ref = parseRef(article ?? "");
  const r = resolveLaw(law);
  const date = normalizeDate(asOf ?? "");
  if (!ref || !r.ok || !date) return [];
  const ymd = date.replaceAll("-", "");
  const base = versionAt(r.law, ymd);
  if (!base) return [];
  const textOf = (v: ManifestEntry) => {
    const j = findArticle(loadVersion(v), { no: ref.no, branch: ref.branch });
    return j ? compact(`${plainTitle(j.조문제목)}${articleText(j)}`) : "";
  };
  let prev = textOf(base);
  const out: { effectiveDate: string }[] = [];
  for (const v of r.law.versions) {
    if (v.effectiveDate <= ymd || v.status !== "시행예정") continue;
    const t = textOf(v);
    if (t !== prev) out.push({ effectiveDate: v.effectiveDate });
    prev = t;
  }
  return out;
}

const plainTitle = (x: unknown) => flat(x).trim().replace(/^\((.*)\)$/, "$1");

function dayBefore(ymd: string): string {
  const d = new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)) - 1));
  return d.toISOString().slice(0, 10).replaceAll("-", "");
}

// ── 조문 제목 · 본문 검색 (오늘 시행본) ────────────────────────────

interface ArticleDoc {
  law: string;
  article: string;
  title: string;
  text: string;
}

let articleIndex: { builtFor: string; docs: ArticleDoc[]; byKey?: Map<string, ArticleDoc> } | undefined;

/** 법령이 새로 들어온 뒤 연혁 · 조문 색인을 다시 만들게 한다(검색 서버의 매일 갱신). */
export function resetBrowse(): void {
  articleIndex = undefined;
  historyCache.clear();
}

/** 오늘 시행본의 조문 한 건(의미 검색 결과를 보여줄 때) */
export function currentArticle(law: string, article: string, today: string): { law: string; article: string; title: string; text: string } | undefined {
  buildArticleIndex(today);
  articleIndex!.byKey ??= new Map(articleIndex!.docs.map((d) => [`${d.law}|${d.article}`, d]));
  const d = articleIndex!.byKey.get(`${law}|${article}`);
  return d && { law: d.law, article: d.article, title: d.title, text: d.text };
}

/** 오늘 시행본 조문 전부(의미 검색 색인용). 삭제된 조문은 뺀다. */
export function currentArticles(today: string): { law: string; article: string; title: string; text: string }[] {
  buildArticleIndex(today);
  return articleIndex!.docs
    .filter((d) => !/^제\d+조(의\d+)?\s*삭제/.test(d.text.trim()))
    .map(({ law, article, title, text }) => ({ law, article, title, text }));
}

/** 각 법령의 기준일(보통 오늘) 시행본 조문을 모은다. 처음 한 번 1~2초 걸린다. */
export function buildArticleIndex(today: string): void {
  const ymd = today.replaceAll("-", "");
  if (articleIndex?.builtFor === ymd) return;
  const docs: ArticleDoc[] = [];
  for (const idx of loadCorpus().byId.values()) {
    const v = versionAt(idx, ymd);
    if (!v) continue;
    // 185개 법령의 오늘 시행본을 훑는다 — 캐시에 넣지 않는다(훑은 시행본 전부가 캐시에 남으면 수백 MB, 2026-11 용량 점검)
    for (const u of list<any>(loadVersion(v, { cache: false }).조문?.조문단위)) {
      if (!isArticle(u)) continue;
      // 띄어쓰기 뺀 복사본(titleC · textC)은 두지 않는다 — 조문 1.9만 개 본문이 두 벌이었다. 찾기는 hasIgnoringSpace로 원문을 훑는다.
      docs.push({ law: idx.currentName, article: articleLabel(u), title: flat(u.조문제목), text: articleText(u) });
    }
  }
  articleIndex = { builtFor: ymd, docs };
}

export interface ArticleHit {
  law: string;
  article: string;
  title: string;
  /** 검색어가 모두 제목에 있으면 title */
  in: "title" | "text";
  snippet: string;
}

export interface ArticleSearch {
  status: "found";
  asOf: string;
  total: number;
  hits: ArticleHit[];
  /** 0건일 때: 낱말을 하나 뺀 검색의 건수 */
  suggestions?: { query: string; total: number }[];
}

/** 모든 낱말이 조문 제목 또는 본문에 든 조문. 제목 일치가 먼저, 그다음 법률 → 시행령 → 시행규칙. */
export function searchArticles(terms: string[], today: string, limit = 20, offset = 0): ArticleSearch {
  buildArticleIndex(today);
  const tier = (law: string) => (law.endsWith("시행규칙") ? 2 : law.endsWith("시행령") ? 1 : 0);
  const hits: (ArticleHit & { score: number })[] = [];
  for (const d of articleIndex!.docs) {
    let inTitle = 0;
    let ok = true;
    for (const t of terms) {
      if (hasIgnoringSpace(d.title, t)) inTitle++;
      else if (!hasIgnoringSpace(d.text, t)) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    hits.push({
      law: d.law,
      article: d.article,
      title: d.title,
      in: inTitle === terms.length ? "title" : "text",
      snippet: snippet(d.text, terms),
      score: inTitle * 10 - tier(d.law),
    });
  }
  hits.sort((a, b) => b.score - a.score);
  // 0건이면 낱말을 하나씩 빼 보고 몇 건이 되는지 알려준다(모든 낱말이 들어야 찾는 검색의 흔한 막힘)
  let suggestions: ArticleSearch["suggestions"];
  if (hits.length === 0 && terms.length > 1) {
    suggestions = terms
      .map((drop) => {
        const rest = terms.filter((t) => t !== drop);
        const n = articleIndex!.docs.filter((d) => rest.every((t) => hasIgnoringSpace(d.title, t) || hasIgnoringSpace(d.text, t))).length;
        return { query: rest.join(" "), total: n };
      })
      .filter((s) => s.total > 0)
      .sort((a, b) => b.total - a.total);
  }
  return {
    status: "found",
    asOf: today,
    total: hits.length,
    hits: hits.slice(offset, offset + limit).map(({ score: _, ...h }) => h),
    ...(suggestions?.length && { suggestions }),
  };
}

function snippet(text: string, terms: string[]): string {
  const textC = compact(text);
  const pos = terms.map((t) => textC.indexOf(t)).find((i) => i >= 0) ?? 0;
  let seen = 0;
  let at = 0;
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    if (seen === pos) {
      at = i;
      break;
    }
    seen++;
  }
  const start = Math.max(0, at - 40);
  const end = Math.min(text.length, at + 120);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).replace(/\s+/g, " ").trim()}${end < text.length ? "…" : ""}`;
}
