// 판례 · 국세청 예규 · 조세심판원 재결례 · 법제처 해석례(expc) · 행정규칙(admrul) · 헌재결정례(detc)를 최신순으로 받아 DATA_DIR/{target}/ 에 원본 그대로(gzip) 저장한다.
// 재실행하면 받은 것은 건너뛴다. 목록 색인은 JSONL로 덧붙여 쓴다(수십만 건이라 매번 다시 쓰지 않는다).
// 목록 이어받기는 변형(검색 조건) 단위다 — 도중에 끊기면 그 변형은 처음부터 다시 훑되 색인에 있는 건은 건너뛴다.
//
// 사용: npm run fetch:rulings -- ttSpecialDecc            한 종류
//       npm run fetch:rulings -- prec ntsCgmExpc ttSpecialDecc
//       npm run fetch:rulings -- ttSpecialDecc --list-only  목록만 받고 본문은 나중에
//       npm run fetch:rulings -- ttSpecialDecc --max=500    본문 500건까지만(시험용)
//       npm run fetch:rulings -- expc admrul detc          해석례 · 행정규칙 · 헌재결정례(세법 관련만 — rulingsApi.ts keep)
//       npm run fetch:rulings -- --recent ttSpecialDecc prec ntsCgmExpc
//                                                         매일 갱신용: 목록을 최신순으로 보다가 새 건이 없는 페이지에서 멈춘다
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { DATA_DIR } from "../src/corpus/paths.ts";
import {
  fetchBody,
  listPage,
  NotSubscribedError,
  RULING_PAGE_SIZE,
  RULING_SOURCES,
  type RulingTarget,
} from "../src/corpus/rulingsApi.ts";

const oc = process.env.LAW_OC;
if (!oc) {
  console.error("LAW_OC가 없습니다. .env를 확인하세요.");
  process.exit(1);
}

const args = process.argv.slice(2);
const listOnly = args.includes("--list-only");
const recent = args.includes("--recent");
const max = Number(args.find((a) => a.startsWith("--max="))?.split("=")[1] ?? Infinity);
const targets = args.filter((a) => !a.startsWith("--")) as RulingTarget[];
if (targets.length === 0 || targets.some((t) => !(t in RULING_SOURCES))) {
  console.error(`대상을 지정하세요: ${Object.keys(RULING_SOURCES).join(" | ")}`);
  process.exit(1);
}

const DELAY_MS = 250;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface IndexLine {
  id: string;
  date: string;
  title: string;
  item: Record<string, string>;
}

async function readIndex(file: string): Promise<Map<string, IndexLine>> {
  const map = new Map<string, IndexLine>();
  if (!existsSync(file)) return map;
  let broken = 0;
  for (const line of (await readFile(file, "utf8")).split("\n")) {
    if (!line.trim()) continue;
    try {
      const l: IndexLine = JSON.parse(line);
      map.set(l.id, l);
    } catch {
      broken++; // 지난번 실행이 쓰다 꺼져 잘린 줄 — 그 건은 색인에 없는 것으로 보고 이번에 다시 받는다
    }
  }
  if (broken) console.warn(`  ${file}: 읽지 못한 줄 ${broken}개(끊긴 줄) — 건너뛰고 다시 받습니다`);
  return map;
}

async function readDone(file: string): Promise<Set<string>> {
  if (!existsSync(file)) return new Set();
  return new Set((await readFile(file, "utf8")).split("\n").filter(Boolean));
}

