// 파일 잠금(여러 프로세스 — 웹 서버 · CLI · 갱신 — 가 같은 파일을 바꿀 때). quota/write.lock · auth/users.lock이 함께 쓴다.
//
// 이전 방식("wx"로 만들고 unlink)은 잠금을 쥔 채 프로세스가 죽으면(OOM · SIGKILL · 전원 차단 · 백업의 systemctl stop) 빈 파일이 남아
// 사람이 지울 때까지 모든 호출이 503 · 409였다(점검 2026-10-17 확정 1). 그래서 scripts/update.ts의 update.lock처럼
//  - 잠금 파일에 {pid, at}를 적고,
//  - 이미 있으면 그 pid가 살아 있지 않거나(ESRCH) 만든 지 staleMs가 지났으면(pid 재사용 · 멈춘 프로세스) 회수한 뒤 다시 잡는다.
//    옛 판이 남긴 빈 파일은 mtime으로 나이를 잰다. EPERM(다른 사용자의 프로세스)은 '살아 있음'이 아니라 '확인 불가'라 나이 검사로 넘긴다.
//  - 재시도 상한에 닿으면 LockBusyError(어느 파일 · 누가 쥐고 있나)를 던진다 — 호출자가 자기 상태 코드(503 · 409)로 바꾼다.
// 잠금 안의 일은 밀리초 단위(JSON 한 번 읽고 쓰기)라 staleMs 기본 30초면 산 프로세스의 잠금을 뺏을 일이 없다.
import { existsSync, statSync, unlinkSync, readFileSync } from "node:fs";
import { appendFile, mkdir, open, readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";

export interface LockOptions {
  /** 이 시간이 지난 잠금은 pid가 살아 있어도 고아로 본다. 기본 30초 */
  staleMs?: number;
  /** EEXIST일 때 다시 시도하는 횟수. 기본 40 */
  retries?: number;
  /** 재시도 간격(ms). 기본 50 */
  intervalMs?: number;
  /** 있으면 상한 도달 · 고아 회수를 <logDir>/errors.jsonl에 한 줄 남긴다 */
  logDir?: string;
}

export class LockBusyError extends Error {
  file: string;
  holder: LockHolder | undefined;
  constructor(file: string, holder: LockHolder | undefined) {
    super(`잠금을 얻지 못했습니다: ${file}${holder ? ` (pid ${holder.pid ?? "?"}, ${holder.at ?? "시각 없음"})` : ""}`);
    this.file = file;
    this.holder = holder;
  }
}

export interface LockHolder {
  pid?: number;
  at?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 소유자 표시가 없는 잠금(옛 판이 남긴 빈 파일, 또는 새 판이 열고 아직 적기 전)은 이 시간만 기다린 뒤 고아로 본다 */
const EMPTY_GRACE_MS = 2_000;

/** 잠금의 나이로 본 고아 판정 — 소유자 표시가 없으면 짧은 유예만 준다 */
function agedOut(holder: LockHolder, mtimeMs: number, staleMs: number, now: number): boolean {
  const made = holder.at ? Date.parse(holder.at) : NaN;
  const age = now - (Number.isNaN(made) ? mtimeMs : made);
  return age > (holder.pid === undefined ? Math.min(staleMs, EMPTY_GRACE_MS) : staleMs);
}

/** 잠금 파일 내용({pid, at}) — 옛 판의 빈 파일이나 깨진 내용이면 빈 객체 */
function parseHolder(raw: string): LockHolder {
  try {
    const o = JSON.parse(raw);
    if (o && typeof o === "object") return { ...(Number.isSafeInteger(o.pid) && o.pid > 0 && { pid: o.pid }), ...(typeof o.at === "string" && { at: o.at }) };
  } catch {
    const pid = Number(raw.trim());
    if (Number.isSafeInteger(pid) && pid > 0) return { pid };
  }
  return {};
}

/** true = 살아 있음, false = 없음(ESRCH), undefined = 확인 불가(EPERM 등) */
function alive(pid: number): boolean | undefined {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH" ? false : undefined;
  }
}

/** 잠금 파일이 고아인가: pid가 죽었거나, 만든 지 staleMs가 지났다. 파일이 없으면 false. */
export function isStaleLock(file: string, staleMs = 30_000, now = Date.now()): { stale: boolean; holder?: LockHolder } {
  let raw: string, mtimeMs: number;
  try {
    raw = readFileSync(file, "utf8");
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    return { stale: false };
  }
  const holder = parseHolder(raw);
  if (holder.pid !== undefined && holder.pid !== process.pid && alive(holder.pid) === false) return { stale: true, holder };
  return { stale: agedOut(holder, mtimeMs, staleMs, now), holder };
}

async function note(logDir: string | undefined, entry: Record<string, unknown>): Promise<void> {
  if (!logDir) return;
  try {
    await mkdir(logDir, { recursive: true });
    await appendFile(path.join(logDir, "errors.jsonl"), JSON.stringify({ at: new Date().toISOString(), where: "lock", ...entry }) + "\n");
  } catch {
    // 기록 실패로 잠금을 막지 않는다
  }
}

/** file을 잠근 채 fn을 돌리고 반드시 푼다. 고아 잠금은 회수하고, 상한에 닿으면 LockBusyError. */
export async function withLock<T>(file: string, fn: () => Promise<T> | T, opts: LockOptions = {}): Promise<T> {
  const staleMs = opts.staleMs ?? 30_000, retries = opts.retries ?? 40, intervalMs = opts.intervalMs ?? 50;
  await mkdir(path.dirname(file), { recursive: true });
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let lastHolder: LockHolder | undefined;
  for (let n = 0; !handle; n++) {
    try {
      handle = await open(file, "wx", 0o600);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") {
        // Windows: 다른 쪽이 같은 순간 잠금 파일을 지우거나 아직 열고 있으면 EEXIST 대신 EPERM · EACCES · EBUSY가 난다 — 바쁜 것으로 보고 잠깐 뒤 다시(배포 검사에서 재현)
        if (code === "EPERM" || code === "EACCES" || code === "EBUSY") {
          if (n >= retries) { void note(opts.logDir, { what: "lock busy", file, holder: lastHolder, retries, code }); throw new LockBusyError(file, lastHolder ?? {}); }
          await sleep(intervalMs);
          continue;
        }
        throw e;
      }
      let holder: LockHolder = {}, stale = false;
      try {
        const [raw, st] = await Promise.all([readFile(file, "utf8"), stat(file)]);
        holder = parseHolder(raw);
        stale = (holder.pid !== undefined && holder.pid !== process.pid && alive(holder.pid) === false) || agedOut(holder, st.mtimeMs, staleMs, Date.now());
      } catch (readErr) {
        // 그 사이 풀렸으면 바로 다시 시도
        if ((readErr as NodeJS.ErrnoException).code === "ENOENT") continue;
      }
      lastHolder = holder;
      if (stale) {
        try { await unlink(file); } catch (unlinkErr) {
          const uc = (unlinkErr as NodeJS.ErrnoException).code;
          if (uc === "EPERM" || uc === "EACCES" || uc === "EBUSY") { await sleep(intervalMs); continue; } // 다른 쪽이 먼저 회수 중
          if (uc !== "ENOENT") throw unlinkErr;
        }
        void note(opts.logDir, { what: "stale lock reclaimed", file, holder });
        continue;
      }
      if (n >= retries) {
        void note(opts.logDir, { what: "lock busy", file, holder, retries });
        throw new LockBusyError(file, holder);
      }
      await sleep(intervalMs);
    }
  }
  try {
    // 소유자 표시를 먼저 적는다 — 이게 없으면 다음 호출이 mtime 나이로만 판정한다(옛 판과 같은 안전한 쪽)
    try { await handle.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() })); } catch { /* 표시 실패는 잠금 실패가 아니다 */ }
    return await fn();
  } finally {
    await handle.close();
    // 윈도우에서는 백신이 잠깐 잡고 있을 수 있어 몇 번 다시 시도한다. 그래도 못 지우면 다음 호출이 pid · 시효로 회수한다.
    for (let attempt = 0; ; attempt++) {
      try { await unlink(file); break; }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") break;
        if (attempt >= 3) { void note(opts.logDir, { what: "lock unlink failed", file, error: String((e as Error)?.message ?? e) }); break; }
        await sleep(100 * (attempt + 1));
      }
    }
  }
}

/** 서버 시작 때: 고아 잠금(죽은 pid · 시효 지남)을 지운다. 산 프로세스(예: 동시에 도는 CLI)의 잠금은 둔다. 돌아오는 값 = 지운 파일. */
export function reclaimStaleLocks(files: string[], staleMs = 30_000): string[] {
  const removed: string[] = [];
  for (const file of files) {
    if (!existsSync(file)) continue;
    if (!isStaleLock(file, staleMs).stale) continue;
    try { unlinkSync(file); removed.push(file); } catch { /* 다음 호출이 회수한다 */ }
  }
  return removed;
}
