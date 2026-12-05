// 선례 지도(2026-10-06, docs/실무흡수-계획.md ①): 조문 하나를 다룬 선례 전체를 "연도별 결과 · 많이 인용된 기둥 선례 · 처분청 논리와 심판원 판단 구절"로 엮는다.
// 코드만으로 만든다(AI 0원). 재료: 조문 참조 색인(rulings.ts articleRulings) · 인용 사슬 색인(citations.ts) · 받아 둔 본문(documents.ts) · 읽기 보기의 화자 구분(docText.ts).
import { citationGraph, docKey, type DocRef } from "../corpus/citations.ts";
import { articleRulings, rulingEntry, type ArticleRuling, type Outcome, type RulingKind, type RulingSourceKind, type RulingsMiss } from "../corpus/rulings.ts";
import { getDocument } from "../search/documents.ts";
import { paragraphs, readView } from "../search/docText.ts";

export interface YearRow {
  year: string;
  n: number;
  인용: number;
  기각: number;
  각하: number;
  예규: number;
}

export interface Pillar {
  src: RulingKind;
  id: string;
  ref: string;
  date: string;
  caseNo: string;
  title: string;
  outcome: Outcome;
  /** 이 선례를 인용한 문서 수(전체 자료 기준) */
  citedBy: number;
  /** 인용한 문서 예(최신 3건) */
  citedByExamples: { caseNo: string; date: string; title: string }[];
}

export interface Voice {
  ref: string;
  date: string;
  caseNo: string;
  outcome: Outcome;
  /** 처분청 의견의 첫 문장 */
  처분청?: string;
  /** 심판원 판단의 결론 문장 */
  판단?: string;
}

export type PrecedentMapResult =
  | {
      status: "found";
      law: string;
      article: string;
      total: number;
      bySource: Partial<Record<RulingKind, number>>;
      byYear: YearRow[];
      pillars: Pillar[];
      voices: Voice[];
      notes: string[];
    }
  | RulingsMiss;

/** 연도별 결과 — 예규는 결과가 없어 따로 센다 */
export function byYearOf(entries: Pick<ArticleRuling, "date" | "src" | "outcome">[]): YearRow[] {
  const m = new Map<string, YearRow>();
  for (const e of entries) {
    const year = e.date.slice(0, 4) || "????";
    const row = m.get(year) ?? { year, n: 0, 인용: 0, 기각: 0, 각하: 0, 예규: 0 };
    row.n++;
    if (e.src === "ntsCgmExpc") row.예규++;
    else if (e.outcome === "인용" || e.outcome === "기각" || e.outcome === "각하") row[e.outcome]++;
    m.set(year, row);
  }
  return [...m.values()].sort((a, b) => b.year.localeCompare(a.year));
}

/** 많이 인용된 순(같으면 최신순). citedBy가 0인 것은 뺀다 */
export function rankPillars<T extends { src: string; id: string; date: string }>(entries: T[], citedBy: (d: DocRef) => number, limit = 8): (T & { citedBy: number })[] {
  return entries
    .map((e) => ({ ...e, citedBy: citedBy({ src: e.src, id: e.id }) }))
    .filter((e) => e.citedBy > 0)
    .sort((a, b) => b.citedBy - a.citedBy || b.date.localeCompare(a.date))
    .slice(0, limit);
}

const SENT_END = /(?<=[다요음함됨임])\.\s+/;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** 재결례 이유에서 처분청 의견 첫 문장과 심판원 판단의 결론 문장을 뽑는다(글자는 바꾸지 않는다) */
export function voiceOf(reason: string): { 처분청?: string; 판단?: string } {
  let 처분청: string | undefined;
  let 판단: string | undefined;
  let lastJudge: string[] | undefined;
  // 재결례 이유는 한 덩어리 글이라 먼저 문단으로 나눠야 제목(청구인 주장 · 처분청 의견 · 판단)에서 화자를 읽는다
  for (const b of readView(paragraphs(reason))) {
    if (b.t !== "p" || !b.lines.length) continue;
    const text = b.lines.join(" ").trim();
    if (!text) continue;
    if (!처분청 && b.role === "agency") 처분청 = clip(text.split(SENT_END)[0]!.trim(), 200);
    if (b.role === "judge") {
      lastJudge = b.lines;
      // key: 결론 문장으로 표시된 줄 번호(readView). 첫 결론 문장을 쓴다
      if (!판단 && b.key?.length) {
        const s = b.lines[b.key[0]!];
        if (s?.trim()) 판단 = clip(s.trim(), 220);
      }
    }
  }
  if (!판단 && lastJudge?.length) 판단 = clip(lastJudge.at(-1)!.trim(), 220);
  return { ...(처분청 && { 처분청 }), ...(판단 && { 판단 }) };
}

