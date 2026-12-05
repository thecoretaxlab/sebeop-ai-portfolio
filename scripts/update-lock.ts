// 매일 갱신(scripts/update.ts)의 잠금 판정. 잠금 파일(DATA_DIR/logs/update.lock)에는 pid 한 줄, 시작 시각은 파일의 mtime이다
// (한 번 쓰고 건드리지 않는다). 관리자 화면의 진행 여부(src/ops/updateHealth.ts)도 이 판정을 써야 한다.
//
// pid가 살아 있다는 것만으로 잠금으로 보지 않는다: 정전 · 강제 재부팅 뒤 같은 번호가 다른 프로세스(특히 root 데몬)에
// 다시 배정되면 kill(pid, 0)이 성공하거나 EPERM이 나서 갱신이 영구히 멈췄다. Linux에서는 /proc/<pid>/cmdline으로
// 갱신 프로세스인지 확인하고, 확인할 수 없으면(다른 OS · 권한 부족 · pid 없음) 나이 상한으로만 판단한다.
import { existsSync, readFileSync, statSync } from "node:fs";

/** 소유자가 갱신 프로세스로 확인되거나 확인할 수 없을 때 잠금을 인정하는 최대 나이 */
export const LOCK_MAX_AGE_MS = 12 * 3600_000;

export type LockOwner = "none" | "self" | "dead" | "foreign" | "unknown";
export interface LockProbe {
  /** true 살아 있음 · false 없음 · "unknown" 권한 부족(EPERM) */
  alive(pid: number): boolean | "unknown";
  /** 프로세스의 명령줄(Linux /proc) — 읽을 수 없으면 undefined */
  cmdline(pid: number): string | undefined;
}
export interface LockState { held: boolean; owner: LockOwner; pid?: number; ageMs?: number; reason: string }

export const defaultProbe: LockProbe = {
  alive(pid) {
    try { process.kill(pid, 0); return true; }
    catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM" ? "unknown" : false; }
  },
  cmdline(pid) {
    try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " "); } catch { return undefined; }
  },
};

export function inspectUpdateLock(file: string, now = Date.now(), probe: LockProbe = defaultProbe): LockState {
  if (!existsSync(file)) return { held: false, owner: "none", reason: "잠금 없음" };
  const ageMs = Math.max(0, now - statSync(file).mtimeMs);
  const pid = Number(readFileSync(file, "utf8").trim());
  let owner: LockOwner;
  let reason: string;
  if (!Number.isSafeInteger(pid) || pid <= 0) { owner = "unknown"; reason = "pid를 읽을 수 없음"; }
  else {
    const cmd = probe.cmdline(pid);
    if (cmd !== undefined) {
      if (/scripts[\\/]update\.ts(\s|$)/.test(cmd)) { owner = "self"; reason = "갱신 프로세스 실행 중"; }
      else { owner = "foreign"; reason = "같은 pid가 다른 프로세스에 배정됨"; }
    } else {
      const alive = probe.alive(pid);
      if (alive === false) { owner = "dead"; reason = "프로세스 없음"; }
      else { owner = "unknown"; reason = alive === true ? "프로세스는 있으나 갱신인지 확인 불가" : "권한 부족으로 확인 불가"; }
    }
  }
  const held = (owner === "self" || owner === "unknown") && ageMs < LOCK_MAX_AGE_MS;
  if (!held && (owner === "self" || owner === "unknown")) reason += `, ${Math.round(LOCK_MAX_AGE_MS / 3600_000)}시간 상한 초과`;
  return { held, owner, pid: Number.isSafeInteger(pid) && pid > 0 ? pid : undefined, ageMs, reason };
}
