// 국세법령정보시스템 목록 받기: 예규 · 판례 · 국세청 심사례의 번호 · 제목 · 요지 · 세목 · 결과를 쪽(50건)마다 받는다.
// 저장(원본 보존, CLAUDE.md 6): DATA_DIR/taxlaw/list/raw/{종류}/p{쪽}.json.gz — 응답 그대로
//       색인(파생):           DATA_DIR/taxlaw/list/{종류}.jsonl — 한 줄 = 한 건 {id, cl, no, title, gist, date, tlaw, result, yr}
// 종류(ntstDcmClCd): 01 사전답변 · 02 질의회신 · 03 과세기준자문 · 04 고시서면질의 · 05 과세적부 · 06 이의신청 · 07 심사청구 · 09 판례
//   (08 조세심판원 심판청구와 10 헌재는 법제처에서 이미 받는다)
//
// 주의(2026-09-30 확인): 등록일(DCM_RGT_DTM) 정렬은 같은 날 등록된 건끼리 순서가 요청마다 바뀐다. 그래서 쪽을 넘기며
// 받으면 같은 날 건이 두 쪽에 겹치고 일부는 한 번도 안 나온다(전체 받기에서 질의회신 8,275건 · 판례 3,194건 누락).
// 하루 창(bltnStrtDt = bltnEndDt) + 문서 ID 정렬(DOC_ID/DESC)은 순서가 고정이라 빠짐없이 나온다.
//
// 사용: node --env-file-if-exists=.env scripts/fetch-taxlaw-list.ts              전체(받은 쪽 건너뜀)
//       node --env-file-if-exists=.env scripts/fetch-taxlaw-list.ts --fill-ties  전체 받기에서 겹친 날만 하루 창으로 다시(받은 날 건너뜀)
//       node --env-file-if-exists=.env scripts/fetch-taxlaw-list.ts --recent     매일: 최근 14일 창을 문서 ID 순으로
//       ... 09 07                                                                   종류만
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { DATA_DIR } from "../src/corpus/paths.ts";
import { TAXLAW_KINDS, taxlawAction } from "../src/corpus/taxlaw.ts";

const args = process.argv.slice(2);
const recent = args.includes("--recent");
const fillTies = args.includes("--fill-ties");
const kinds = args.filter((a) => !a.startsWith("--"));
const todo = kinds.length ? kinds : Object.keys(TAXLAW_KINDS);
const ROOT = path.join(DATA_DIR, "taxlaw", "list");
const VIEW = 50;
const RECENT_DAYS = 14;

const ymd = (s: unknown) => String(s ?? "").replace(/\D/g, "").slice(0, 8);

function knownIds(file: string): Set<string> {
  const ids = new Set<string>();
  if (!existsSync(file)) return ids;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line) continue;
    try {
      ids.add(JSON.parse(line).id);
    } catch {
      // 끊긴 줄
    }
  }
  return ids;
}

/** 서울 기준 오늘에서 n일 전 YYYYMMDD */
function daysAgo(n: number): string {
  const d = new Date(Date.now() + 9 * 3600_000 - n * 86400_000);
  return d.toISOString().slice(0, 10).replaceAll("-", "");
}

let failures = 0;

/** 목록 한 쪽. window를 주면 그 기간만(문서 ID 순), 없으면 전체(등록일 순). */
async function fetchPage(cl: string, page: number, window?: { from: string; to: string }) {
  const r = await taxlawAction("ASIPDI002PR01", {
    startCount: page,
    viewCount: VIEW,
    schDtBase: "DCM_RGT_DTM",
    bltnStrtDt: window?.from ?? "",
    bltnEndDt: window?.to ?? "",
    collectionName: TAXLAW_KINDS[cl].collection,
    dcmClCdCtl: [`001_${cl}`],
    exclVcbCtl: [],
    icldVcbCtl: [],
    ntstTlawClCdList: [],
    sortField: window ? "DOC_ID/DESC" : "DCM_RGT_DTM/DESC",
  });
  if (!r.ok) {
    process.exitCode = 1; // 뒤 요청이 성공해도 이번 실행에서 누락된 쪽은 성공으로 표시하지 않는다.
    console.error(`  ${TAXLAW_KINDS[cl].label} ${window ? `${window.from}~${window.to} ` : ""}${page}쪽 실패: ${r.message}`);
    if (++failures >= 5) {
      console.error("실패가 이어져 멈춥니다.");
      process.exit(1);
    }
    return undefined;
  }
  failures = 0;
  const cat = (r.data.top?.[0]?.categoryMap?.SUB_ID_CATEGORY ?? []).find((c: any) => c.name === `001_${cl}`);
  const rows: any[] = (r.data.body ?? []).map((b: any) => b.dcm).filter((d: any) => d?.DOC_ID);
  return { raw: r.raw, total: Number(cat?.count ?? 0), rows };
}

/** 색인에 없는 건만 붙인다. 붙인 건수를 돌려준다. */
async function appendFresh(cl: string, known: Set<string>, rows: any[]): Promise<number> {
  const fresh = rows.filter((d) => !known.has(String(d.DOC_ID)));
  if (!fresh.length) return 0;
  const lines = fresh.map((d) => {
    known.add(String(d.DOC_ID));
    return JSON.stringify({
      id: String(d.DOC_ID),
      cl,
      no: String(d.NTST_DCM_DSCM_CNTN ?? ""),
      title: String(d.TTL ?? ""),
      gist: String(d.GIST_CNTN ?? ""),
      date: ymd(d.NTST_DCM_RGT_DT || d.DCM_RGT_DTM),
      tlaw: String(d.NTST_TLAW_CL_NM ?? ""),
      result: String(d.NTST_DCM_DCS_CL_NM ?? ""),
      yr: String(d.ATTR_YR ?? ""),
    });
  });
  await appendFile(path.join(ROOT, `${cl}.jsonl`), lines.join("\n") + "\n", "utf8");
  return fresh.length;
}