export interface PrecedentMapOptions {
  until?: string;
  since?: string;
  sources?: RulingKind[];
  /** 구절을 뽑을 재결례 수(기본 8 — 기둥 선례 먼저, 나머지는 최신순) */
  voices?: number;
}

export function precedentMap(law: string, article: string, opts: PrecedentMapOptions = {}): PrecedentMapResult {
  const r = articleRulings(law, article, opts);
  if (r.status !== "found") return r;
  const entries = r.entries;
  const notes: string[] = [];
  const graph = citationGraph();
  const citedBy = (d: DocRef) => graph.citedBy.get(docKey(d))?.length ?? 0;
  const bySource: Partial<Record<RulingKind, number>> = {};
  for (const e of entries) bySource[e.src] = (bySource[e.src] ?? 0) + 1;

  const pillars: Pillar[] = rankPillars(entries, citedBy).map((e) => ({
    src: e.src,
    id: e.id,
    ref: e.ref,
    date: e.date,
    caseNo: e.caseNo,
    title: clip(e.title, 90),
    outcome: e.outcome,
    citedBy: e.citedBy,
    citedByExamples: (graph.citedBy.get(docKey(e)) ?? [])
      .map((d) => (d.src === "ntsCgmExpc" ? undefined : rulingEntry(d.src as RulingSourceKind, d.id)))
      .filter((x): x is NonNullable<typeof x> => !!x)
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 3)
      .map((x) => ({ caseNo: x.caseNo, date: x.date, title: clip(x.title ?? "", 60) })),
  }));
  if (!graph.docs) notes.push("인용 사슬 색인이 없어 기둥 선례(많이 인용된 선례)를 세지 못했습니다(npm run index:citations).");

  // 구절: 기둥 선례의 재결례 먼저, 그다음 최신 재결례. 본문이 있는 것만.
  const want = opts.voices ?? 8;
  const picked = new Set<string>();
  const order = [...pillars.filter((p) => p.src === "ttSpecialDecc"), ...entries.filter((e) => e.src === "ttSpecialDecc")];
  const voices: Voice[] = [];
  for (const e of order) {
    if (voices.length >= want) break;
    const key = `${e.src}|${e.id}`;
    if (picked.has(key)) continue;
    picked.add(key);
    const d = getDocument(e.src, e.id);
    if (d.status !== "found" || !d.hasBody) continue;
    const reason = d.sections.find((s) => s.label === "이유")?.text ?? "";
    if (!reason.trim()) continue;
    const v = voiceOf(reason);
    if (!v.처분청 && !v.판단) continue;
    voices.push({ ref: e.ref, date: e.date, caseNo: e.caseNo, outcome: e.outcome, ...v });
  }

  const byYear = byYearOf(entries);
  const sum = (k: keyof YearRow) => byYear.reduce((s, y) => s + (y[k] as number), 0);
  notes.push(`${r.law} ${r.article}을 적은 선례 ${entries.length}건: 재결례 결과 인용 ${sum("인용")} · 기각 ${sum("기각")} · 각하 ${sum("각하")}, 예규 ${sum("예규")}건. 인용은 납세자 승, 기각은 과세관청 승이다(판례의 국승 · 국패도 같은 묶음).`);
  if (pillars.length) notes.push(`기둥 선례(다른 문서가 많이 인용한 것) ${pillars.length}건 — 사실관계가 같은지는 get_document로 원문을 열어 확인한다.`);
  if (voices.length) notes.push("voices는 재결례 이유에서 처분청 의견의 첫 문장과 심판원 판단의 결론 문장을 글자 그대로 뽑은 것이다(규칙으로 고른 훑어보기용 — 근거로 쓰려면 원문을 연다).");
  return { status: "found", law: r.law, article: r.article, total: entries.length, bySource, byYear, pillars, voices, notes };
}