for (const target of targets) {
  const src = RULING_SOURCES[target];
  const dir = path.join(DATA_DIR, target);
  await mkdir(path.join(dir, "body"), { recursive: true });
  const indexFile = path.join(dir, "index.jsonl");
  const doneFile = path.join(dir, "done.txt");
  const listDoneFile = path.join(dir, "list-complete.txt");

  // ── 1. 목록 (변형별로 최신순 전체 페이지) ─────────────────────
  const index = await readIndex(indexFile);
  /** 이번 실행에서 목록에 새로 들어온 건 */
  const newIds = new Set<string>();
  const listDone = await readDone(listDoneFile);
  // keep으로 거른 건(세법과 무관한 것). 색인에는 없지만 --recent가 새 건으로 오인하지 않게 기억해 둔다.
  const excludedFile = path.join(dir, "excluded.txt");
  const excluded = await readDone(excludedFile);
  for (const variant of src.listVariants) {
    const vkey = JSON.stringify(variant);
    // --recent: 목록을 다 받은 변형도 앞쪽(최신)만 다시 본다.
    if (listDone.has(vkey) && !recent) continue;
    const vlabel = Object.values(variant).join(" ") || "전체";
    console.log(`[${src.label}] 목록 ${vlabel} (색인 ${index.size}건)`);
    let added = 0;
    try {
      for (let page = 1; ; page++) {
        const { items, totalCnt } = await listPage(oc, src, page, variant);
        if (items.length === 0) break;
        const lines: string[] = [];
        const dropped: string[] = [];
        for (const it of items) {
          const id = it[src.idField];
          if (!id || index.has(id) || excluded.has(id)) continue;
          if (src.keep && !src.keep(it)) {
            excluded.add(id);
            dropped.push(id);
            continue;
          }
          const line: IndexLine = {
            id,
            date: it[src.dateField] ?? "",
            title: it.사건명 ?? it.안건명 ?? it.행정규칙명 ?? "",
            item: it,
          };
          index.set(id, line);
          newIds.add(id);
          lines.push(JSON.stringify(line));
          added++;
        }
        if (lines.length) await appendFile(indexFile, lines.join("\n") + "\n", "utf8");
        if (dropped.length) await appendFile(excludedFile, dropped.join("\n") + "\n", "utf8");
        // 최신순이므로 새 건이 하나도 없는 페이지가 나오면 그 뒤는 이미 받은 것이다(거른 건도 새 건으로 센다).
        if (recent && lines.length === 0 && dropped.length === 0) break;
        if (page % 50 === 0) console.log(`  ${page}/${Math.ceil(totalCnt / RULING_PAGE_SIZE)}페이지, 색인 ${index.size}건`);
        if (page * RULING_PAGE_SIZE >= totalCnt) break;
        await sleep(DELAY_MS);
      }
      if (!listDone.has(vkey)) await appendFile(listDoneFile, vkey + "\n", "utf8");
      console.log(`[${src.label}] 목록 ${vlabel} 완료 (+${added}, 색인 ${index.size}건${src.keep ? `, 거름 누적 ${excluded.size}건` : ""})`);
    } catch (e) {
      console.error(`[${src.label}] 목록 ${vlabel} 중단: ${(e as Error).message}`);
      process.exitCode = 1;
      if (e instanceof NotSubscribedError) break;
    }
  }
  if (listOnly) continue;

  // ── 2. 본문 (최신순) ──────────────────────────────────────────
  const done = await readDone(doneFile);
  // 국세법령정보시스템 출처 판례는 본문 API가 "일치하는 판례가 없습니다"를 내는 경우가 있어(2026-09-13 확인) 법원 출처를 먼저 받는다.
  const isNts = (l: IndexLine) => l.item.데이터출처명 === "국세법령정보시스템";
  // --recent: 새로 들어온 건만. 원천에 본문이 없는 옛 건(판례 약 5만)을 매일 다시 두드리지 않는다.
  const todo = [...index.values()]
    .filter((l) => !done.has(l.id) && (!recent || newIds.has(l.id)))
    .sort((a, b) => Number(isNts(a)) - Number(isNts(b)));
  console.log(`[${src.label}] 본문: 받을 ${todo.length}건 (받음 ${done.size}건)`);
  let n = 0;
  let failed = 0;
  let unavailable = 0;
  for (const l of todo) {
    if (n >= max) break;
    try {
      const text = await fetchBody(oc, src, l.id);
      const shard = l.id.slice(-2);
      await mkdir(path.join(dir, "body", shard), { recursive: true });
      await writeFile(path.join(dir, "body", shard, `${l.id}.json.gz`), gzipSync(text));
      await appendFile(doneFile, l.id + "\n", "utf8");
      n++;
      if (n % 200 === 0) console.log(`  ${done.size + n}/${index.size} (${l.date})`);
    } catch (e) {
      if (e instanceof NotSubscribedError) {
        console.error(`[${src.label}] 본문 중단: ${e.message}`);
        process.exitCode = 1;
        break;
      }
      const msg = (e as Error).message;
      if (isNts(l) && (msg.includes("일치하는 판례") || msg.includes("내용 없음"))) {
        unavailable++; // 원천에 본문이 없는 것 — 실패로 세지 않고 다음에 다시 시도한다
        if (unavailable === 1) console.error(`  ${src.label} 국세법령정보시스템 출처 본문 없음(첫 사례 ${l.id}): ${msg.slice(0, 80)}`);
        await sleep(DELAY_MS);
        continue;
      }
      failed++;
      process.exitCode = 1;
      if (failed <= 5) console.error(`  실패 ${l.id} (${l.date}): ${msg}`);
      if (failed >= 50 && failed > n) {
        console.error(`[${src.label}] 실패가 너무 많아 중단합니다 (${failed}건).`);
        process.exitCode = 1;
        break;
      }
    }
    await sleep(DELAY_MS);
  }
  console.log(`[${src.label}] 본문 이번에 ${n}건 받음, 실패 ${failed}건, 원천에 본문 없음 ${unavailable}건, 누적 ${done.size + n}/${index.size}`);
}
