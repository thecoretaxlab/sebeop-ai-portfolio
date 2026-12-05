// 국세청 세법집행기준 받기(국세법령정보시스템) + 항목별 본문 추출.
//
// 집행기준은 세목별 책(15권)이고, 해마다가 아니라 몇 해에 한 번 새 판(rgtYr)이 나온다.
// 사이트는 항목 목차(번호 · 제목 · 시작 쪽)만 조회로 주고, 본문은 그 판의 PDF로만 보여 준다.
// 그래서 (1) 목차 원본과 PDF를 원본 그대로 저장하고 (2) PDF 글자를 쪽별로 뽑아 목차 쪽 범위 · 항목 제목으로 잘라
// 항목별 본문(파생 자료)을 만든다.
//
// 조회(2026-09-30 확인):
//   - 책 목록: /js/common/common_st.js 의 Biz.exeBaseStttList = [{ntstBscId, ntstPlcnBkId, ntstNm}, …]
//   - ASISTE001MR03 {ntstBscId, ntstPlcnBkId} → exeBaseDVOList: 판별 {rgtYr, plcnDt, ntstPlcnBkTtl, fleId, fleSn}
//   - ASISTE001MR02 {ntstBscId, rgtYr}        → exeBaseDVOList: 목차 {ntstExrBaseSn, ntstTextNm, srtOrdr(PDF 쪽), lawClCd(5 = 항목. 2024 판은 전부 5)}
//   - PDF: GET /downloadFile.do?fleId=…&fleSn=… (화면의 "저장" 버튼과 같은 주소)
//
// 저장(DATA_DIR/taxlaw/exe/):
//   books.json                                   책 · 판 목록, 받은 판(fleId · fleSn · 크기)
//   {ntstBscId}_{ntstPlcnBkId}/{rgtYr}.pdf         그 판 PDF 원본
//   {ntstBscId}_{ntstPlcnBkId}/items-{rgtYr}.json.gz  목차 조회 원본 응답
//   {ntstBscId}_{ntstPlcnBkId}/{rgtYr}.items.jsonl    항목별 본문(파생) — src/corpus/exeBase.ts가 읽는다
//   {ntstBscId}_{ntstPlcnBkId}/{rgtYr}.missing.json   PDF에서 머리를 못 찾아 뺀 목차 항목(원천 목차의 이상 확인용)
//
// 최신 판만 받는다. 이미 받은 판은 fleId · fleSn이 같으면 건너뛴다(같은 해에 파일이 바뀌면 다시 받는다).
// 옛 판은 books.json에 기록만 한다 — 받으려면 --all-editions.
//
// 사용: node --env-file-if-exists=.env scripts/fetch-taxlaw-exe.ts [--all-editions] [--extract-only] [--force-extract]
//   요청 간격: 조회는 taxlawAction의 TAXLAW_INTERVAL_MS(다른 수집과 겹치면 3000으로), PDF 등 GET은 항상 3초 이상.
import { existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { TAXLAW_UA, taxlawAction } from "../src/corpus/taxlaw.ts";
import { EXE_BOOKS, EXE_ROOT, exeBookDir, type ExeBook, type ExeItem } from "../src/corpus/exeBase.ts";

const SITE = "https://taxlaw.nts.go.kr";
const INTERVAL_MS = Math.max(3000, Number(process.env.TAXLAW_INTERVAL_MS ?? 3000));
const args = new Set(process.argv.slice(2));
const ALL_EDITIONS = args.has("--all-editions");
const EXTRACT_ONLY = args.has("--extract-only");
const FORCE_EXTRACT = args.has("--force-extract");

interface Edition {
  rgtYr: string;
  plcnDt: string;
  title: string;
  fleId: string;
  fleSn: string;
}
interface BookRecord extends ExeBook {
  editions: Edition[];
  latest?: string;
  downloaded: { rgtYr: string; fleId: string; fleSn: string; bytes: number; items: number; at: string }[];
}

let lastGet = 0;
async function politeGet(url: string): Promise<{ ok: true; body: Buffer; type: string } | { ok: false; message: string }> {
  const wait = lastGet + INTERVAL_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastGet = Date.now();
  try {
    const res = await fetch(url, { headers: { "user-agent": TAXLAW_UA }, signal: AbortSignal.timeout(120_000) });
    if (!res.ok) return { ok: false, message: `HTTP ${res.status}` };
    return { ok: true, body: Buffer.from(await res.arrayBuffer()), type: res.headers.get("content-type") ?? "" };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

/** 책 목록: 사이트 스크립트에서 읽고, 못 읽으면 코드에 둔 목록(2026-09-30 기준)을 쓴다. */
async function loadBooks(): Promise<ExeBook[]> {
  const r = await politeGet(`${SITE}/js/common/common_st.js`);
  if (r.ok) {
    const js = r.body.toString("utf8");
    const block = js.match(/exeBaseStttList\s*=\s*\[([\s\S]*?)\];/)?.[1] ?? "";
    const found = [...block.matchAll(/ntstBscId\s*:\s*["'](\d+)["']\s*,\s*ntstPlcnBkId\s*:\s*["'](\d+)["']\s*,\s*ntstNm\s*:\s*["']([^"']+)["']/g)].map(
      ([, ntstBscId, ntstPlcnBkId, name]) => ({ ntstBscId, ntstPlcnBkId, name: name.trim() }),
    );
    if (found.length) {
      const known = new Map(EXE_BOOKS.map((b) => [b.ntstBscId, b]));
      const out: ExeBook[] = [];
      for (const f of found) {
        const k = known.get(f.ntstBscId);
        if (!k) console.warn(`  새 집행기준 책 발견: ${f.name}(${f.ntstBscId}) — exeBase.ts EXE_BOOKS에 법령명을 추가하세요.`);
        out.push({ ...f, law: k?.law ?? "" });
      }
      return out;
    }
    console.warn("  common_st.js에서 책 목록을 찾지 못해 코드의 목록을 씁니다.");
  } else console.warn(`  common_st.js 받기 실패(${r.message}) — 코드의 목록을 씁니다.`);
  process.exitCode = 1; // 저장된 목록으로 계속하더라도 새 판 목록 확인 실패는 남긴다.
  return EXE_BOOKS;
}

async function fetchBooks(): Promise<BookRecord[]> {
  const prev = new Map<string, BookRecord>();
  const booksFile = path.join(EXE_ROOT, "books.json");
  if (existsSync(booksFile)) for (const b of JSON.parse(readFileSync(booksFile, "utf8")).books as BookRecord[]) prev.set(b.ntstBscId, b);

  // 한 PDF를 여러 책이 함께 쓴다(개별소비세 · 인지세 · 주세 · 주류면허법 = 한 권). 같은 파일은 한 번만 받는다.
  const fileAt = new Map<string, string>();
  for (const b of prev.values())
    for (const d of b.downloaded) {
      const p = path.join(exeBookDir(b), `${d.rgtYr}.pdf`);
      if (existsSync(p)) fileAt.set(`${d.fleId}|${d.fleSn}`, p);
    }

  const books = await loadBooks();
  const out: BookRecord[] = [];
  let pdfs = 0;
  let failed = 0;
  for (const book of books) {
    const rec: BookRecord = { ...book, editions: [], downloaded: prev.get(book.ntstBscId)?.downloaded ?? [] };
    out.push(rec);
    const ed = await taxlawAction("ASISTE001MR03", { ntstBscId: book.ntstBscId, ntstPlcnBkId: book.ntstPlcnBkId });
    if (!ed.ok) {
      console.error(`  ${book.name} 판 목록 실패: ${ed.message}`);
      rec.editions = prev.get(book.ntstBscId)?.editions ?? [];
      failed++;
      continue;
    }
    rec.editions = (ed.data.exeBaseDVOList ?? [])
      .map((e: any) => ({ rgtYr: String(e.rgtYr), plcnDt: String(e.plcnDt ?? ""), title: String(e.ntstPlcnBkTtl ?? ""), fleId: String(e.fleId ?? ""), fleSn: String(e.fleSn ?? "") }))
      .filter((e: Edition) => /^\d{4}$/.test(e.rgtYr))
      .sort((a: Edition, b: Edition) => b.rgtYr.localeCompare(a.rgtYr));
    rec.latest = rec.editions[0]?.rgtYr;
    const dir = exeBookDir(book);
    await mkdir(dir, { recursive: true });

    for (const e of ALL_EDITIONS ? rec.editions : rec.editions.slice(0, 1)) {
      const pdfFile = path.join(dir, `${e.rgtYr}.pdf`);
      const itemsFile = path.join(dir, `items-${e.rgtYr}.json.gz`);
      const have = rec.downloaded.find((d) => d.rgtYr === e.rgtYr);
      const same = have && have.fleId === e.fleId && have.fleSn === e.fleSn && existsSync(pdfFile) && existsSync(itemsFile);
      if (same) continue;

      const it = await taxlawAction("ASISTE001MR02", { ntstBscId: book.ntstBscId, rgtYr: e.rgtYr });
      if (!it.ok) {
        console.error(`  ${book.name} ${e.rgtYr} 목차 실패: ${it.message}`);
        failed++;
        continue;
      }
      if (!e.fleId || !e.fleSn) {
        console.error(`  ${book.name} ${e.rgtYr}: 판에 PDF 파일 번호가 없습니다.`);
        failed++;
        continue;
      }
      const shared = fileAt.get(`${e.fleId}|${e.fleSn}`);
      const pdf = shared
        ? { ok: true as const, body: await readFile(shared), type: "application/pdf" }
        : await politeGet(`${SITE}/downloadFile.do?fleId=${encodeURIComponent(e.fleId)}&fleSn=${encodeURIComponent(e.fleSn)}`);
      if (!pdf.ok || pdf.body.subarray(0, 5).toString("latin1") !== "%PDF-") {
        console.error(`  ${book.name} ${e.rgtYr} PDF 실패: ${pdf.ok ? `PDF가 아닌 응답(${pdf.type})` : pdf.message}`);
        failed++;
        continue;
      }
      await writeFile(pdfFile, pdf.body);
      await writeFile(itemsFile, gzipSync(it.raw));
      fileAt.set(`${e.fleId}|${e.fleSn}`, pdfFile);
      const items = (it.data.exeBaseDVOList ?? []).length;
      rec.downloaded = [
        ...rec.downloaded.filter((d) => d.rgtYr !== e.rgtYr),
        { rgtYr: e.rgtYr, fleId: e.fleId, fleSn: e.fleSn, bytes: pdf.body.length, items, at: new Date().toISOString() },
      ].sort((a, b) => b.rgtYr.localeCompare(a.rgtYr));
      pdfs++;
      console.log(`받음 ${book.name} ${e.rgtYr}년 판 (${shared ? "같은 PDF 복사 " : ""}PDF ${(pdf.body.length / 1e6).toFixed(1)}MB · 목차 ${items}줄)`);
    }
  }
  await writeFile(booksFile, JSON.stringify({ fetchedAt: new Date().toISOString(), books: out }, null, 2) + "\n", "utf8");
  console.log(`집행기준 책 ${out.length} · 새로 받은 판 ${pdfs} · 실패 ${failed}`);
  if (failed) process.exitCode = 1;
  return out;
}

// ── 본문 추출 ────────────────────────────────────────────────────

/** " 1의2-0-1  용어의 정의" → { no: "1의2-0-1", title: "용어의 정의" }. 긴 제목은 목차에 줄바꿈이 들어 있다. */
export function splitItemName(name: string): { no: string; title: string } | undefined {
  const m = name.replace(/\s+/g, " ").trim().match(/^(\d+(?:의\d+)?-\d+(?:의\d+)?-\d+(?:의\d+)?)\s+(.+)$/u);
  return m ? { no: m[1], title: m[2].trim() } : undefined;
}

const squeeze = (s: string) => s.replace(/\s+/g, "");

/** 쪽 첫 줄의 머리말: 짝수 쪽 "44_ 양도소득세 집행기준", 홀수 쪽 "제2장 1세대 1주택 비과세 _7" · "✲ 개별소비세 _1" */
const isRunningHead = (line: string) => {
  const c = squeeze(line);
  return /^\d+_/.test(c) || (/_\d+$/.test(c) && c.length <= 60);
};

/** 어떤 항목이든 머리 줄("집행기준 12-34의2-5 …") — 본문 끝을 가르는 데 쓴다 */
const ANY_HEADING = /^집행기준\d+(?:의\d+)?(?:[∼~]\d+(?:의\d+)?)?-\d+(?:의\d+)?-\d+/;

/** 본문 끝에 붙은 장 · 편 제목("제2장 1세대 1주택 비과세", "✲ 인지세") */
const isSectionTitle = (line: string) => {
  const c = squeeze(line);
  return /^✲/.test(c) || /^\S{2,30}집행기준$/.test(c) || (/^제\d+(?:의\d+)?[편장절]/.test(c) && c.length <= 40 && !/[.다]$/.test(c));
};

/** 편 표시 줄("Ⅱ. 법인세법 _83", "Ⅲ 소득세법") → 법률 공식 이름. 집행기준이 있는 법률 이름만 받는다. */
const PART_LAWS = new Map(EXE_BOOKS.map((b) => [squeeze(b.law), b.law]));
function partOf(line: string): string | undefined {
  const m = squeeze(line).match(/^[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]\.?(.+?)(?:_\d+)?$/);
  return m ? PART_LAWS.get(m[1]) : undefined;
}

/** 책 끝 부록이 시작하는 줄: "2024년 세법집행기준 신구조문 대비표 (소득세)", 판권 면 "이 책에 실린 내용을 실무에 적용할 때는 …" */
const isBackMatter = (line: string) => {
  const c = squeeze(line);
  return c.includes("신구조문대비표") || c.startsWith("이책에실린내용을") || c === "발행일자";
};

/**
 * 항목 머리("집행기준 97의2-163의2-1 제목") 줄인지. 띄어쓰기는 무시한다.
 * 번호 뒤는 제목으로 이어져야 한다 — "89-154-1"로 "89-154-10"을 잡지 않되, 제목이 숫자 · "의"로 시작하는 경우
 * ("1세대의 정의", "의제배당")도 찾는다. 제목이 다음 줄로 넘어가 번호만 있는 줄도 머리로 본다.
 */
function isHeading(line: string, no: string, titleC: string): boolean {
  const key = squeeze(`집행기준${no}`);
  const c = squeeze(line);
  if (!c.startsWith(key)) return false;
  const rest = c.slice(key.length);
  if (rest === "") return true;
  const n = Math.min(rest.length, titleC.length, 4);
  return rest.slice(0, n) === titleC.slice(0, n);
}

/** 머리를 찾지 못한 목차 항목 — 사이트 목차에 다른 책 항목이 섞여 있거나(국세기본법 2024 판에 주류면허법 47항목) PDF에 없는 항목 */
export interface ExeMissing {
  sn: string;
  no: string;
  title: string;
  page: number;
}

async function extractBook(book: ExeBook, rgtYr: string): Promise<{ items: number; missing: ExeMissing[] } | undefined> {
  const dir = exeBookDir(book);
  const pdfFile = path.join(dir, `${rgtYr}.pdf`);
  const itemsFile = path.join(dir, `items-${rgtYr}.json.gz`);
  const outFile = path.join(dir, `${rgtYr}.items.jsonl`);
  if (!existsSync(pdfFile) || !existsSync(itemsFile)) return undefined;
  if (!FORCE_EXTRACT && existsSync(outFile) && statSync(outFile).mtimeMs > statSync(pdfFile).mtimeMs) return undefined;

  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(await readFile(pdfFile)));
  const { text } = await extractText(pdf, { mergePages: false });

  // 책 전체를 줄 하나의 배열로(쪽 머리말은 뺀다). pageStart[p] = p쪽(1부터) 첫 줄 위치.
  // lawAt[i] = 그 줄이 속한 편의 법률 — 국제조세 집행기준은 "Ⅰ 국제조세조정에 관한 법률 · Ⅱ. 법인세법 · Ⅲ. 소득세법"
  // 세 편으로 되어 있어 번호 첫 마디가 편마다 다른 법의 조문이다. 편 표시가 없는 책은 책의 법률.
  const lines: string[] = [];
  const lawAt: string[] = [];
  const pageStart: number[] = [0];
  let partLaw = book.law;
  for (const page of text as string[]) {
    pageStart.push(lines.length);
    const ls = page.split("\n").filter((l) => l.trim() !== "");
    // 홀수 쪽 머리말("Ⅱ. 법인세법 _83")도 편 표시다
    if (ls.length) partLaw = partOf(ls[0]) ?? partLaw;
    if (ls.length && isRunningHead(ls[0])) ls.shift();
    for (const l of ls) {
      partLaw = partOf(l) ?? partLaw;
      lines.push(l);
      lawAt.push(partLaw);
    }
  }
  pageStart.push(lines.length);
  const startOf = (p: number) => pageStart[Math.min(Math.max(p, 1), pageStart.length - 1)];

  const toc: any[] = JSON.parse(gunzipSync(await readFile(itemsFile)).toString("utf8")).data.ASISTE001MR02.exeBaseDVOList ?? [];
  const rows = toc
    .filter((r) => String(r.lawClCd) === "5")
    .map((r) => ({ sn: String(r.ntstExrBaseSn), page: Number(r.srtOrdr), ...splitItemName(String(r.ntstTextNm ?? "")) }))
    .filter((r): r is { sn: string; page: number; no: string; title: string } => !!r.no);

  // 1) 목차 항목마다 머리 줄 위치: 목차 쪽 앞뒤 한 쪽 안에서, 앞 항목보다 뒤에 있는 것을 먼저
  const found: { row: (typeof rows)[number]; at: number }[] = [];
  const missing: ExeMissing[] = [];
  let last = -1;
  for (const r of rows) {
    const titleC = squeeze(r.title);
    const from = startOf(r.page - 1);
    const to = startOf(r.page + 2);
    let at = -1;
    for (let i = Math.max(from, last + 1); i < to && at < 0; i++) if (isHeading(lines[i], r.no, titleC)) at = i;
    for (let i = from; i < to && at < 0; i++) if (isHeading(lines[i], r.no, titleC)) at = i;
    // 목차 번호와 PDF 번호가 다른 경우("44-0-32" ↔ PDF "44-0-3의2", "75-75의9-1" ↔ "75∼75의9-0-1"): 제목 전체로 찾는다
    // (목차 순서가 PDF 순서와 다를 수 있어 앞 항목 위치에 매이지 않는다: 법인세 2024 판 44-0-4 · 44-0-33)
    for (let i = from; i < to && at < 0; i++) {
      const c = squeeze(lines[i]);
      if (ANY_HEADING.test(c) && c.endsWith(titleC)) at = i;
    }
    if (at < 0) {
      missing.push({ sn: r.sn, no: r.no, title: r.title, page: r.page });
      continue;
    }
    found.push({ row: r, at });
    last = Math.max(last, at);
  }
  // 2) 본문 = 머리 다음 줄부터 이 책의 다음 항목 머리 앞까지. 본문 줄이 "집행기준 9-4의3-1 산식의 …"처럼
  //    다른 항목을 가리키며 시작할 수 있어 아무 머리 모양에서나 끊지 않는다. 책의 마지막 항목만 5쪽까지,
  //    머리 모양 줄에서 끊는다(뒤는 부록 · 한 PDF에 묶인 다음 책).
  const heads = [...new Set(found.map((f) => f.at))].sort((a, b) => a - b);
  const items: ExeItem[] = [];
  for (const { row: r, at } of found) {
    const next = heads.find((h) => h > at);
    const end = next ?? startOf(r.page + 5);
    let body: string[] = [];
    for (let i = at + 1; i < end; i++) {
      if (isBackMatter(lines[i])) break;
      if (next === undefined && ANY_HEADING.test(squeeze(lines[i]))) break;
      body.push(lines[i]);
    }
    // 머리 줄에 제목이 다 안 들어가 다음 줄로 넘친 경우(번호만 있는 머리 줄 포함): 제목 나머지를 본문에서 뗀다.
    // PDF 제목이 목차 제목과 글자가 조금 다를 수 있어(재건축 주택에 ↔ 재건축주택의) 길이로 가늠한다 — 머리 줄에 든 제목 +
    // 다음 줄이 목차 제목 길이를 3자 넘게 넘지 않고, 다음 줄 첫 두 글자가 제목에 있으면 제목의 나머지로 본다(최대 2줄).
    const titleC = squeeze(r.title);
    let headRest = squeeze(lines[at]).replace(/^집행기준[\d의∼~-]+/, "");
    for (let k = 0; k < 2 && body.length && headRest.length < titleC.length - 1; k++) {
      const nextC = squeeze(body[0]);
      if (headRest.length + nextC.length > titleC.length + 3 || !titleC.includes(nextC.slice(0, 2))) break;
      headRest += nextC;
      body = body.slice(1);
    }
    while (body.length && isSectionTitle(body[body.length - 1])) body.pop();
    items.push({ sn: r.sn, no: r.no, title: r.title, text: body.join("\n").trim(), page: r.page, law: lawAt[at] ?? book.law, bookTitle: book.name, rgtYr });
  }
  await writeFile(outFile, items.map((x) => JSON.stringify(x)).join("\n") + "\n", "utf8");
  await writeFile(path.join(dir, `${rgtYr}.missing.json`), JSON.stringify(missing, null, 1) + "\n", "utf8");
  return { items: items.length, missing };
}

// ── 실행 ─────────────────────────────────────────────────────────

await mkdir(EXE_ROOT, { recursive: true });
const books: BookRecord[] = EXTRACT_ONLY
  ? JSON.parse(readFileSync(path.join(EXE_ROOT, "books.json"), "utf8")).books
  : await fetchBooks();

for (const b of books) {
  for (const d of b.downloaded) {
    if (!ALL_EDITIONS && d.rgtYr !== b.latest) continue;
    const r = await extractBook(b, d.rgtYr);
    if (!r) continue;
    console.log(`추출 ${b.name} ${d.rgtYr}년 판: 항목 ${r.items} · 머리 못 찾음 ${r.missing.length}`);
    for (const m of r.missing.slice(0, 5)) console.log(`    못 찾음: ${m.no} ${m.title} (목차 ${m.page}쪽)`);
  }
}
