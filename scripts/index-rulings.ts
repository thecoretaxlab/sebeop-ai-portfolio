// 재결례 · 판례 · 법제처 해석례 · 헌재결정례 본문을 훑어 조문 참조 색인(DATA_DIR/index/rulings.jsonl)을 만든다. 원본은 손대지 않는다.
// 국세청 예규는 따로(DATA_DIR/index/rulings-nts.jsonl): 목록 제목 · 요지 · 받아 둔 본문의 관련법령에서 조문 표기를 뽑는다(parseNtsRefs).
// 행정규칙(admrul)은 버전이 있는 별도 문서라 여기 넣지 않는다 — src/corpus/admrul.ts.
// 한 줄 = 한 건: { src, id, date, title, caseNo, tag, summary, refs[] }(예규는 + ref). 첫 줄은 { meta }.
//
// 사용: npm run index:rulings                 전체(재결례 등 + 예규)
//       npm run index:rulings -- --max=2000   시험용(재결례 등만 앞에서 2,000건)
//       npm run index:rulings -- --only=nts   예규 색인만(수십 초)
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { eachLineSync, openJsonlWriter, type JsonlWriter } from "../src/corpus/jsonl.ts";
import { gistIndex, readNtsBody } from "../src/corpus/ntsBody.ts";
import { DATA_DIR } from "../src/corpus/paths.ts";
import { parseDecisionRefs, parseNtsRefs, parseRulingRefs } from "../src/corpus/rulingRefs.ts";
import { RULINGS_INDEX, RULINGS_NTS_INDEX, type NtsRulingEntry, type RulingEntry, type RulingSourceKind } from "../src/corpus/rulings.ts";
import { readTaxlawBody, taxlawEntry, taxlawQaEntries } from "../src/corpus/taxlawList.ts";

const max = Number(process.argv.find((a) => a.startsWith("--max="))?.split("=")[1] ?? Infinity);
const only = process.argv.find((a) => a.startsWith("--only="))?.split("=")[1];

const SUMMARY_MAX = 600;
const clip = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, SUMMARY_MAX);
const ymd = (s: unknown) => String(s ?? "").replace(/\D/g, "").slice(0, 8);

/** toEntry가 목록 항목(item)에서 읽는 필드. 나머지 필드는 들고 있지 않는다(14만 건 × 목록 필드 전부가 수백 MB였다). */
const ITEM_FIELDS = ["의결일자", "사건명", "청구번호", "종국일자", "사건번호", "안건명", "회신일자", "안건번호", "질의기관명", "선고일자", "법원명", "데이터출처명"];

function readIndexItems(src: RulingSourceKind): Map<string, Record<string, string>> {
  const file = path.join(DATA_DIR, src, "index.jsonl");
  const map = new Map<string, Record<string, string>>();
  if (!existsSync(file)) return map;
  // 목록을 통째로 문자열로 올리지 않는다(매일 갱신 때 서버와 같은 2GB를 쓴다, src/corpus/jsonl.ts)
  eachLineSync(file, (line) => {
    if (!line) return;
    try {
      const o = JSON.parse(line);
      const item: Record<string, string> = {};
      for (const k of ITEM_FIELDS) if (o.item?.[k] !== undefined) item[k] = o.item[k];
      map.set(o.id, item);
    } catch {
      // 수집이 쓰다 꺼져 잘린 줄 — 본문 파일이 있으면 본문에서 채운다
    }
  });
  return map;
}

function* bodyFiles(src: RulingSourceKind): Generator<string> {
  const root = path.join(DATA_DIR, src, "body");
  if (!existsSync(root)) return;
  for (const shard of readdirSync(root)) {
    const dir = path.join(root, shard);
    for (const f of readdirSync(dir)) if (f.endsWith(".json.gz")) yield path.join(dir, f);
  }
}

