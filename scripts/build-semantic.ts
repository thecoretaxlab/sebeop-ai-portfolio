// 의미 검색 색인 만들기 · 늘리기. 새 문서와 글자가 바뀐 문서만 계산해 덧붙인다(중간에 멈춰도 다시 돌리면 이어서).
//
// 사용: npm run semantic                      전체(처음엔 몇 시간 — CPU만 쓴다, 비용 없음)
//       npm run semantic -- articles nts       종류만
//       npm run semantic -- --max=2000         종류마다 최대 몇 건(시험용)
// 처음 한 번은 모델(약 130MB)을 Hugging Face에서 받아 DATA_DIR/models에 둔다. 서버는 받아 둔 모델만 쓴다.
import { closeSync, existsSync, fstatSync, ftruncateSync, mkdirSync, openSync, writeSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { rulingEntries } from "../src/corpus/rulings.ts";
import { currentArticles } from "../src/search/browse.ts";
import { ntsDocs } from "../src/search/documents.ts";
import {
  clipText,
  DIM,
  embed,
  idsPath,
  quantize,
  readIds,
  SEM_DIR,
  SEM_SOURCES,
  textHash,
  vecPath,
  type SemSource,
} from "../src/search/semantic.ts";

const args = process.argv.slice(2);
const max = Number(args.find((a) => a.startsWith("--max="))?.split("=")[1] ?? Infinity);
const only = args.filter((a) => !a.startsWith("--")) as SemSource[];
const sources = only.length ? only : SEM_SOURCES;
const BATCH = 32;

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());

/** 종류별 문서: 키 · 모델에 넣을 글자 */
function items(s: SemSource): { k: string; text: string }[] {
  if (s === "articles") {
    return currentArticles(today).map((a) => ({ k: `${a.law}|${a.article}`, text: clipText(`${a.law} ${a.article} ${a.title}\n${a.text}`) }));
  }
  if (s === "rulings") {
    return rulingEntries().map((e) => ({ k: `${e.src}|${e.id}`, text: clipText(`${e.title}\n${e.summary}`) }));
  }
  // 예규: 제목(질문) + 받아 둔 요지. 요지가 새로 생기면 글자가 바뀌어 다시 계산된다.
  return ntsDocs().map((d) => ({ k: d.id, text: clipText(`${d.title}\n${d.gist ?? ""}`) }));
}

mkdirSync(SEM_DIR, { recursive: true });

for (const s of sources) {
  const { keys, hashes } = readIds(s);
  // 벡터 파일이 ids보다 길면(쓰다가 끊김) ids에 맞춰 자른다
  const fd = openSync(vecPath(s), existsSync(vecPath(s)) ? "r+" : "w+");
  const want = keys.length * DIM;
  if (fstatSync(fd).size !== want) ftruncateSync(fd, Math.min(fstatSync(fd).size, want));
  let pos = Math.min(fstatSync(fd).size, want);
  if (pos < want) {
    // 벡터가 ids보다 짧으면 ids 뒤쪽이 짝이 없다 — 드문 경우, 전체를 다시 만들라고 알리고 넘어간다
    console.error(`[${s}] 벡터(${pos / DIM}행)가 ids(${keys.length}줄)보다 짧습니다. ${vecPath(s)} · ${idsPath(s)}를 지우고 다시 만드세요.`);
    closeSync(fd);
    continue;
  }

  const all = items(s);
  const need = all.filter((x) => hashes.get(x.k) !== textHash(x.text));
  const todo = need.slice(0, max);
  console.log(`[${s}] 전체 ${all.length.toLocaleString()} · 이미 ${(all.length - need.length).toLocaleString()} · 이번에 ${todo.length.toLocaleString()}`);
  const t0 = Date.now();
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    const v = await embed(batch.map((x) => x.text), "passage", true);
    const q = quantize(v);
    writeSync(fd, Buffer.from(q.buffer, q.byteOffset, q.byteLength), 0, q.byteLength, pos);
    pos += q.byteLength;
    // 벡터를 먼저 쓰고 ids를 쓴다 — 도중에 끊기면 다음 실행이 벡터를 ids에 맞춰 자른다
    await appendFile(idsPath(s), batch.map((x) => JSON.stringify({ k: x.k, h: textHash(x.text) })).join("\n") + "\n", "utf8");
    const done = i + batch.length;
    if (done % (BATCH * 50) < BATCH || done === todo.length) {
      const rate = done / ((Date.now() - t0) / 1000);
      const eta = (todo.length - done) / rate / 60;
      console.log(`  ${s} ${done.toLocaleString()}/${todo.length.toLocaleString()} · 초당 ${rate.toFixed(0)}건 · 남은 시간 약 ${eta.toFixed(0)}분`);
    }
  }
  closeSync(fd);
}
console.log("의미 검색 색인 완료");
