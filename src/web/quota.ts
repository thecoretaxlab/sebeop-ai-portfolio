// 유료 요청의 월 횟수. 호출 전에 영구 기록하여 재시작·동시 요청으로 한도를 우회하지 못하게 한다.
import { chmod, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../corpus/atomicWrite.ts";
import { kstMonth } from "../ai/budget.ts";
import { LockBusyError, withLock } from "../util/lock.ts";
import { AccountError, limitsOf, listUsers, type User } from "./auth.ts";
type Kind = "questions" | "summaries";
type Used = { questions: number; summaries: number };
type Counts = Record<string, Used>;
const fileOf = (dir: string, month: string) => path.join(dir, "quota", `${month}.json`);
async function read(dir: string, month: string): Promise<Counts> {
  try {
    const raw = JSON.parse(await readFile(fileOf(dir, month), "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.values(raw).some((v: any) => !v || ![v.questions, v.summaries].every((n) => Number.isSafeInteger(n) && n >= 0))) throw Error("invalid quota");
    return Object.assign(Object.create(null), raw);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return Object.create(null);
    throw new AccountError("이용 한도 기록을 읽지 못해 새 AI 요청을 시작하지 않았습니다. 관리자에게 알려주세요.", 503);
  }
}
const NONE: Used = { questions: 0, summaries: 0 };
/** 이번 달 횟수 파일을 한 번만 읽어 계정별 상태를 만드는 함수 — 관리자 계정 목록(계정 N개)이 쓴다. 응답 모양은 quotaStatus와 같다. */
export async function quotaCounts(dir: string, now = new Date()) {
  const month = kstMonth(now.toISOString()), counts = await read(dir, month);
  return (user: User) => ({ month, limits: limitsOf(user), used: counts[user.name] ?? NONE });
}
export async function quotaStatus(dir: string, user: User, now = new Date()) {
  return (await quotaCounts(dir, now))(user);
}
export async function consumeQuota(dir: string, name: string, kind: Kind, now = new Date()): Promise<void> {
  await mkdir(path.join(dir, "quota"), { recursive: true, mode: 0o700 });
  const lock = path.join(dir, "quota", "write.lock");
  try {
    await withLock(lock, async () => {
      const user = listUsers(dir).find((u) => u.name === name && !u.disabledAt);
      if (!user) throw new AccountError("이용 가능한 계정을 확인하지 못했습니다.", 403);
      const month = kstMonth(now.toISOString()), counts = await read(dir, month);
      const used = counts[name] ?? NONE, limit = limitsOf(user)[kind];
      if (used[kind] >= limit) throw new AccountError(`이번 달 ${kind === "questions" ? "AI 질문" : "AI 검색·요약"} 한도(${limit}회)에 도달했습니다. 관리자에게 한도 조정을 요청해 주세요. 일반 검색·계산과 저장된 답변은 계속 이용할 수 있습니다.`, 429);
      counts[name] = { ...used, [kind]: used[kind] + 1 };
      await writeFileAtomic(fileOf(dir, month), JSON.stringify(counts) + "\n");
      await chmod(fileOf(dir, month), 0o600);
    }, { retries: 40, intervalMs: 25, logDir: path.join(dir, "logs") });
  } catch (e) {
    if (e instanceof LockBusyError) throw new AccountError("이용 한도를 확인 중입니다. 잠시 뒤 다시 시도해 주세요.", 503);
    throw e;
  }
}
