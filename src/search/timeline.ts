// 개정 전후 한눈에: 한 조문이 언제 어떻게 바뀌었고, 그 개정의 부칙(적용례 · 경과조치)이 무엇인지 묶는다.
//
// 세법은 개정 전 규정이 적용되는 경우가 많고, 그걸 정하는 건 부칙이다. 그래서 개정마다 바뀐 글자와 그 무렵 부칙을 짝지어 보여준다.
// 결정적 코드(LLM 없음): 바뀐 글자는 diff.ts, 부칙은 addenda.ts 원문. 요약 문장을 만들지 않는다 — 바뀐 글자 그대로다.
// 부칙 짝짓기 규칙: 이 개정 직전 구간 시작일 < 부칙 공포일 ≤ 이 개정 시행일. (공포 → 시행 사이에 놓인 부칙)
import { getAddenda, type Addendum } from "../corpus/addenda.ts";
import { resolveLaw } from "../corpus/corpus.ts";
import { getArticle } from "../corpus/lookup.ts";
import { getHistory, type HistoryPeriod, type Miss } from "./browse.ts";
import { diffArticle } from "./diff.ts";
import { forCompare, FORMULA_ROW, readable, TABLE_ROW } from "./text.ts";

export interface ChangePair {
  old: string;
  new: string;
}

export interface Change {
  /** 이 개정이 시행된 날 YYYYMMDD */
  from: string;
  /** 직전 구간 시작일 */
  prevFrom: string;
  /** 바뀐 글자(줄 안에서 고쳐진 곳) */
  pairs: ChangePair[];
  /** 새로 생긴 줄 · 없어진 줄 */
  added: string[];
  removed: string[];
  /** 이 개정 무렵 공포된, 이 조문을 가리키는 부칙 */
  addenda: Addendum[];
  /** 보고 있는 시행본보다 뒤의 개정 */
  later: boolean;
  /** 이 시행본을 낸 공포일(개정 한 건 보기로 이동할 때) */
  promulgationDate: string;
  /** 바뀐 곳이 많아(문장 구조 개편) 낱말 짝 대신 전체 비교로 봐야 하는 개정 */
  restructured: boolean;
}

export interface Mark {
  /** 보고 있는 조문 본문(text)에서의 위치 */
  start: number;
  end: number;
  /** 이 글자가 들어온 개정의 시행일 */
  from: string;
  /** 그 전 글자("" = 새로 생김) */
  old: string;
}

export interface Band {
  from: string;
  until: string;
  /** 그 구간을 연 개정에서 새로 들어온 글자(짧게). 조문이 없던 구간이면 "" */
  label: string;
  absent: boolean;
  current: boolean;
}

export interface Timeline {
  status: "found";
  law: string;
  article: string;
  /** 보고 있는 시행본 시행일 */
  shown: string;
  bands: Band[];
  /** 최신순 */
  changes: Change[];
  marks: Mark[];
  coveredFrom: string;
}

/**
 * "<개정 2017.12.19>" · "[본조신설 …]" 같은 연혁 표시와 공백을 뺀 글자.
 * 낱말 단위 diff가 연혁 표시를 조각내므로(날짜 · 괄호 · "개정" 따로) 조각 단위로 지운다.
 */
const substance = (s: string) =>
  s
    .replace(/\d{4}\.\s?\d{1,2}\.\s?\d{1,2}\.?/g, "")
    .replace(/전문개정|본조신설|제목개정|개정|신설/g, "")
    .replace(/[<>[\]\s,.·ㆍ]/g, "");

/**
 * 순수하게 끼워 넣거나 뺀 경우만 앞뒤 같은 글자를 걷어낸다: "10년" → "10년(… 1년)"이면 "" → "(… 1년)", 걷어낸 앞 글자는 ctx로.
 * "5년" → "10년"처럼 바꾼 경우는 낱말 그대로 둔다(단어 중간을 자르면 읽기 어렵다).
 */
