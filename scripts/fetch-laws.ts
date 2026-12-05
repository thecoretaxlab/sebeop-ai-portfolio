// 수집 대상 법령의 시행일별 본문을 받아 RAW_DIR(기본 data/raw/eflaw/)에 원본 그대로(gzip) 저장한다.
// 이미 받은 버전(법령ID + 시행일자)은 다시 받지 않는다.
//
// 사용: npm run fetch:laws                          현행 · 시행예정만, 전체 법령
//       npm run fetch:laws -- --history             + 연혁(HISTORY_SINCE 이후, 미지정이면 전체)
//       npm run fetch:laws -- --history --dry-run   받을 건수만 센다
//       npm run fetch:laws -- 소득세법               해당 법률과 그 시행령 · 시행규칙만
//       npm run fetch:laws -- --exact 소득세법       이름이 정확히 같은 법령만(하위법령 제외)
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { writeFileAtomic } from "../src/corpus/atomicWrite.ts";
import { planFetch } from "../src/corpus/fetchPlan.ts";
import {
  fetchVersionText,
  resolveLawId,
  searchVersionsById,
  type LawVersion,
  type VersionStatus,
} from "../src/corpus/lawApi.ts";
import { CHECKED, MANIFEST, RAW_DIR } from "../src/corpus/paths.ts";
import { ALL_LAWS, HISTORY_SINCE, searchQueries, withSubordinates } from "../src/corpus/targets.ts";
const DELAY_MS = 300;

interface ManifestEntry extends LawVersion {
  file: string;
  fetchedAt: string;
}

const oc = process.env.LAW_OC;
if (!oc) {
  console.error("LAW_OC가 없습니다. .env.example을 참고해 .env에 넣어주세요.");
  process.exit(1);
}

const args = process.argv.slice(2);
const history = args.includes("--history");
const dryRun = args.includes("--dry-run");
const exact = args.includes("--exact");
const requested = args.filter((a) => !a.startsWith("--"));
const lawNames = requested.length > 0 ? requested : ALL_LAWS;
const names = exact ? lawNames : lawNames.flatMap(withSubordinates);
const statuses: VersionStatus[] = history ? ["현행", "시행예정", "연혁"] : ["현행", "시행예정"];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const manifest: ManifestEntry[] = existsSync(MANIFEST)
  ? JSON.parse(await readFile(MANIFEST, "utf8"))
  : [];

let fetched = 0;
let planned = 0;
let replanned = 0;
const missing: string[] = [];
const failed: string[] = [];

// 연혁 시작점이 "제정"이 아닌 법령 — 옛 명칭이 FORMER_NAMES에 빠졌을 가능성
const incomplete: string[] = [];