function toEntry(src: RulingSourceKind, file: string, items: Map<string, Record<string, string>>): RulingEntry | undefined {
  const body = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8"));
  const root = body[Object.keys(body)[0]];
  if (!root || typeof root !== "object") return undefined;
  const id = path.basename(file, ".json.gz");
  const item = items.get(id) ?? {};

  if (src === "ttSpecialDecc") {
    const refs = parseRulingRefs(String(root.관련법령 ?? ""));
    return {
      src,
      id,
      date: ymd(root.의결일자 || item.의결일자),
      title: clip(root.사건명 || item.사건명),
      caseNo: String(item.청구번호 ?? root.청구번호 ?? ""),
      tag: String(root.세목 ?? ""),
      summary: clip([root.주문, root.재결요지].filter(Boolean).join(" — ")),
      refs,
    };
  }
  if (src === "detc") {
    // 심판대상조문(개정 시점이 적혀 있다) + 참조조문. 종국일자 "0"(원천에 없음, 98건)은 빈칸으로 둔다.
    // 둘 다 빈 결정이 절반쯤(2026-09-29: 1,043건 중 566건)이라, 세법 조문을 하나도 못 맞추면 사건명("구 종합부동산세법 제8조 제1항 등 위헌소원")으로 보탠다.
    let refs = parseDecisionRefs(`${root.심판대상조문 ?? ""} / ${root.참조조문 ?? ""}`);
    if (!refs.some((r) => r.lawId)) refs = [...refs, ...parseDecisionRefs(String(root.사건명 || item.사건명 || ""))];
    const date = ymd(root.종국일자 || item.종국일자);
    return {
      src,
      id,
      date: date.length === 8 ? date : "",
      title: clip(root.사건명 || item.사건명),
      caseNo: String(root.사건번호 ?? item.사건번호 ?? ""),
      tag: String(root.사건종류명 ?? ""),
      // 판시사항 · 결정요지가 없는 결정(각하 등)은 전문 앞부분으로 대신한다. 셋 다 없으면 빈칸(72건).
      summary: clip([root.판시사항, root.결정요지].filter(Boolean).join(" — ") || root.전문),
      refs,
    };
  }
  if (src === "expc") {
    // 안건명에 「법령」 제x조가 거의 늘 들어 있다(275건 중 234건에서 법령ID까지 맞음, 2026-09-29).
    const refs = parseRulingRefs(String(root.안건명 || item.안건명 || ""));
    return {
      src,
      id,
      date: ymd(root.해석일자 || item.회신일자),
      title: clip(root.안건명 || item.안건명),
      caseNo: String(root.안건번호 ?? item.안건번호 ?? ""),
      tag: String(root.질의기관명 || item.질의기관명 || ""),
      summary: clip([root.질의요지, root.회답].filter(Boolean).join(" — ")),
      refs,
    };
  }
  const refs = parseRulingRefs(String(root.참조조문 ?? ""));
  return {
    src,
    id,
    date: ymd(root.선고일자 || item.선고일자),
    title: clip(root.사건명 || item.사건명),
    caseNo: String(root.사건번호 ?? item.사건번호 ?? ""),
    tag: String(root.법원명 || item.법원명 || item.데이터출처명 || ""),
    summary: clip([root.판시사항, root.판결요지].filter(Boolean).join(" — ")),
    refs,
  };
}

async function buildRulings(): Promise<void> {
  await mkdir(path.dirname(RULINGS_INDEX), { recursive: true });
  // 줄을 모으지 않고 바로 임시 파일에 쓴다 — 다 쓴 뒤 첫 줄 meta를 붙여 자리에 놓는다(서버는 반쪽 파일을 보지 않는다)
  const out = openJsonlWriter(RULINGS_INDEX);
  try {
    await writeRulings(out);
  } catch (e) {
    out.abort(); // 임시 파일만 지우고 원래 색인은 그대로 둔다
    throw e;
  }
}

