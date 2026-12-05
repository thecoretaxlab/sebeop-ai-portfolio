// 매일 갱신: 법령 개정 · 새 재결례 · 판례 · 예규를 받아 색인을 다시 만들고, 무엇이 바뀌었는지 기록한다.
// 검색 서버가 매일 새벽 스스로 부른다(src/web/server.ts). 손으로 돌려도 된다: npm run update
//
// 순서: 1) 법령 현행 · 시행예정(새 공포 · 개정)  2) 3단비교(법령이 성공한 날만)  3) 재결례 · 판례 새 건  4) 예규 목록 새 건
//       5) 법제처 해석례 · 헌재결정례 새 건  6) 행정규칙(월요일만, 목록 전체 다시 훑기)  7) 새 본문이 있으면 조문 참조 색인 재생성
// 손으로 행정규칙까지 돌리려면: npm run update -- --admrul
// 기록: DATA_DIR/logs/updates.jsonl (한 줄 = 한 번 실행) · DATA_DIR/logs/update-YYYYMMDD.log (자세한 출력)
// 원본 보존(CLAUDE.md 6): 받는 스크립트가 원본을 그대로 저장한다. 여기서는 순서만 정하고 결과를 센다.
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, readFileSync } from "node:fs";
import { appendFile, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR, MANIFEST } from "../src/corpus/paths.ts";
import { createUpdateMonitor } from "../src/ops/updateHealth.ts";
import { inspectUpdateLock } from "./update-lock.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const LOG_DIR = path.join(DATA_DIR, "logs");
const LOCK = path.join(LOG_DIR, "update.lock");

interface Step {
  name: string;
  script: string;
  args: string[];
  /** 이 단계가 성공해야 돈다 — 실패했으면 건너뛰고 failures에 "(건너뜀)"으로 남긴다 */
  needs?: string;
  /** false면 오늘은 돌리지 않는다(실패로 세지 않음) */
  when?: () => boolean;
  /** 돌리기 직전에 할 일 */
  prepare?: () => Promise<void>;
}

/** 서울 기준 요일(0=일) */
const seoulWeekday = () =>
  ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Seoul", weekday: "short" }).format(new Date()));
const forceAdmrul = process.argv.includes("--admrul");

const STEPS: Step[] = [
  { name: "법령", script: "scripts/fetch-laws.ts", args: [] },
  // 3단비교는 그날의 현행 법률 · 시행령 · 시행규칙 MST 묶음을 기준으로 받는다. 법령 갱신이 실패한 날 받으면
  // 우리가 가진 법령 원본과 기준이 어긋날 수 있어, 법령 단계가 성공한 날만 돌린다.
  { name: "3단비교", script: "scripts/fetch-thdcmp.ts", args: [], needs: "법령" },
  { name: "재결례 · 판례", script: "scripts/fetch-rulings.ts", args: ["--recent", "ttSpecialDecc", "prec"] },
  { name: "예규 목록", script: "scripts/fetch-rulings.ts", args: ["--recent", "--list-only", "ntsCgmExpc"] },
  { name: "해석례 · 헌재결정례", script: "scripts/fetch-rulings.ts", args: ["--recent", "expc", "detc"] },
  // 국세법령정보시스템 목록(예규 요지 · 판례 · 심사례): 최신 쪽부터 새 건이 없는 쪽까지. 보통 종류마다 1~2쪽.
  { name: "국세청 판례 · 심사례 · 예규 요지", script: "scripts/fetch-taxlaw-list.ts", args: ["--recent"] },
  // 기본통칙은 해마다 한 번 남짓 바뀐다. 주 1회 최신 판만 다시 받는다(약 45건 요청).
  { name: "기본통칙(주간)", script: "scripts/fetch-taxlaw-bsc.ts", args: [], when: () => forceAdmrul || seoulWeekday() === 1 },
  // 집행기준은 2년마다 새 판. 주 1회 판 목록만 확인하고(약 16건 요청) 새 판일 때만 PDF를 받아 다시 뽑는다.
  { name: "집행기준(주간)", script: "scripts/fetch-taxlaw-exe.ts", args: [], when: () => forceAdmrul || seoulWeekday() === 1 },
  // 행정규칙은 --recent가 맞지 않는다: 새 버전이 나오면 옛 버전의 현행 표시가 바뀌는데 목록 앞쪽만 봐서는 그걸 모른다.
  // 대신 주 1회 목록 전체(약 90쪽)를 다시 훑는다. 받은 본문은 건너뛰므로 새 버전 본문만 받는다.
  {
    name: "행정규칙(주간)",
    script: "scripts/fetch-rulings.ts",
    args: ["admrul"],
    when: () => forceAdmrul || seoulWeekday() === 1,
    prepare: () => rm(path.join(DATA_DIR, "admrul", "list-complete.txt"), { force: true }),
  },
];
const INDEX_STEP: Step = { name: "조문 참조 색인", script: "scripts/index-rulings.ts", args: [] };
const CITATIONS_STEP: Step = { name: "인용 사슬 색인", script: "scripts/index-citations.ts", args: [] };
const SEMANTIC_STEP: Step = { name: "의미 검색 색인", script: "scripts/build-semantic.ts", args: [] };

