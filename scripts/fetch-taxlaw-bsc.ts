// 국세 기본통칙 받기(국세법령정보시스템): 법령별 · 연도별 판을 원본 그대로 저장한다.
// 저장: DATA_DIR/taxlaw/bsc/laws.json(법령 · 연도 목록) · bsc/{ntstBscId}/{연도}.json.gz(그 판 통칙 전체 원본 응답)
// 옛 판은 받은 것을 건너뛰고, 가장 최근 판은 매번 다시 받는다(같은 해에 고쳐졌을 수 있어서).
// 사용: node --env-file-if-exists=.env scripts/fetch-taxlaw-bsc.ts
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { DATA_DIR } from "../src/corpus/paths.ts";
import { taxlawAction } from "../src/corpus/taxlaw.ts";

const ROOT = path.join(DATA_DIR, "taxlaw", "bsc");
await mkdir(ROOT, { recursive: true });

const list = await taxlawAction("ASISTD001MR01", {});
if (!list.ok) {
  console.error(`기본통칙 법령 목록 실패: ${list.message}`);
  process.exit(1);
}
const laws: { ntstBscId: string; ntstNm: string }[] = list.data.bscExrDVOList ?? [];
const out: { ntstBscId: string; name: string; years: string[] }[] = [];
let fetched = 0;
let failed = 0;

for (const law of laws) {
  const y = await taxlawAction("ASISTD001MR03", { ntstBscId: law.ntstBscId });
  if (!y.ok) {
    console.error(`  ${law.ntstNm} 연도 목록 실패: ${y.message}`);
    failed++;
    continue;
  }
  const years: string[] = (y.data.bscExrDVOList ?? []).map((x: any) => String(x.rgtYr)).filter(Boolean);
  out.push({ ntstBscId: law.ntstBscId, name: law.ntstNm, years });
  await mkdir(path.join(ROOT, law.ntstBscId), { recursive: true });
  for (const [i, year] of years.entries()) {
    const file = path.join(ROOT, law.ntstBscId, `${year}.json.gz`);
    if (i > 0 && existsSync(file)) continue;
    const b = await taxlawAction("ASISTD001MR02", { ntstBscId: law.ntstBscId, rgtYr: year });
    if (!b.ok) {
      console.error(`  ${law.ntstNm} ${year} 실패: ${b.message}`);
      failed++;
      continue;
    }
    await writeFile(file, gzipSync(b.raw));
    fetched++;
    console.log(`받음 ${law.ntstNm} ${year}년 판 (${(b.data.bscExrDVOList ?? []).length}항)`);
  }
}
await writeFile(path.join(ROOT, "laws.json"), JSON.stringify({ fetchedAt: new Date().toISOString(), laws: out }, null, 2) + "\n", "utf8");
console.log(`기본통칙: 법령 ${out.length} · 새로 받은 판 ${fetched} · 실패 ${failed}`);
if (failed) process.exitCode = 1;