async function writeRulings(out: JsonlWriter): Promise<void> {
  const stats: Record<string, { files: number; withRefs: number; refs: number; unresolved: Map<string, number> }> = {};
  let n = 0;

  for (const src of ["ttSpecialDecc", "prec", "expc", "detc"] as RulingSourceKind[]) {
    const items = readIndexItems(src);
    const st = (stats[src] = { files: 0, withRefs: 0, refs: 0, unresolved: new Map() });
    for (const file of bodyFiles(src)) {
      if (n >= max) break;
      n++;
      st.files++;
      let entry: RulingEntry | undefined;
      try {
        entry = toEntry(src, file, items);
      } catch (e) {
        console.error(`읽기 실패 ${file}: ${(e as Error).message}`);
        continue;
      }
      if (!entry) continue;
      if (entry.refs.length) st.withRefs++;
      st.refs += entry.refs.length;
      for (const r of entry.refs) if (!r.lawId) st.unresolved.set(r.lawName, (st.unresolved.get(r.lawName) ?? 0) + 1);
      out.write(entry);
      if (st.files % 20000 === 0) console.log(`  ${src} ${st.files}건`);
    }
  }

  out.close({ meta: { indexedAt: new Date().toISOString(), entries: out.count } });

  for (const [src, st] of Object.entries(stats)) {
    console.log(`${src}: 본문 ${st.files}건, 참조 있는 건 ${st.withRefs}, 참조 ${st.refs}개`);
    const top = [...st.unresolved.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);
    if (top.length) console.log(`  법령ID 못 맞춘 법령명 상위: ${top.map(([k, v]) => `${k}(${v})`).join(", ")}`);
  }
  console.log(`색인: ${RULINGS_INDEX} (${out.count}건)`);
}

/** 본문 파일이 깨졌으면 관련법령 없이(목록 제목 · 요지만으로) 간다 */
const lawsOf = (read: () => { laws: string[] } | undefined): string[] => {
  try {
    return read()?.laws ?? [];
  } catch {
    return [];
  }
};

/** 받아 둔 본문 파일의 ID들(폴더를 한 번 훑는다 — 13만 건마다 파일 있는지 묻지 않게) */
function bodyIds(dir: string): Set<string> {
  const ids = new Set<string>();
  if (!existsSync(dir)) return ids;
  for (const shard of readdirSync(dir)) {
    try {
      for (const f of readdirSync(path.join(dir, shard))) if (f.endsWith(".json.gz")) ids.add(f.slice(0, -".json.gz".length));
    } catch {
      // 폴더가 아닌 것
    }
  }
  return ids;
}

/**
 * 본문 관련법령 기억: 받아 둔 본문은 바뀌지 않으므로 한 번 읽은 관련법령을 적어 두고 다음부터는 새로 받은 본문만 연다.
 * 본문 4천 건을 매번 풀면 1분 반, 본문은 매일 늘어 2~3주면 13만 건이 된다(매일 갱신이 수십 분으로 늘지 않게).
 */
const LAWS_CACHE = path.join(path.dirname(RULINGS_NTS_INDEX), "rulings-nts-laws.jsonl");

function readLawsCache(): Map<string, string[]> {
  const m = new Map<string, string[]>();
  if (!existsSync(LAWS_CACHE)) return m;
  eachLineSync(LAWS_CACHE, (line) => {
    if (!line) return;
    try {
      const o = JSON.parse(line);
      if (typeof o?.id === "string" && Array.isArray(o.laws)) m.set(o.id, o.laws.map(String));
    } catch {
      // 잘린 줄 — 그 본문은 다시 읽는다
    }
  });
  return m;
}

/**
 * 예규 → 조문 색인. 법제처 예규 목록 전부 + 국세법령정보시스템 질의회신 목록(01~04)에만 있는 해석(기획재정부 해석 등 —
 * 법제처 목록과 같은 문서 ID는 넣지 않는다, documents.ts와 같은 기준). 요지는 받아 둔 본문 → 국세법령정보시스템 목록 순.
 * 조문을 하나라도 법령ID까지 맞춘 예규만 싣는다(조문 → 예규 찾기에만 쓰는 색인).
 */
async function buildNts(): Promise<void> {
  const started = Date.now();
  await mkdir(path.dirname(RULINGS_NTS_INDEX), { recursive: true });
  const out = openJsonlWriter(RULINGS_NTS_INDEX);
  try {
    await writeNts(out, started);
  } catch (e) {
    out.abort(); // 임시 파일만 지우고 원래 색인은 그대로 둔다
    throw e;
  }
}

