// 인용 사슬 색인(DATA_DIR/index/citations.jsonl): 재결례 · 판례 본문이 어떤 선례(재결례 · 판례 · 예규)를 인용하는지 — 선례 지도의 "기둥 선례"(많이 인용된 것)와
// 인용 사슬(A → B → C)을 만드는 재료. 원본은 손대지 않는다. 한 줄 = 한 건 { src, id, date, cites: [{ src, id }] }. 첫 줄은 { meta }.
// 재결례: 참조결정 + 이유 칸, 판례(법제처): 참조판례 + 전문. 번호 → 문서는 받아 둔 목록으로만 잇는다(없는 번호는 버린다).
// 사용: npm run index:citations   (재결례 14만 건 본문을 읽어 몇 분)
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { openJsonlWriter } from "../src/corpus/jsonl.ts";
import { CITATIONS_INDEX } from "../src/corpus/citations.ts";
import { DATA_DIR } from "../src/corpus/paths.ts";
import { extractCaseNumbers } from "../src/eval/caseNumbers.ts";
import { findByCaseNo } from "../src/search/documents.ts";
import { extractNtsNos } from "../src/search/ntsNo.ts";
import { loadPrecedentDeps } from "../src/web/ask.ts";

const max = Number(process.argv.find((a) => a.startsWith("--max="))?.split("=")[1] ?? Infinity);
const ymd = (s: unknown) => String(s ?? "").replace(/\D/g, "").slice(0, 8);

function* bodyFiles(src: string): Generator<string> {
  const root = path.join(DATA_DIR, src, "body");
  if (!existsSync(root)) return;
  for (const shard of readdirSync(root)) {
    const dir = path.join(root, shard);
    for (const f of readdirSync(dir)) if (f.endsWith(".json.gz")) yield path.join(dir, f);
  }
}

const deps = await loadPrecedentDeps();
const resolveCache = new Map<string, { src: string; id: string } | null>();

/** 번호 → 받아 둔 문서. 여러 건이면 첫 건(최신). 못 찾으면 null */
function resolve(kind: "재결례" | "판례" | "예규" | "심사례", key: string): { src: string; id: string } | null {
  const ck = `${kind}|${key}`;
  const hit = resolveCache.get(ck);
  if (hit !== undefined) return hit;
  let out: { src: string; id: string } | null = null;
  try {
    const r = findByCaseNo(key, kind);
    const d = r.docs[0];
    if (d) out = { src: d.src, id: d.id };
  } catch {
    out = null;
  }
  resolveCache.set(ck, out);
  return out;
}

function citesOf(text: string, self: { src: string; id: string }): { src: string; id: string }[] {
  const seen = new Set<string>();
  const out: { src: string; id: string }[] = [];
  const add = (d: { src: string; id: string } | null) => {
    if (!d || (d.src === self.src && d.id === self.id)) return;
    const k = `${d.src}|${d.id}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push(d);
  };
  for (const c of extractCaseNumbers(text)) add(resolve(c.kind, c.key));
  for (const no of extractNtsNos(text, deps.ntsPrefix)) add(resolve("예규", no));
  return out;
}

const started = Date.now();
// 줄을 모으지 않고 바로 임시 파일에 쓴다(매일 갱신 때 서버와 같은 2GB를 쓴다) — 다 쓴 뒤 첫 줄 meta를 붙여 자리에 놓는다
mkdirSync(path.dirname(CITATIONS_INDEX), { recursive: true });
const out = openJsonlWriter(CITATIONS_INDEX);
let docs = 0;
let cites = 0;
let scanned = 0;
for (const src of ["ttSpecialDecc", "prec"] as const) {
  for (const file of bodyFiles(src)) {
    if (scanned >= max) break;
    scanned++;
    let body: any;
    try {
      body = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8"));
    } catch {
      continue; // 깨진 파일 — 다음 수집에서 다시 받는다
    }
    const root = body[Object.keys(body)[0]];
    if (!root || typeof root !== "object") continue;
    const id = path.basename(file, ".json.gz");
    const text = src === "ttSpecialDecc" ? `${root.참조결정 ?? ""}\n${root.이유 ?? ""}` : `${root.참조판례 ?? ""}\n${root.판례내용 ?? ""}`;
    const date = ymd(src === "ttSpecialDecc" ? root.의결일자 : root.선고일자);
    const list = citesOf(String(text), { src, id });
    if (!list.length) continue;
    docs++;
    cites += list.length;
    out.write({ src, id, date, cites: list });
    if (scanned % 20000 === 0) console.log(`  … ${scanned.toLocaleString()}건 읽음, 인용 있는 문서 ${docs.toLocaleString()}`);
  }
}
const meta = { meta: { indexedAt: new Date().toISOString(), docs, cites, scanned } };
out.close(meta);
console.log(`인용 사슬 색인: ${scanned.toLocaleString()}건 읽어 인용 있는 문서 ${docs.toLocaleString()} · 인용 ${cites.toLocaleString()}개, ${((Date.now() - started) / 1000).toFixed(0)}초 → ${CITATIONS_INDEX}`);