try {
  for (const name of names) {
    const lawId = await resolveLawId(oc, name);
    await sleep(DELAY_MS);
    if (!lawId) {
      missing.push(name);
      continue;
    }
    const versions = await searchVersionsById(oc, lawId, searchQueries(name), statuses, {
      since: history ? HISTORY_SINCE : undefined,
    });
    await sleep(DELAY_MS);

    // 시행일마다 가장 최근 공포 것을 받는다. 받아 둔 시행일이라도 더 새 공포가 나왔으면 다시 받는다(src/corpus/fetchPlan.ts).
    const todo = planFetch(versions, manifest.filter((m) => m.lawId === lawId));
    planned += todo.length;
    replanned += todo.filter((t) => t.replaces).length;

    const earliest = versions.reduce((a, b) => (b.effectiveDate < a.effectiveDate ? b : a), versions[0]);
    if (history && !HISTORY_SINCE && earliest && earliest.revisionType !== "제정") {
      incomplete.push(`${name}: 가장 이른 버전 ${earliest.effectiveDate} "${earliest.name}" (${earliest.revisionType})`);
    }

    if (dryRun) {
      const variants = [...new Set(versions.map((v) => v.name))].join(" / ");
      const from = earliest ? `${earliest.effectiveDate} ${earliest.revisionType}` : "-";
      console.log(`${name}: 받을 ${todo.length}건, 전체 ${versions.length}건, 시작 ${from} [${variants}]`);
      for (const t of todo) {
        if (t.replaces) console.log(`  다시 받을 것: ${t.version.effectiveDate} 시행 · 공포 ${t.version.promulgationDate} MST ${t.version.mst} (받아 둔 MST ${t.replaces})`);
      }
      continue;
    }

    for (const { version: v, replaces } of todo) {
      const file = `${v.lawId}/${v.effectiveDate}_${v.mst}.json.gz`; // RAW_DIR 기준 상대경로
      try {
        const text = await fetchVersionText(oc, v);
        await mkdir(path.join(RAW_DIR, v.lawId), { recursive: true });
        await writeFile(path.join(RAW_DIR, file), gzipSync(text));
        if (replaces) {
          // 같은 시행일의 옛 공포 항목을 매니페스트에서 뺀다(원본 파일은 남긴다 — CLAUDE.md 6)
          const old = manifest.findIndex((m) => m.lawId === v.lawId && m.effectiveDate === v.effectiveDate && m.mst === replaces);
          if (old >= 0) manifest.splice(old, 1);
        }
        manifest.push({ ...v, file, fetchedAt: new Date().toISOString() });
        fetched++;
        console.log(`${replaces ? "다시 받음" : "받음"}  ${v.name}  ${v.effectiveDate} (${v.status}${replaces ? ` · 공포 ${v.promulgationDate}` : ""})`);
      } catch (e) {
        failed.push(`${v.name} ${v.effectiveDate}: ${(e as Error).message}`);
      }
      await sleep(DELAY_MS);
    }
  }
} catch (e) {
  // 인증 실패 · 응답 형식 변경 같은 전체 중단 사유. 여기까지 받은 것은 아래에서 저장한다.
  console.error(`중단: ${(e as Error).message}`);
  if ((e as Error).message.startsWith("API 인증 실패")) {
    // 가정용 회선은 공인 IP가 바뀐다. 신청 정보의 IP와 대조할 수 있게 현재 IP를 보여준다.
    const ip = await fetch("https://api.ipify.org").then((r) => r.text()).catch(() => "확인 실패");
    console.error(`현재 이 PC의 공인 IP: ${ip} — open.law.go.kr 신청 정보의 IP와 같은지 확인하세요.`);
  }
  process.exitCode = 1;
}

if (dryRun) {
  console.log(`\n받을 버전 ${planned}건 (이미 받은 ${manifest.length}건 제외) — 그중 더 새 공포로 다시 받을 것 ${replanned}건`);
} else {
  manifest.sort((a, b) => a.lawId.localeCompare(b.lawId) || a.effectiveDate.localeCompare(b.effectiveDate));
  await mkdir(RAW_DIR, { recursive: true });
  // 매니페스트는 서버 조회 전체가 기대는 파일이라 쓰다 꺼져도 반쪽이 남지 않게 임시 파일 → 이름 바꾸기로 놓는다.
  await writeFileAtomic(MANIFEST, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`\n새로 받음 ${fetched}건, 누적 ${manifest.length}건`);
  // 전체 법령을 끝까지 확인했으면, 새 버전이 없었더라도 "여기까지 확인함"을 남긴다(자료 신선도 표시용).
  if (!process.exitCode && requested.length === 0 && failed.length === 0) {
    await writeFileAtomic(CHECKED, JSON.stringify({ checkedAt: new Date().toISOString() }) + "\n");
  }
}
if (missing.length) console.log(`찾지 못한 법령: ${missing.join(", ")}`);
if (incomplete.length) {
  console.log("연혁 시작이 제정이 아님 (옛 명칭 확인 필요):");
  for (const s of incomplete) console.log(`  ${s}`);
}
if (failed.length) {
  console.log("실패:");
  for (const f of failed) console.log(`  ${f}`);
  process.exitCode = 1;
}