async function writeNts(out: JsonlWriter, started: number): Promise<void> {
  const gists = gistIndex();
  const seen = new Set<string>();
  const inLaw = new Set<string>();
  let scanned = 0;
  let withLaws = 0;
  let refs = 0;
  const push = (e: NtsRulingEntry) => {
    out.write(e);
    refs += e.refs.length;
  };
  const cache = readLawsCache();
  const cached = cache.size;
  const ntsBodies = bodyIds(path.join(DATA_DIR, "ntsCgmExpc", "body"));
  const taxlawBodies = bodyIds(path.join(DATA_DIR, "taxlaw", "body"));
  /** key: 기억 열쇠(예규 일련번호 · "qa:문서ID") */
  const lawsFor = (key: string, has: boolean, read: () => { laws: string[] } | undefined): string[] => {
    if (!has) return [];
    let laws = cache.get(key);
    if (!laws) {
      laws = lawsOf(read);
      cache.set(key, laws);
    }
    return laws;
  };

  const list = path.join(DATA_DIR, "ntsCgmExpc", "index.jsonl");
  if (existsSync(list)) {
    eachLineSync(list, (line) => {
      if (!line) return;
      let o: any;
      try {
        o = JSON.parse(line);
      } catch {
        return; // 수집이 쓰다 꺼져 잘린 줄
      }
      const id = String(o?.id ?? "");
      if (!id || seen.has(id)) return;
      seen.add(id);
      scanned++;
      const dcm = String(o.item?.법령해석상세링크 ?? "").match(/ntstDcmId=(\d+)/)?.[1] ?? "";
      if (dcm) inLaw.add(dcm);
      const tl = dcm ? taxlawEntry(dcm) : undefined;
      const gist = gists.get(id) ?? tl?.gist ?? "";
      const laws = lawsFor(id, ntsBodies.has(id), () => readNtsBody(id));
      if (laws.length) withLaws++;
      const title = String(o.title ?? o.item?.안건명 ?? "");
      const found = parseNtsRefs([title, gist, ...laws].join(" / "));
      if (!found.length) return;
      push({
        src: "ntsCgmExpc",
        id,
        date: ymd(o.date || o.item?.해석일자),
        title: clip(title),
        caseNo: String(o.item?.안건번호 ?? ""),
        tag: tl?.tlaw || String(o.item?.해석기관명 ?? ""),
        summary: clip(gist),
        ref: `ntsCgmExpc:${id}`,
        refs: found,
      });
    });
  }
  for (const e of taxlawQaEntries()) {
    if (inLaw.has(e.id)) continue;
    scanned++;
    const laws = lawsFor(`qa:${e.id}`, taxlawBodies.has(e.id), () => readTaxlawBody(e.id));
    if (laws.length) withLaws++;
    const found = parseNtsRefs([e.title, e.gist, ...laws].join(" / "));
    if (!found.length) continue;
    push({ src: "ntsCgmExpc", id: `qa:${e.id}`, date: ymd(e.date), title: clip(e.title), caseNo: e.no, tag: e.tlaw, summary: clip(e.gist), ref: `ntsQa:${e.id}`, refs: found });
  }

  // 서버가 기대는 파일이라 임시 파일 → 이름 바꾸기(lessons 5) — openJsonlWriter가 다 쓴 뒤에만 자리에 놓는다
  out.close({ meta: { indexedAt: new Date().toISOString(), entries: out.count, scanned } });
  if (cache.size !== cached) {
    const w = openJsonlWriter(LAWS_CACHE);
    for (const [id, laws] of cache) w.write({ id, laws });
    w.close();
  }
  console.log(
    `예규: 목록 ${scanned.toLocaleString()}건 중 조문을 맞춘 건 ${out.count.toLocaleString()}(참조 ${refs.toLocaleString()}개, 본문 관련법령을 쓴 건 ${withLaws.toLocaleString()}, ` +
      `새로 연 본문 ${(cache.size - cached).toLocaleString()}), ${Math.round((Date.now() - started) / 1000)}초 → ${RULINGS_NTS_INDEX}`,
  );
}

if (only !== "nts") await buildRulings();
if (only !== "rulings") await buildNts();
