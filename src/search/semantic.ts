// 의미 검색: 낱말이 달라도 내용이 비슷한 조문 · 재결례 · 판례 · 해석례 · 헌재 · 예규를 찾는다. LLM 없이, 이 PC 안에서만 돈다.
//
// 모델: Xenova/multilingual-e5-small (다국어 · 한국어 포함, 384차원, 8비트 양자화 ONNX). DATA_DIR/models에 둔다(약 130MB).
//   e5 규칙: 문서는 "passage: ", 검색어는 "query: "를 앞에 붙인다.
// 저장: DATA_DIR/semantic/{종류}.vec (한 행 = 384바이트, 값×127을 8비트로) + {종류}.ids.jsonl (한 줄 = {k: 키, h: 글자 해시}).
//   덧붙이기만 한다. 글자가 바뀐 문서는 새 행을 덧붙이고, 읽을 때 같은 키의 마지막 행만 쓴다.
// 만들기 · 늘리기: scripts/build-semantic.ts (처음 몇 시간, 이후 매일 갱신 때 바뀐 것만).
// 원칙(CLAUDE.md 8): 모델이나 색인이 없으면 예외 없이 "준비 안 됨"을 돌려주고, 화면은 키워드 검색만 보여준다.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../corpus/paths.ts";

export const MODEL = "Xenova/multilingual-e5-small";
export const DIM = 384;
/** 의미 검색을 쓰는가. SEMANTIC=off면 서버는 색인 · 모델을 읽지 않고 매일 갱신도 색인을 다시 만들지 않는다. */
export const SEMANTIC_ON = process.env.SEMANTIC !== "off";
export const MODELS_DIR = path.join(DATA_DIR, "models");
export const SEM_DIR = path.join(DATA_DIR, "semantic");

/** 색인 종류: 조문(오늘 시행본) · 사건(재결례 · 판례 · 해석례 · 헌재) · 예규 */
export type SemSource = "articles" | "rulings" | "nts";
export const SEM_SOURCES: SemSource[] = ["articles", "rulings", "nts"];

export const vecPath = (s: SemSource) => path.join(SEM_DIR, `${s}.vec`);
export const idsPath = (s: SemSource) => path.join(SEM_DIR, `${s}.ids.jsonl`);

/** 짧은 글자 해시(FNV-1a 32비트) — 글자가 바뀌었는지만 본다 */
export function textHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

/** 모델에 넣을 글자 길이 상한. 400자면 제목 · 요지 핵심이 들어가고, 500자보다 25%쯤 빠르다(2026-09-29 측정). */
export const MAX_CHARS = 400;
/** 계산에 쓸 CPU 스레드 — 4에서 2배 빨라지고 그 위로는 차이 없음(12스레드 노트북 측정) */
const THREADS = Number(process.env.SEM_THREADS ?? 4);
export const clipText = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, MAX_CHARS);

// ── 모델 ─────────────────────────────────────────────────────────

type Extractor = (texts: string[], opts: { pooling: "mean"; normalize: boolean }) => Promise<{ data: Float32Array; dims: number[] }>;
let extractor: Promise<Extractor> | undefined;

/** 모델을 연다. allowDownload=false(서버)면 받아 둔 모델만 쓴다 — 없으면 실패. */
export function loadModel(allowDownload = false): Promise<Extractor> {
  extractor ??= (async () => {
    const t = await import("@huggingface/transformers");
    t.env.cacheDir = MODELS_DIR;
    t.env.allowRemoteModels = allowDownload;
    const opts = { dtype: "q8", session_options: { intraOpNumThreads: THREADS, interOpNumThreads: 1 } };
    return (await t.pipeline("feature-extraction", MODEL, opts as never)) as unknown as Extractor;
  })();
  extractor.catch(() => (extractor = undefined));
  return extractor;
}

/** 글자들 → 정규화된 벡터(행마다 DIM개) */
export async function embed(texts: string[], kind: "query" | "passage", allowDownload = false): Promise<Float32Array> {
  const fe = await loadModel(allowDownload);
  const out = await fe(texts.map((t) => `${kind}: ${t}`), { pooling: "mean", normalize: true });
  return out.data;
}

/** 정규화된 값(-1~1) → 8비트 */
export function quantize(v: Float32Array): Int8Array {
  const q = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round(v[i] * 127)));
  return q;
}

// ── 색인 읽기 ─────────────────────────────────────────────────────

interface Store {
  keys: string[];
  /** 같은 키의 마지막 행만 true */
  live: Uint8Array;
  vec: Int8Array;
  rows: number;
}

let stores: Map<SemSource, Store> | undefined;