/** 기간 창 하나를 끝까지(문서 ID 순). 원본은 rawDir/{이름}-p{쪽}.json.gz */
async function fetchWindow(cl: string, known: Set<string>, window: { from: string; to: string }, rawDir: string, name: string, skipSaved: boolean) {
  let added = 0;
  let total = Infinity;
  for (let page = 1; (page - 1) * VIEW < total; page++) {
    const rawFile = path.join(rawDir, `${name}-p${page}.json.gz`);
    if (skipSaved && existsSync(rawFile)) {
      // 받아 둔 쪽은 원본에서 다시 읽는다(중간에 끊겼다 다시 돌 때)
      const saved = JSON.parse(gunzipSync(readFileSync(rawFile)).toString("utf8"));
      const d = saved.data?.ASIPDI002PR01 ?? saved.data ?? saved;
      const rows = (d.body ?? []).map((b: any) => b.dcm).filter((x: any) => x?.DOC_ID);
      added += await appendFresh(cl, known, rows);
      total = Number((d.top?.[0]?.categoryMap?.SUB_ID_CATEGORY ?? []).find((c: any) => c.name === `001_${cl}`)?.count ?? 0);
      if (rows.length < VIEW) break;
      continue;
    }
    const p = await fetchPage(cl, page, window);
    if (!p) continue;
    total = p.total;
    await writeFile(rawFile, gzipSync(p.raw));
    added += await appendFresh(cl, known, p.rows);
    if (p.rows.length < VIEW) break;
  }
  return added;
}

/** 전체 받기 원본에서 같은 날 건이 겹쳐 나온 날(= 빠진 건이 있을 수 있는 날) */
function tiedDays(cl: string): string[] {
  const dir = path.join(ROOT, "raw", cl);
  if (!existsSync(dir)) return [];
  const byDay = new Map<string, { rows: number; ids: Set<string> }>();
  for (const f of readdirSync(dir)) {
    if (!/^p\d+\.json\.gz$/.test(f)) continue;
    const j = JSON.parse(gunzipSync(readFileSync(path.join(dir, f))).toString("utf8"));
    const d = j.data?.ASIPDI002PR01 ?? j.data ?? j;
    for (const b of d.body ?? []) {
      const day = ymd(b.dcm?.DCM_RGT_DTM);
      const s = byDay.get(day) ?? { rows: 0, ids: new Set<string>() };
      s.rows++;
      s.ids.add(String(b.dcm?.DOC_ID));
      byDay.set(day, s);
    }
  }
  return [...byDay].filter(([day, s]) => day && s.rows !== s.ids.size).map(([day]) => day).sort().reverse();
}

for (const cl of todo) {
  const kind = TAXLAW_KINDS[cl];
  if (!kind) {
    console.error(`모르는 종류 ${cl}`);
    continue;
  }
  const rawDir = path.join(ROOT, "raw", cl);
  await mkdir(rawDir, { recursive: true });
  const known = knownIds(path.join(ROOT, `${cl}.jsonl`));
  const before = known.size;

  if (recent) {
    // 매일: 최근 14일 창 하나(문서 ID 순이라 같은 날 건이 많아도 빠지지 않는다)
    const dir = path.join(rawDir, "recent");
    await mkdir(dir, { recursive: true });
    const w = { from: daysAgo(RECENT_DAYS), to: daysAgo(0) };
    await fetchWindow(cl, known, w, dir, w.to, false);
  } else if (fillTies) {
    const days = tiedDays(cl);
    const dir = path.join(rawDir, "ties");
    await mkdir(dir, { recursive: true });
    console.log(`  ${kind.label}: 겹친 날 ${days.length.toLocaleString()}일`);
    let i = 0;
    for (const day of days) {
      await fetchWindow(cl, known, { from: day, to: day }, dir, day, true);
      if (++i % 100 === 0) console.log(`  ${kind.label} ${i}/${days.length}일 · 새로 ${(known.size - before).toLocaleString()}건`);
    }
  } else {
    let total = Infinity;
    for (let page = 1; (page - 1) * VIEW < total; page++) {
      const rawFile = path.join(rawDir, `p${page}.json.gz`);
      // 받은 쪽은 건너뛴다
      if (existsSync(rawFile) && Number.isFinite(total)) continue;
      const p = await fetchPage(cl, page);
      if (!p) continue;
      total = p.total;
      await writeFile(rawFile, gzipSync(p.raw));
      await appendFresh(cl, known, p.rows);
      if (page % 100 === 0 || p.rows.length < VIEW) console.log(`  ${kind.label} ${page}/${Math.ceil(total / VIEW)}쪽 · 새로 ${(known.size - before).toLocaleString()}건`);
      if (p.rows.length === 0) break;
    }
    console.log(`  (같은 날 등록 건이 쪽 사이에서 빠질 수 있다 — 이어서 --fill-ties로 채운다)`);
  }
  console.log(`[${kind.label}] 새로 ${(known.size - before).toLocaleString()} · 색인 ${known.size.toLocaleString()}`);
}