const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).length : 0);

function snapshot() {
  const manifest: any[] = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, "utf8")) : [];
  return {
    versions: new Set(manifest.map((m) => `${m.lawId}:${m.effectiveDate}`)),
    manifest,
    tt: lines(path.join(DATA_DIR, "ttSpecialDecc", "index.jsonl")),
    ttBody: lines(path.join(DATA_DIR, "ttSpecialDecc", "done.txt")),
    prec: lines(path.join(DATA_DIR, "prec", "index.jsonl")),
    precBody: lines(path.join(DATA_DIR, "prec", "done.txt")),
    nts: lines(path.join(DATA_DIR, "ntsCgmExpc", "index.jsonl")),
    expc: lines(path.join(DATA_DIR, "expc", "index.jsonl")),
    expcBody: lines(path.join(DATA_DIR, "expc", "done.txt")),
    detc: lines(path.join(DATA_DIR, "detc", "index.jsonl")),
    detcBody: lines(path.join(DATA_DIR, "detc", "done.txt")),
    admrul: lines(path.join(DATA_DIR, "admrul", "index.jsonl")),
  };
}

function run(step: Step, log: NodeJS.WritableStream): Promise<number> {
  return new Promise((resolve) => {
    log.write(`\n── ${step.name} (${step.script} ${step.args.join(" ")}) ${new Date().toISOString()}\n`);
    const child = spawn(process.execPath, ["--env-file-if-exists=.env", step.script, ...step.args], { cwd: ROOT });
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.on("close", (code) => resolve(code ?? 1));
    child.on("error", (e) => {
      log.write(`실행 실패: ${e.message}\n`);
      resolve(1);
    });
  });
}

await mkdir(LOG_DIR, { recursive: true });
// 잠금 판정(소유자 확인 · 12시간 상한)은 scripts/update-lock.ts — 관리자 화면과 같은 기준이어야 한다.
const lock = inspectUpdateLock(LOCK);
if (lock.held) {
  console.log(`다른 갱신이 진행 중입니다(update.lock pid ${lock.pid ?? "?"}, ${Math.round((lock.ageMs ?? 0) / 60_000)}분 경과: ${lock.reason}). 건너뜁니다.`);
  process.exit(0);
}
if (lock.owner !== "none") console.log(`남은 update.lock을 무시하고 시작합니다(${lock.reason}).`);
// pid 한 줄만 쓰고 다시 건드리지 않는다 — 파일 mtime이 시작 시각이다.
await writeFile(LOCK, String(process.pid));

const started = new Date();
const stamp = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(started).replaceAll("-", "");
const logFile = path.join(LOG_DIR, `update-${stamp}.log`);
const log = createWriteStream(logFile, { flags: "a" });
let monitor: ReturnType<typeof createUpdateMonitor> | undefined;
async function tracked(step: Step): Promise<number> {
  await monitor!.step(step.name, "running");
  try {
    await step.prepare?.();
    const code = await run(step, log);
    await monitor!.step(step.name, code === 0 ? "success" : "failed");
    return code;
  } catch (e) { await monitor!.step(step.name, "failed"); throw e; }
}

