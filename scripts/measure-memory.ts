// 서버가 켜질 때(warm)와 같은 순서로 색인을 읽으며 단계마다 힙 사용량을 찍고, 키워드 검색 몇 번의 시간을 잰다.
// 서버(2GB, 힙 한도 1.5GB)에 올리기 전에 돌려 본다 — 2026-10-06 새 판이 색인을 읽다 힙 한도에 걸려 재시작을 반복했다(lessons 54).
// 실행(서버와 같은 조건): SEMANTIC=off node --expose-gc --max-old-space-size=1536 --env-file=.env scripts/measure-memory.ts
// 기준(2026-10-06, 노트북 자료): warm 뒤 힙 약 700MB · rss 약 1.0GB. 1.2GB를 넘으면 서버에 올리지 않는다.
import { loadCorpus } from "../src/corpus/corpus.ts";
import { rulingIndexInfo, searchRulings } from "../src/corpus/rulings.ts";
import { buildArticleIndex } from "../src/search/browse.ts";
import { warmDocuments } from "../src/search/documents.ts";
import { runSearch } from "../src/search/search.ts";

const mb = (n: number) => (n / 1048576).toFixed(0).padStart(5);
function mem(label: string): void {
  (globalThis as { gc?: () => void }).gc?.();
  const m = process.memoryUsage();
  console.log(`${label.padEnd(20)} heap ${mb(m.heapUsed)}MB  rss ${mb(m.rss)}MB  ext ${mb(m.external)}MB`);
}

const today = new Date().toISOString().slice(0, 10);
mem("start");
const corpus = loadCorpus();
if (process.argv.includes("--check") && corpus.byId.size === 0) throw new Error("법령 자료가 없어 배포 검사를 할 수 없습니다. LAW_DATA_DIR를 확인하세요.");
mem("loadCorpus");
warmDocuments();
mem("warmDocuments");
buildArticleIndex(today);
mem("buildArticleIndex");
await searchRulings("준비");
mem("searchRulings");
const t = Date.now();
await runSearch("준비", { today });
mem(`runSearch ${((Date.now() - t) / 1000).toFixed(1)}s`);
for (const q of ["사업자등록 임대주택", "이월결손금 재결례", "가산세 감면 판례", "비과세 식대 예규"]) {
  const t2 = Date.now();
  await runSearch(q, { today });
  console.log(`  "${q}" ${((Date.now() - t2) / 1000).toFixed(2)}s`);
}
mem("after searches");
if (process.argv.includes("--check") && process.memoryUsage().heapUsed > 1.2 * 1024 ** 3) throw new Error("준비 후 힙이 1.2GB를 넘어 배포를 중단합니다.");
console.log("ruling index:", JSON.stringify(rulingIndexInfo()));