function tighten(p: ChangePair & { ctx: string }): ChangePair & { ctx: string } {
  let i = 0;
  while (i < p.old.length && i < p.new.length && p.old[i] === p.new[i]) i++;
  let j = 0;
  while (j < p.old.length - i && j < p.new.length - i && p.old[p.old.length - 1 - j] === p.new[p.new.length - 1 - j]) j++;
  const pure = i + j >= p.old.trim().length || i + j >= p.new.trim().length;
  if (!pure || i + j === 0) return p;
  return { old: p.old.slice(i, p.old.length - j), new: p.new.slice(i, p.new.length - j), ctx: (p.ctx + p.new.slice(0, i)).slice(-20) };
}

/** 화면에 보일 바뀐 글자: 통째로 든 연혁 표시(<개정 …>)는 뺀다 */
const clean = (s: string) =>
  s
    .replace(/\s*<(?:개정|신설|전문개정|본조신설|제목개정)[^>]*>/g, "")
    .split(TABLE_ROW)
    .join("표: ")
    .split(FORMULA_ROW)
    .join("산식: ")
    .trim();

function pairsOf(before: string, after: string): { pairs: (ChangePair & { ctx: string })[]; added: string[]; removed: string[] } {
  const pairs: (ChangePair & { ctx: string })[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  for (const line of diffArticle(before, after)) {
    if (line.t === "add" && substance(line.s)) added.push(line.s);
    else if (line.t === "del" && substance(line.s)) removed.push(line.s);
    else if (line.t === "mod") {
      let ctx = "";
      let cur: (ChangePair & { ctx: string }) | undefined;
      const close = () => {
        if (cur && (substance(cur.old) || substance(cur.new))) pairs.push(tighten(cur));
        cur = undefined;
      };
      for (const seg of line.segs) {
        if (seg.t === "same") {
          // 띄어쓰기 하나로 갈린 조각은 한 구절로 이어 붙인다
          if (cur && !seg.s.trim()) {
            cur.old += seg.s;
            cur.new += seg.s;
            continue;
          }
          close();
          ctx = (ctx + seg.s).slice(-20);
        } else {
          cur ??= { old: "", new: "", ctx };
          if (seg.t === "del") cur.old += seg.s;
          else cur.new += seg.s;
        }
      }
      close();
    }
  }
  return { pairs, added, removed };
}

/** 새 글자가 보고 있는 본문 어디에 있는지. 앞 글자(ctx)로 먼저 찾고, 없으면 새 글자가 한 번만 나올 때만 표시한다. */
function locate(text: string, p: ChangePair & { ctx: string }): { start: number; end: number } | undefined {
  const t = p.new.trim();
  if (!t) return undefined;
  const withCtx = text.indexOf(p.ctx + p.new);
  if (p.ctx && withCtx >= 0) {
    const start = withCtx + p.ctx.length + (p.new.length - p.new.trimStart().length);
    return { start, end: start + t.length };
  }
  const first = text.indexOf(t);
  if (first >= 0 && text.indexOf(t, first + 1) < 0) return { start: first, end: first + t.length };
  return undefined;
}

const ymdDash = (ymd: string) => `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;

function short(s: string, n = 18): string {
  const t = s.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

/** 최근 몇 번의 개정까지 볼지 — 오래된 연혁은 "개정 연혁" 탭에 있다 */
const MAX_CHANGES = 6;
/** 한 개정에서 바뀐 곳이 이보다 많으면 문장 구조 개편으로 본다 */
const MAX_PAIRS = 4;

export async function getTimeline(law: string, article: string, asOf: string): Promise<Timeline | Miss> {
  const h = getHistory(law, article);
  if (h.status !== "found") return h;
  const shownR = await getArticle(law, article, asOf);
  if (shownR.status !== "found") return { status: "not_available", reason: shownR.reason, message: shownR.message };
  const shown = shownR.version.effectiveDate;
  // 화면(runSearch)과 같은 글자 기준으로 위치를 잡는다
  const shownText = readable(shownR.text);

  const oldestFirst: HistoryPeriod[] = [...h.periods].reverse();
  const ad = await getAddenda(law, article);
  const addenda = ad.status === "found" ? ad.addenda : [];

  const lawIdx = resolveLaw(law);
  const promOf = new Map(lawIdx.ok ? lawIdx.law.versions.map((v) => [v.effectiveDate, v.promulgationDate]) : []);
  const changes: (Change & { rawPairs: (ChangePair & { ctx: string })[] })[] = [];
  for (let i = oldestFirst.length - 1; i >= 1 && changes.length < MAX_CHANGES; i--) {
    const p = oldestFirst[i];
    const prev = oldestFirst[i - 1];
    if (p.absent || prev.absent) continue;
    const [a, b] = await Promise.all([getArticle(law, article, ymdDash(prev.until || prev.from)), getArticle(law, article, ymdDash(p.from))]);
    if (a.status !== "found" || b.status !== "found") continue;
    const cmp = forCompare(a.text, b.text);
    const { pairs, added, removed } = pairsOf(cmp.before, cmp.after);
    if (!pairs.length && !added.length && !removed.length) continue; // 연혁 표시만 바뀐 개정
    changes.push({
      from: p.from,
      prevFrom: prev.from,
      pairs: pairs.map(({ old, new: n }) => ({ old: clean(old), new: clean(n) })).filter((x) => x.old || x.new),
      restructured: pairs.length > MAX_PAIRS,
      rawPairs: pairs,
      added,
      removed,
      // 직전 구간 시작 < 공포일 ≤ 시행일인 부칙. 공포 한 번에 시행일이 여럿인 개정(12.31 공포, 일부 1.1 · 일부 7.1 시행)은
      // 뒤 시행일 구간에서 공포일이 직전 구간 시작보다 앞서므로, 이 구간을 연 시행본의 공포일과 같은 부칙도 붙인다.
      addenda: addenda.filter((x) => (x.promulgationDate > prev.from && x.promulgationDate <= p.from) || x.promulgationDate === promOf.get(p.from)),
      later: p.from > shown,
      promulgationDate: promOf.get(p.from) ?? "",
    });
  }

  // 보고 있는 본문에 개정 표시: 이 시행본까지의 개정 중, 새 글자가 아직 남아 있는 곳
  const marks: Mark[] = [];
  const taken = (s: number, e: number) => marks.some((m) => s < m.end && e > m.start);
  for (const c of changes) {
    if (c.later || c.restructured) continue;
    for (const p of c.rawPairs) {
      const at = locate(shownText, p);
      if (at && !taken(at.start, at.end)) marks.push({ ...at, from: c.from, old: p.old.trim() });
    }
  }
  marks.sort((x, y) => x.start - y.start);

  const labelOf = new Map(
    changes.map((c) => [
      c.from,
      c.restructured
        ? "여러 곳 변경"
        : c.pairs[0]
          ? short(c.pairs[0].new) || `${short(c.pairs[0].old, 12)} 삭제`
          : c.added.length && c.removed.length
            ? "문장 변경"
            : c.added.length
              ? "내용 추가"
              : "일부 삭제",
    ]),
  );
  // 비교해 보니 내용이 같았던 구간(연혁 표시 · 그림 표만 바뀜)은 앞 구간에 합친다. 최근 개정 범위 안에서만 판단한다.
  const oldestChecked = changes.at(-1)?.prevFrom ?? "";
  const bands: Band[] = [];
  oldestFirst.forEach((p, i) => {
    const label = p.absent ? "" : labelOf.get(p.from) ?? (i === 0 || oldestFirst[i - 1].absent ? "신설" : "");
    const prev = bands.at(-1);
    if (prev && !p.absent && !prev.absent && !label && p.from > oldestChecked) {
      prev.until = p.until;
      prev.current ||= p.from <= shown && (!p.until || shown <= p.until);
      return;
    }
    bands.push({ from: p.from, until: p.until, label, absent: p.absent, current: p.from <= shown && (!p.until || shown <= p.until) });
  });

  return {
    status: "found",
    law: h.law,
    article: h.article,
    shown,
    bands,
    changes: changes.map(({ rawPairs: _, ...c }) => c),
    marks,
    coveredFrom: h.coveredFrom,
  };
}
