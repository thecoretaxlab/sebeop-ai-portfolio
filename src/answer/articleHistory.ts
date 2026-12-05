// 질문 모드 도구의 조문 연혁: 글자가 바뀐 시점(get_history), 조회한 조문의 글자가 유지된 기간, 기준일에 없는 조문의 단서.
// 연혁은 검색 모드 "개정 연혁" 탭과 같은 browse.ts getHistory를 쓴다(조문 전체 글자 기준, 조문마다 처음 한 번 2~3초 · 그 뒤 0).
// 평가 15번: 모델이 같은 조문을 기준일 네다섯 개로 조회해 개정 시점을 더듬었고, 번호가 옮겨진 옛 조문은 기억으로 짚었다.
// 어떤 경우에도 예외를 던지지 않고 found / not_available을 돌려준다(CLAUDE.md 8).
import { compact, flat, list, loadVersion, normalizeDate, resolveLaw } from "../corpus/corpus.ts";
import { articleText, type LookupResult } from "../corpus/lookup.ts";
import { getHistory, type HistoryPeriod } from "../search/browse.ts";
import type { Miss } from "./materials.ts";

const todayYmd = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date()).replaceAll("-", "");
const dash = (ymd: string) => (/^\d{8}$/.test(ymd) ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}` : ymd);

/** 범위 없이 부르면 최근 구간 이만큼만(시행령 조문은 구간이 100개 넘는 것도 있다) */
const HISTORY_MAX = 12;
/** 범위를 주어도 이만큼까지 */
const RANGE_MAX = 24;

export interface HistoryView {
  status: "found";
  law: string;
  article: string;
  /** 최신 구간이 앞. from ~ until(YYYYMMDD, 마지막 구간은 "") 동안 조문 글자가 같다 */
  periods: { from: string; until: string; revisionType: string; title: string; status: "현행" | "시행예정" | "연혁"; absent?: true }[];
  /** 수집된 첫 시행본 — 그 전 연혁은 모른다 */
  coveredFrom: string;
  note: string;
}

/** 매니페스트의 상태는 받은 날 기준이라 오늘 날짜로 다시 정한다 */
const statusOf = (p: HistoryPeriod, today: string): HistoryView["periods"][number]["status"] =>
  p.from > today ? "시행예정" : !p.until || p.until >= today ? "현행" : "연혁";

/** get_history: 조문 글자가 바뀐 시점들. from · until(YYYY-MM-DD)을 주면 그 범위와 겹치는 구간만. */
export function historyView(law: string, article: string, from?: string | null, until?: string | null): HistoryView | Miss {
  for (const [k, v] of [["from", from], ["until", until]] as const) {
    if (v && !normalizeDate(v)) return { status: "not_available", reason: "invalid_input", message: `${k} "${v}"을 날짜로 읽지 못했습니다. YYYY-MM-DD로 적거나 null로 두세요.` };
  }
  const h = getHistory(law, article);
  if (h.status !== "found") return { status: "not_available", reason: h.reason, message: h.message };
  const today = todayYmd();
  const all = h.periods.map((p) => ({ from: p.from, until: p.until, revisionType: p.revisionType, title: p.title, status: statusOf(p, today), ...(p.absent && { absent: true as const }) }));
  const f = from ? normalizeDate(from)!.replaceAll("-", "") : undefined;
  const u = until ? normalizeDate(until)!.replaceAll("-", "") : undefined;
  const ranged = f || u ? all.filter((p) => (!u || p.from <= u) && (!f || !p.until || p.until >= f)) : all;
  const max = f || u ? RANGE_MAX : HISTORY_MAX;
  const periods = ranged.slice(0, max);
  const notes = [
    f || u
      ? `구간 ${all.length}개 중 기간(${f ? dash(f) : "처음"}~${u ? dash(u) : "현재"})과 겹치는 ${ranged.length}개${ranged.length > max ? ` 가운데 최근 ${max}개` : ""}를 실었습니다.`
      : all.length > max
        ? `구간 ${all.length}개 중 최근 ${max}개만 실었습니다. 그 전은 from · until로 범위를 주어 다시 조회하세요.`
        : "",
    "구간은 조문 전체(제목 · 본문) 글자 기준이라 항 하나만 바뀌어도 새 구간이 되고, 한 구간 안에서는 어느 기준일로 조회해도 글자가 같습니다.",
    `수집된 첫 시행본은 ${dash(h.coveredFrom)} 시행본이라 그 전 연혁은 알 수 없습니다.`,
    all.some((p) => p.revisionType === "전부개정") && "전부개정 전후의 같은 번호는 다른 조문일 수 있습니다(구간별 제목을 비교하세요).",
  ].filter(Boolean);
  return { status: "found", law: h.law, article: h.article, periods, coveredFrom: h.coveredFrom, note: notes.join(" ") };
}

/** 조회한 시행본의 조문 글자가 같은 기간(textFrom ~ textUntil, "" = 마지막 수집본까지). 연혁을 못 만들면 undefined. */
export function textPeriod(law: string, article: string, effectiveDate: string): { textFrom: string; textUntil: string } | undefined {
  const h = getHistory(law, article);
  if (h.status !== "found") return undefined;
  const p = h.periods.find((x) => !x.absent && x.from <= effectiveDate && (!x.until || effectiveDate <= x.until));
  return p && { textFrom: p.from, textUntil: p.until };
}

/** 단서를 찾을 때 제목 앞부분을 이 글자 수까지 줄여 본다 */
const MIN_TERM = 4;
const HINT_MAX = 5;

/**
 * 기준일 시행본에 조문이 없을 때(article_not_in_force) 확인 가능한 사실만 단서로 준다:
 * (가) 이 번호의 조문이 있던 기간, (나) 기준일 시행본에서 그 조문 제목의 앞부분이 든 조문(번호가 옮겨졌을 때 옛 자리를 찾게).
 * 같은 내용이라고 단정하지 않는다 — 어느 말로 찾았는지 밝히고 get_article로 확인하게 한다. 조문은 있는데 항 · 호가 없는 경우는 undefined.
 */
export function notInForceHint(law: string, article: string, asOf: string): string | undefined {
  const date = normalizeDate(asOf ?? "");
  const h = getHistory(law, article);
  if (!date || h.status !== "found") return undefined;
  const ymd = date.replaceAll("-", "");
  const present = h.periods.filter((p) => !p.absent).reverse(); // 오래된 것부터
  if (present.some((p) => p.from <= ymd && (!p.until || ymd <= p.until))) return undefined;
  if (!present.length) return `수집된 시행본(${dash(h.coveredFrom)} 시행본부터) 어디에도 이 번호(${h.article})의 조문이 없습니다.`;
  // 이어진 구간은 하나로 묶는다(글자만 바뀐 개정)
  const ranges: { from: string; until: string }[] = [];
  for (const p of present) {
    const last = ranges.at(-1);
    if (last && last.until && dayAfter(last.until) === p.from) last.until = p.until;
    else ranges.push({ from: p.from, until: p.until });
  }
  const parts = [`이 번호(${h.article})의 조문이 있던 기간: ${ranges.map((r) => `${dash(r.from)}~${r.until ? dash(r.until) : "현재"}`).join(", ")}(수집된 ${dash(h.coveredFrom)} 시행본부터 기준).`];
  // 기준일 뒤에 생긴 조문이면 첫 구간의 제목, 기준일 전에 없어진 조문이면 마지막 구간의 제목
  const near = present.find((p) => p.from > ymd) ?? present.at(-1)!;
  const found = articlesWithTitleWord(h.law, ymd, near.title);
  if (found) {
    parts.push(
      `기준일 시행본에서 찾은, 이 조문 제목(${near.title})의 앞부분 '${found.term}' 포함 조문: ${found.hits.map((x) => `${x.article} ${x.title}(${x.in === "title" ? "제목" : "본문"})`).join(", ")}${found.more ? ` 외 ${found.more}개` : ""}. 당시 같은 내용이 그 조문에 있었는지는 get_article로 확인하세요.`,
    );
  }
  return parts.join(" ");
}

function dayAfter(ymd: string): string {
  const d = new Date(Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)) + 1));
  return d.toISOString().slice(0, 10).replaceAll("-", "");
}

/** 기준일 시행본 한 개에서 제목 앞부분(긴 것부터 MIN_TERM자까지)이 제목 · 본문에 든 조문. 제목에 든 것이 먼저. */
function articlesWithTitleWord(law: string, ymd: string, title: string) {
  const r = resolveLaw(law);
  if (!r.ok) return undefined;
  const v = r.law.versions.findLast((x) => x.effectiveDate <= ymd);
  if (!v) return undefined;
  const docs = list<any>(loadVersion(v).조문?.조문단위)
    .filter((u) => (u.조문여부 ?? "조문") === "조문")
    .map((u) => {
      const t = flat(u.조문제목).trim().replace(/^\((.*)\)$/, "$1");
      return { article: `제${u.조문번호}조${u.조문가지번호 ? `의${u.조문가지번호}` : ""}`, title: t, titleC: compact(t), textC: compact(articleText(u)) };
    });
  const want = compact(title);
  for (let n = want.length; n >= Math.min(MIN_TERM, want.length) && n > 0; n--) {
    const term = want.slice(0, n);
    const hits = docs
      .filter((d) => d.titleC.includes(term) || d.textC.includes(term))
      .map((d) => ({ article: d.article, title: d.title, in: (d.titleC.includes(term) ? "title" : "text") as "title" | "text" }))
      .sort((a, b) => Number(b.in === "title") - Number(a.in === "title"));
    if (hits.length) return { term, hits: hits.slice(0, HINT_MAX), more: Math.max(0, hits.length - HINT_MAX) };
  }
  return undefined;
}

/**
 * get_article 결과(줄인 것)에 연혁 정보를 붙인다: 찾았으면 version.textFrom · textUntil, 기준일에 없는 조문이면 hint.
 * 연혁은 그 법령의 시행본을 모두 읽는다 — 옛 시행본 파일 하나가 깨져도 조문 조회 자체는 살린다(붙이는 정보만 뺀다).
 */
export function annotateArticle(r: LookupResult, trimmed: unknown): unknown {
  try {
    if (r.status === "found") {
      const p = textPeriod(r.law, r.article, r.version.effectiveDate);
      const t = trimmed as { version: object };
      return p ? { ...t, version: { ...t.version, ...p } } : trimmed;
    }
    if (r.reason !== "article_not_in_force") return trimmed;
    const hint = notInForceHint(r.law, r.article, r.asOf);
    return hint ? { ...(trimmed as object), hint } : trimmed;
  } catch {
    return trimmed;
  }
}
