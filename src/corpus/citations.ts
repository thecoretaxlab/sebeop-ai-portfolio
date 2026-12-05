// 인용 사슬 색인 읽기(scripts/index-citations.ts가 만든 DATA_DIR/index/citations.jsonl): 어떤 문서가 어떤 선례를 인용했고, 어떤 선례가 많이 인용됐는가.
// 선례 지도(src/answer/precedentMap.ts)의 "기둥 선례" · "인용 사슬"에 쓴다. 색인이 없으면 빈 그래프(예외 없음 — CLAUDE.md 8).
import { existsSync } from "node:fs";
import path from "node:path";
import { eachLineSync } from "./jsonl.ts";
import { DATA_DIR } from "./paths.ts";

export const CITATIONS_INDEX = path.join(DATA_DIR, "index", "citations.jsonl");

export interface DocRef {
  src: string;
  id: string;
}

export interface CitationGraph {
  indexedAt: string;
  /** `${src}|${id}` → 이 문서가 인용한 선례들 */
  cites: Map<string, DocRef[]>;
  /** `${src}|${id}` → 이 선례를 인용한 문서들 */
  citedBy: Map<string, DocRef[]>;
  docs: number;
}

let graph: CitationGraph | undefined;

export const docKey = (d: DocRef) => `${d.src}|${d.id}`;

export function resetCitationGraph(): void {
  graph = undefined;
}

export function citationGraph(): CitationGraph {
  if (graph) return graph;
  const g: CitationGraph = { indexedAt: "", cites: new Map(), citedBy: new Map(), docs: 0 };
  if (existsSync(CITATIONS_INDEX)) {
    eachLineSync(CITATIONS_INDEX, (line) => {
      if (!line) return;
      let o: any;
      try {
        o = JSON.parse(line);
      } catch {
        return; // 잘린 줄
      }
      if (o.meta) {
        g.indexedAt = String(o.meta.indexedAt ?? "");
        return;
      }
      if (typeof o.src !== "string" || typeof o.id !== "string" || !Array.isArray(o.cites)) return;
      const from: DocRef = { src: o.src, id: o.id };
      const list: DocRef[] = o.cites.filter((c: any) => c && typeof c.src === "string" && typeof c.id === "string").map((c: any) => ({ src: c.src, id: c.id }));
      g.cites.set(docKey(from), list);
      g.docs++;
      for (const to of list) {
        const k = docKey(to);
        const arr = g.citedBy.get(k);
        if (arr) arr.push(from);
        else g.citedBy.set(k, [from]);
      }
    });
  }
  graph = g;
  return g;
}

/** 이 선례를 인용한 문서 수(색인이 없으면 0) */
export const citedByCount = (d: DocRef): number => citationGraph().citedBy.get(docKey(d))?.length ?? 0;
