// 검색 화면 맨 위 "뜻으로 찾은 결과": 의미 검색(semantic.ts) 결과를 화면에 그릴 수 있는 항목으로 바꾼다.
// 종류를 섞어 점수순으로 보여준다. 색인 · 모델이 없으면 not_available — 화면은 이 칸을 숨기고 키워드 결과만 보인다.
import { rulingEntry, type RulingSourceKind } from "../corpus/rulings.ts";
import { currentArticle } from "./browse.ts";
import { docSummary, SOURCE_LABEL } from "./documents.ts";
import { semanticSearch, type SemHit } from "./semantic.ts";

export interface MeaningItem {
  /** 화면 종류 이름: 조문 · 재결례 · 판례 · 해석례 · 헌재 · 예규 */
  kind: string;
  title: string;
  /** 번호 · 날짜 등 한 줄 */
  meta: string;
  snippet: string;
  /** 누르면 갈 곳: ?q=… 또는 ?doc=src:id */
  href: string;
  score: number;
}

export type MeaningResult = { status: "found"; items: MeaningItem[]; ms: number } | { status: "not_available"; message: string };

const ymd = (s: string) => (s && s.length === 8 ? `${s.slice(0, 4)}.${s.slice(4, 6)}.${s.slice(6, 8)}` : s);
const clip = (s: string, n = 150) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};

function toItem(h: SemHit, today: string): MeaningItem | undefined {
  if (h.source === "articles") {
    const [law, article] = h.key.split("|");
    const a = currentArticle(law, article, today);
    if (!a) return undefined;
    return { kind: "조문", title: `${a.law} ${a.article}${a.title ? ` ${a.title}` : ""}`, meta: "오늘 시행본", snippet: clip(a.text.replace(/^제\d+조(의\d+)?\([^)]*\)\s*/, "")), href: `?q=${encodeURIComponent(`${a.law} ${a.article}`)}`, score: h.score };
  }
  if (h.source === "rulings") {
    const [src, id] = h.key.split("|") as [RulingSourceKind, string];
    const e = rulingEntry(src, id);
    if (!e) return undefined;
    return { kind: SOURCE_LABEL[src].replace("조세심판원 ", ""), title: e.title, meta: [e.caseNo, ymd(e.date), e.tag].filter(Boolean).join(" · "), snippet: clip(e.summary), href: `?doc=${src}:${id}`, score: h.score };
  }
  const d = docSummary("ntsCgmExpc", h.key);
  if (!d) return undefined;
  return { kind: "예규", title: d.title, meta: [d.caseNo, ymd(d.date)].filter(Boolean).join(" · "), snippet: d.gist ? clip(d.gist) : "", href: `?doc=ntsCgmExpc:${d.id}`, score: h.score };
}

/**
 * 뜻으로 찾은 결과 상위 limit건(종류 섞어서).
 * 조문은 뺀다: 작은 모델(e5-small)은 일상어 → 세법 용어("적자" → "결손금")를 잇지 못해 조문 1.9만 건 중 정답이
 * 수백 위 밖으로 밀렸다(2026-09-29 진단, tests/semantic.test.ts). 질문형 제목인 예규 · 사건은 비슷한 말끼리는 맞춘다.
 */
export async function meaningSearch(query: string, today: string, limit = 8): Promise<MeaningResult> {
  const r = await semanticSearch(query, { limit, sources: ["nts", "rulings"] });
  if (r.status !== "found") return { status: "not_available", message: r.message };
  const items = r.hits
    .map((h) => toItem(h, today))
    .filter((x): x is MeaningItem => !!x)
    .slice(0, limit);
  return { status: "found", items, ms: r.ms };
}