try {
  monitor = createUpdateMonitor(DATA_DIR);
  await monitor.start(started.toISOString());
  const before = snapshot();
  const failures: string[] = [];
  const skipped: string[] = [];
  for (const step of STEPS) {
    if (step.when && !step.when()) {
      skipped.push(step.name);
      continue;
    }
    if (step.needs && failures.includes(step.needs)) {
      log.write(`\n── ${step.name}: ${step.needs} 단계가 실패해 건너뜀\n`);
      failures.push(`${step.name}(건너뜀)`);
      await monitor.step(step.name, "blocked");
      continue;
    }
    const code = await tracked(step);
    if (code !== 0) failures.push(step.name);
  }
  let after = snapshot();
  if (
    after.ttBody > before.ttBody ||
    after.precBody > before.precBody ||
    after.expcBody > before.expcBody ||
    after.detcBody > before.detcBody
  ) {
    const code = await tracked(INDEX_STEP);
    if (code !== 0) failures.push(INDEX_STEP.name);
    // 인용 사슬(선례 지도의 기둥 선례)도 본문이 늘었을 때 다시 — 재결례 14만 건을 읽어 몇 분
    const code2 = await tracked(CITATIONS_STEP);
    if (code2 !== 0) failures.push(CITATIONS_STEP.name);
    after = snapshot();
  }
  // 의미 검색: 개정된 조문 · 새 사건 · 새로 받은 예규 요지만 다시 계산한다(받아 둔 모델이 있을 때만 — 처음 만들기는 npm run semantic)
  if (process.env.SEMANTIC !== "off" && existsSync(path.join(DATA_DIR, "models"))) {
    const code = await tracked(SEMANTIC_STEP);
    if (code !== 0) failures.push(SEMANTIC_STEP.name);
  }

  const newVersions = after.manifest
    .filter((m) => !before.versions.has(`${m.lawId}:${m.effectiveDate}`))
    .map((m) => ({ name: m.name, effectiveDate: m.effectiveDate, promulgationDate: m.promulgationDate, revisionType: m.revisionType, status: m.status }));

  const summary = {
    at: started.toISOString(),
    finishedAt: new Date().toISOString(),
    ok: failures.length === 0,
    failures,
    /** 오늘 돌 차례가 아니어서 건너뛴 단계(실패 아님) */
    skipped,
    newVersions,
    added: {
      ttSpecialDecc: after.tt - before.tt,
      prec: after.prec - before.prec,
      ntsCgmExpc: after.nts - before.nts,
      expc: after.expc - before.expc,
      detc: after.detc - before.detc,
      /** 행정규칙 새 버전(주간 단계가 돈 날만 0이 아닐 수 있다) */
      admrul: after.admrul - before.admrul,
    },
    log: path.basename(logFile),
  };
  await appendFile(path.join(LOG_DIR, "updates.jsonl"), JSON.stringify(summary) + "\n", "utf8");
  await monitor.finish(summary.ok);
  console.log(
    `갱신 ${summary.ok ? "완료" : `일부 실패(${failures.join(", ")})`}: 새 법령 버전 ${newVersions.length}건, ` +
      `재결례 +${summary.added.ttSpecialDecc}, 판례 +${summary.added.prec}, 예규 +${summary.added.ntsCgmExpc}, ` +
      `해석례 +${summary.added.expc}, 헌재 +${summary.added.detc}, 행정규칙 +${summary.added.admrul} — 자세한 기록 ${logFile}`,
  );
  if (!summary.ok) process.exitCode = 1;
  // 이용 기록 집계 · 주간 요약(DATA_DIR/stats · digest). 실패해도 갱신 결과와 무관하다 — 한 줄만 남긴다
  try {
    const { spawnSync } = await import("node:child_process");
    const r = spawnSync(process.execPath, ["--env-file-if-exists=.env", "scripts/digest-events.ts"], { cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8", timeout: 120_000 });
    console.log(r.status === 0 ? `이용 기록 집계 완료` : `이용 기록 집계 실패(종료 ${r.status}): ${(r.stderr || r.stdout || "").trim().split("\n").at(-1) ?? ""}`);
  } catch (e) {
    console.log(`이용 기록 집계 실패: ${(e as Error).message}`);
  }
} catch (e) {
  await monitor?.finish(false);
  throw e;
} finally {
  log.end();
  await rm(LOCK, { force: true });
}