/** 저장된 키 → 해시(만들기 스크립트가 무엇을 새로 계산할지 정할 때) */
export function readIds(s: SemSource): { keys: string[]; hashes: Map<string, string> } {
  const keys: string[] = [];
  const hashes = new Map<string, string>();
  if (!existsSync(idsPath(s))) return { keys, hashes };
  for (const line of readFileSync(idsPath(s), "utf8").split("\n")) {
    if (!line) continue;
    try {
      const o = JSON.parse(line);
      keys.push(o.k);
      hashes.set(o.k, o.h);
    } catch {
      break; // 끊긴 마지막 줄 — 그 앞까지만
    }
  }
  return { keys, hashes };
}

function loadStore(s: SemSource): Store | undefined {
  if (!existsSync(vecPath(s)) || !existsSync(idsPath(s))) return undefined;
  const { keys } = readIds(s);
  const buf = readFileSync(vecPath(s));
  // 벡터가 ids보다 많으면(쓰는 도중 끊김) 짝이 맞는 데까지만
  const rows = Math.min(keys.length, Math.floor(buf.length / DIM));
  const vec = new Int8Array(buf.buffer, buf.byteOffset, rows * DIM);
  const live = new Uint8Array(rows);
  const last = new Map<string, number>();
  for (let r = 0; r < rows; r++) last.set(keys[r], r);
  for (const r of last.values()) live[r] = 1;
  return { keys: keys.slice(0, rows), live, vec, rows };
}

/** 색인을 (다시) 읽는다. 서버 시작 · 매일 갱신 뒤. */
export function loadSemantic(): { loaded: SemSource[]; rows: number } {
  stores = new Map();
  let rows = 0;
  // 메모리가 작은 서버(2GB)에서는 끈다(SEMANTIC=off): 색인 · 모델을 읽지 않고, 화면은 "내용이 비슷한 결과" 칸을 숨긴다.
  if (!SEMANTIC_ON) return { loaded: [], rows };
  for (const s of SEM_SOURCES) {
    const st = loadStore(s);
    if (st) {
      stores.set(s, st);
      rows += st.live.reduce((n, x) => n + x, 0);
    }
  }
  return { loaded: [...stores.keys()], rows };
}

export function resetSemantic(): void {
  stores = undefined;
}

// ── 검색 ─────────────────────────────────────────────────────────

export interface SemHit {
  source: SemSource;
  /** 조문: "법령|제N조" / 사건: "src|id" / 예규: 목록 일련번호 */
  key: string;
  /** 코사인 유사도(0~1 근처) */
  score: number;
}

export type SemResult =
  | { status: "found"; hits: SemHit[]; ms: number }
  | { status: "not_available"; reason: "no_index" | "no_model" | "invalid_input"; message: string };

/** 검색어와 뜻이 가까운 문서. sources로 종류를 좁힌다. 종류마다 limit개씩 모아 점수순으로 합친다. */
export async function semanticSearch(query: string, opts: { limit?: number; sources?: SemSource[] } = {}): Promise<SemResult> {
  const q = (query ?? "").trim();
  if (!q) return { status: "not_available", reason: "invalid_input", message: "검색어가 비었습니다." };
  if (!stores) loadSemantic();
  const want = (opts.sources ?? SEM_SOURCES).filter((s) => stores!.has(s));
  if (!want.length) return { status: "not_available", reason: "no_index", message: "의미 검색 색인이 아직 없습니다(scripts/build-semantic.ts)." };
  const t0 = Date.now();
  let qv: Float32Array;
  try {
    qv = (await embed([clipText(q)], "query")).subarray(0, DIM);
  } catch (e) {
    return { status: "not_available", reason: "no_model", message: `의미 검색 모델을 열지 못했습니다: ${(e as Error).message}` };
  }
  const limit = opts.limit ?? 10;
  const hits: SemHit[] = [];
  for (const s of want) {
    const st = stores!.get(s)!;
    // 종류마다 상위 limit개를 작은 배열로 유지
    const top: { r: number; v: number }[] = [];
    let floor = -Infinity;
    for (let r = 0; r < st.rows; r++) {
      if (!st.live[r]) continue;
      let dot = 0;
      const o = r * DIM;
      for (let i = 0; i < DIM; i++) dot += st.vec[o + i] * qv[i];
      if (top.length < limit || dot > floor) {
        top.push({ r, v: dot });
        if (top.length > limit) {
          top.sort((a, b) => b.v - a.v);
          top.length = limit;
        }
        floor = top.length === limit ? Math.min(...top.map((x) => x.v)) : -Infinity;
      }
    }
    for (const t of top) hits.push({ source: s, key: st.keys[t.r], score: t.v / 127 });
  }
  hits.sort((a, b) => b.score - a.score);
  return { status: "found", hits, ms: Date.now() - t0 };
}
