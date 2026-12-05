// 배포 명령이 자동으로 호출한다. 별도 승인 파일이나 수동 체크 표시를 요구하지 않는다.
import { spawn, execFileSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export function releaseTests(changed: string[], tests: string[]): string[] {
  // 화면/문서만 바뀌면 HTTP 권한과 화면 검사. 나머지는 의존 관계 누락을 피하도록 전체 검사.
  const presentationOnly = changed.length > 0 && changed.every(p => /^(docs\/|AGENTS\.md$|CLAUDE\.md$|src\/web\/public\/)/.test(p));
  return tests.filter(p => !presentationOnly || /\/(admin\.server|web\.server|web\.page|web\.ai|auth|accounts)\.test\.ts$/.test(p)).sort();
}

export function assertReleaseState(expected: string, actual: string, dirty: string): void {
  if (!/^[a-f0-9]{40}$/.test(expected) || actual !== expected || dirty.trim()) throw new Error("검사한 코드와 현재 코드가 다릅니다. 변경을 정리한 뒤 배포를 다시 실행하세요.");
}

async function main() {
  const root = path.resolve(import.meta.dirname, "..");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const revision = git("rev-parse", "HEAD");
  const assertUnchanged = () => assertReleaseState(revision, git("rev-parse", "HEAD"), git("status", "--porcelain"));
  assertUnchanged();
  const base = process.argv[process.argv.indexOf("--base") + 1];
  let changed: string[] = [];
  if (process.argv.includes("--base") && /^[a-f0-9]{7,40}$/.test(base ?? "")) {
    try { changed = git("diff", "--name-only", base, revision).split("\n").filter(Boolean); } catch { /* 이전 판을 못 찾으면 전체 검사 */ }
  }
  const tests = releaseTests(changed, readdirSync(path.join(root, "tests")).filter(p => p.endsWith(".test.ts")).map(p => `tests/${p}`));
  if (!tests.length) throw new Error("배포 전 검사 목록이 비어 있습니다.");
  // 환경 파일에 키가 있어도 빈 환경값이 우선한다. 운영 계정과 기록은 사용하지 않는다.
  const env = { ...process.env, ANTHROPIC_API_KEY: "", SEMANTIC: "off", AUTH: "off", EVENTS: "on" };
  const dir = path.join(root, "scratch", "release");
  mkdirSync(dir, { recursive: true });
  const checks: string[] = [];
  async function check(label: string, args: string[]) {
    console.log(`[배포 전 검사] ${label}`);
    const file = path.join(dir, `${checks.length + 1}.log`);
    const log = createWriteStream(file);
    const code = await new Promise<number>((resolve, reject) => {
      const child = spawn(process.execPath, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
      const timer = setTimeout(() => child.kill(), 15 * 60_000);
      child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false });
      child.on("error", e => { clearTimeout(timer); log.end(); reject(e); });
      child.on("close", code => { clearTimeout(timer); log.end(() => resolve(code ?? 1)); });
    });
    if (code !== 0) throw new Error(`${label} 실패. 서버에 반영하지 않았습니다.\n${readFileSync(file, "utf8").slice(-6000)}\n전체 기록: ${file}`);
    checks.push(label);
  }
  if (!existsSync(path.join(root, "node_modules/typescript/bin/tsc"))) throw new Error("검사용 개발 의존성이 없습니다. npm ci 후 기존 배포 명령을 다시 실행하세요.");
  await check("형 검사", ["node_modules/typescript/bin/tsc", "--noEmit"]);
  await check(`자동 검사 ${tests.length}개 파일`, ["--env-file-if-exists=.env", "--test", "--test-concurrency=2", ...tests]);
  await check("실제 법령 자료와 메모리", ["--env-file-if-exists=.env", "--expose-gc", "--max-old-space-size=1536", "scripts/measure-memory.ts", "--check"]);
  assertUnchanged();
  writeFileSync(path.join(dir, "passed.json"), JSON.stringify({ revision, base, finishedAt: new Date().toISOString(), checks, tests }, null, 2));
  console.log(`[배포 전 검사] 통과 ${revision.slice(0, 7)}`);
}
if (import.meta.main) main().catch(e => { console.error((e as Error).message); process.exitCode = 1; });
