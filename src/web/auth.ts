// 로그인(허용 목록 인증): 인터넷에 올린 서버에서 허용한 사람만 들어오게 한다(CLAUDE.md 개인정보 · 보안).
// 계정은 DATA_DIR/auth/users.json 에 이름 · 소금 · scrypt 해시로 둔다(비밀번호 자체는 어디에도 남기지 않는다).
// 세션은 서버에 저장하지 않는 서명 쿠키다: 이름 · 만료 시각 · HMAC. 서명 열쇠에 그 계정의 소금을 섞어,
// 계정을 지우거나 비밀번호를 바꾸면(소금이 바뀜) 남아 있던 쿠키가 함께 무효가 된다.
import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chmod } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../corpus/atomicWrite.ts";
import { LockBusyError, withLock } from "../util/lock.ts";

/** admin만 계정·타인 기록을 관리한다. tax·staff는 내부 이용자, ext는 첫 이용 안내 확인이 필요한 초대 이용자다. */
export type Role = "admin" | "tax" | "staff" | "ext";
export const ROLES: readonly Role[] = ["admin", "tax", "staff", "ext"];

export interface User {
  name: string;
  salt: string;
  hash: string;
  createdAt: string;
  /** 없으면 staff */
  role?: Role;
  displayName?: string;
  firm?: string;
  disabledAt?: string;
  sessionVersion?: string;
  mustChangePassword?: boolean;
  notice?: { version: string; acceptedAt: string };
  aiLimits?: { questions: number; summaries: number };
}

export const NOTICE_VERSION = "2026-10-12.2";
export const USAGE_NOTICE = [
  "본인이 입력한 질문·답변, 검색·계산 내역과 오류 의견은 서비스 운영과 품질 검토를 위해 저장되며, 운영 관리자가 계정별로 열람합니다. 다른 일반 이용자에게는 공개되지 않습니다.",
  "고객 성명, 주민등록번호, 연락처, 계좌번호 등 고객을 식별할 수 있는 내용은 입력하지 마세요. 번호 자동 가림만으로 모든 개인정보가 제거되지는 않습니다.",
  "검색어·의견 글은 90일이 지난 월의 자료부터 삭제합니다. 질문·답변과 계산 내역, 검수 기록은 사례 검토를 위해 별도로 보관합니다. 삭제가 필요하면 관리자에게 계정과 기록 번호를 알려주세요.",
  "장애 복구용 암호화 백업은 서버와 운영자 PC에 보관하며 일간 사본은 35일, 전체 사본은 28일 순환 보관합니다. 운영 자료에서 삭제한 내용이 보존 중인 백업에 남아 있을 수 있으므로, 삭제 요청 시 백업 처리도 함께 확인합니다.",
  "저장된 질문과 계산은 미검토 사례로 취급합니다. 자동으로 정답 자료나 AI 학습 자료에 편입하지 않으며, 실제 신고·자문에 사용하기 전 세무사의 검토가 필요합니다.",
] as const;

export class AccountError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}
export function publicUser(u: User) {
  return { name: u.name, role: u.role ?? "staff", displayName: u.displayName ?? u.name, firm: u.firm ?? "", createdAt: u.createdAt,
    disabled: !!u.disabledAt, mustChangePassword: !!u.mustChangePassword, noticeAccepted: u.notice?.version === NOTICE_VERSION, aiLimits: limitsOf(u) };
}
export function limitsOf(u: User) {
  return u.aiLimits ?? (u.role === "ext" ? { questions: 20, summaries: 100 } : { questions: 100, summaries: 500 });
}
export async function setAiLimits(dir: string, operator: string, name: string, limits: { questions: unknown; summaries: unknown }) {
  for (const n of [limits.questions, limits.summaries]) if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 10000)
    throw new AccountError("월 이용 한도는 0~10,000회 사이의 정수로 입력해 주세요. 0회는 새 AI 요청을 막습니다.");
  return mutate(dir, (all) => {
    requireAdmin(all, operator);
    const u = all.find((x) => x.name === name);
    if (!u) throw new AccountError("계정이 없습니다.", 404);
    u.aiLimits = limits as { questions: number; summaries: number };
    return { user: publicUser(u) };
  });
}
export function needsSetup(u: User): boolean {
  return !!u.mustChangePassword || (u.role === "ext" && u.notice?.version !== NOTICE_VERSION);
}
export const sessionKey = (secret: string, u: User): string => `${secret}:${u.salt}${u.sessionVersion ? `:${u.sessionVersion}` : ""}`;

export const MIN_PASSWORD = 8;
const usersFile = (dir: string) => path.join(dir, "auth", "users.json");

const derive = (password: string, salt: string) =>
  new Promise<Buffer>((resolve, reject) => scrypt(password.normalize("NFKC"), salt, 32, (e, key) => (e ? reject(e) : resolve(key))));

/** 계정 목록. 파일이 없거나 깨졌으면 빈 목록(= 아무도 못 들어온다 — 열리는 쪽으로 실패하지 않는다). */
export function listUsers(dir: string): User[] {
  try {
    const raw = JSON.parse(readFileSync(usersFile(dir), "utf8"));
    return Array.isArray(raw) ? raw.filter((u) => u && typeof u.name === "string" && typeof u.salt === "string" && typeof u.hash === "string") : [];
  } catch {
    return [];
  }
}

async function save(dir: string, users: User[]): Promise<void> {
  mkdirSync(path.join(dir, "auth"), { recursive: true });
  await writeFileAtomic(usersFile(dir), JSON.stringify(users, null, 2) + "\n");
  await chmod(usersFile(dir), 0o600);
}

/** CLI와 서버가 동시에 계정을 바꿔도 유실하지 않도록 같은 파일 잠금(src/util/lock.ts — 고아 잠금은 pid · 시효로 회수)을 쓴다. 깨진 목록을 빈 목록으로 덮어쓰지 않는다. */
async function mutate<T>(dir: string, change: (users: User[]) => Promise<T> | T): Promise<T> {
  mkdirSync(path.join(dir, "auth"), { recursive: true });
  const lock = path.join(dir, "auth", "users.lock");
  try {
    return await withLock(lock, async () => {
      let all: User[] = [];
      if (existsSync(usersFile(dir))) {
        const raw: unknown = JSON.parse(readFileSync(usersFile(dir), "utf8"));
        if (!Array.isArray(raw) || raw.some((u) => !u || typeof u.name !== "string" || typeof u.hash !== "string" || typeof u.salt !== "string"))
          throw new Error("계정 목록을 읽을 수 없어 변경하지 않았습니다.");
        all = raw;
      }
      const result = await change(all);
      await save(dir, all);
      return result;
    }, { retries: 40, intervalMs: 50, logDir: path.join(dir, "logs") });
  } catch (e) {
    if (e instanceof LockBusyError) throw new AccountError("다른 계정 변경이 진행 중입니다. 잠시 뒤 다시 시도해 주세요.", 409);
    throw e;
  }
}
function passwordValid(password: string): void {
  if (typeof password !== "string" || password.length < MIN_PASSWORD || password.length > 128)
    throw new AccountError(`비밀번호는 ${MIN_PASSWORD}~128자여야 합니다.`);
}
async function passwordFields(password: string) {
  passwordValid(password);
  const salt = randomBytes(16).toString("hex");
  return { salt, hash: (await derive(password, salt)).toString("hex") };
}
async function matches(u: User, password: string): Promise<boolean> {
  const got = await derive(password, u.salt), want = Buffer.from(u.hash, "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}
function requireAdmin(all: User[], operator: string): void {
  if (!all.some((u) => u.name === operator && u.role === "admin" && !u.disabledAt)) throw new AccountError("관리자 권한이 필요합니다.", 403);
}

/** 계정을 추가한다. 같은 이름이 있으면 비밀번호를 바꾼다(역할은 주지 않으면 그대로 둔다). */
export async function addUser(dir: string, name: string, password: string, role?: Role): Promise<void> {
  const n = (name ?? "").trim();
  if (!n || n.length > 40) throw new Error("이름은 1~40자여야 합니다.");
  // 로그인을 끈 사무실 방식(AUTH=off)의 질문 기록은 "local" 이름으로 남는다 — 같은 이름의 계정이 그 기록을 보지 않게 막는다
  if (n.toLowerCase() === "local") throw new Error('"local"은 로그인 없이 쓸 때의 기록 이름이라 계정 이름으로 쓸 수 없습니다.');
  if ((password ?? "").length < MIN_PASSWORD) throw new Error(`비밀번호는 ${MIN_PASSWORD}자 이상이어야 합니다.`);
  if (role !== undefined && !ROLES.includes(role)) throw new Error(`역할은 ${ROLES.join(" · ")} 중 하나여야 합니다.`);
  const fields = await passwordFields(password);
  await mutate(dir, (all) => {
    const before = all.find((u) => u.name === n);
    if (before) { if (role && role !== before.role) protectLastAdmin(all, before, role); Object.assign(before, fields, role && { role }); }
    else all.push({ name: n, ...fields, createdAt: new Date().toISOString(), ...(role && { role }) });
  });
}

function protectLastAdmin(all: User[], u: User, nextRole?: Role): void {
  if (u.role === "admin" && !u.disabledAt && nextRole !== "admin" && !all.some((x) => x.name !== u.name && x.role === "admin" && !x.disabledAt))
    throw new AccountError("마지막 관리자 계정은 해제할 수 없습니다.", 409);
}
/** 서버 운영자가 기존 비밀번호·세션을 유지한 채 권한만 지정한다. 웹에서 관리자 승격은 제공하지 않는다. */
export async function setRole(dir: string, name: string, role: Role): Promise<void> {
  if (!ROLES.includes(role)) throw new AccountError("알 수 없는 역할입니다.");
  await mutate(dir, (all) => {
    const u = all.find((u) => u.name === name);
    if (!u) throw new AccountError("계정이 없습니다.", 404);
    protectLastAdmin(all, u, role); u.role = role;
  });
}
export async function inviteUser(dir: string, operator: string, input: { name: string; displayName: string; firm: string }) {
  const name = input.name.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,39}$/.test(name) || name.toLowerCase() === "local")
    throw new AccountError("아이디는 영문·숫자로 시작하는 3~40자이며 영문·숫자·점·밑줄·하이픈만 쓸 수 있습니다.");
  if (!input.displayName.trim() || input.displayName.length > 60 || input.firm.length > 100) throw new AccountError("표시 이름(60자 이내)과 사무소(100자 이내)를 확인해 주세요.");
  const password = randomBytes(15).toString("base64url");
  const fields = await passwordFields(password);
  const user = await mutate(dir, (all) => {
    requireAdmin(all, operator);
    if (all.some((u) => u.name.toLowerCase() === name.toLowerCase())) throw new AccountError("이미 사용 중인 아이디입니다. 기존 계정은 변경하지 않았습니다.", 409);
    const u: User = { name, ...fields, role: "ext", createdAt: new Date().toISOString(), displayName: input.displayName.trim(), firm: input.firm.trim(), mustChangePassword: true };
    all.push(u); return publicUser(u);
  });
  return { user, temporaryPassword: password };
}
export async function manageUser(dir: string, operator: string, name: string, action: "reset" | "disable" | "enable") {
  const password = action === "reset" ? randomBytes(15).toString("base64url") : undefined;
  const fields = password ? await passwordFields(password) : undefined;
  const user = await mutate(dir, (all) => {
    requireAdmin(all, operator);
    const u = all.find((u) => u.name === name);
    if (!u) throw new AccountError("계정이 없습니다.", 404);
    if (operator === name) throw new AccountError("본인 계정은 계정 설정에서 변경해 주세요.", 409);
    if (action === "disable") { protectLastAdmin(all, u); u.disabledAt = new Date().toISOString(); u.sessionVersion = randomBytes(16).toString("hex"); }
    else if (action === "enable") delete u.disabledAt;
    else if (fields) Object.assign(u, fields, { mustChangePassword: true });
    return publicUser(u);
  });
  return { user, ...(password && { temporaryPassword: password }) };
}
export async function updateAccount(dir: string, name: string, currentPassword: string, newPassword: string | undefined, acceptNotice: boolean): Promise<User> {
  return mutate(dir, async (all) => {
    const u = all.find((u) => u.name === name);
    if (!u || u.disabledAt || !(await matches(u, currentPassword))) throw new AccountError("현재 비밀번호를 확인해 주세요.", 401);
    if (u.mustChangePassword && !newPassword) throw new AccountError("임시 비밀번호를 새 비밀번호로 바꿔 주세요.");
    if (u.role === "ext" && u.notice?.version !== NOTICE_VERSION && !acceptNotice) throw new AccountError("이용 기록 안내를 확인해 주세요.");
    if (newPassword) {
      if (newPassword.normalize("NFKC") === currentPassword.normalize("NFKC")) throw new AccountError("현재 비밀번호와 다른 비밀번호를 정해 주세요.");
      Object.assign(u, await passwordFields(newPassword), { mustChangePassword: false });
    }
    if (acceptNotice) u.notice = { version: NOTICE_VERSION, acceptedAt: new Date().toISOString() };
    return { ...u };
  });
}

/** 계정의 역할(없으면 staff) */
export function roleOf(dir: string, name: string | undefined): Role {
  if (!name) return "staff";
  return listUsers(dir).find((u) => u.name === name)?.role ?? "staff";
}

export async function removeUser(dir: string, name: string): Promise<boolean> {
  return mutate(dir, (all) => {
    const i = all.findIndex((u) => u.name === (name ?? "").trim());
    if (i < 0) return false;
    protectLastAdmin(all, all[i]); all.splice(i, 1); return true;
  });
}

/** 이름 · 비밀번호가 맞나. 없는 이름에도 같은 시간만큼 계산해 이름이 있는지 드러내지 않는다. */
export async function checkLogin(dir: string, name: string, password: string): Promise<boolean> {
  return !!(await authenticate(dir, name, password));
}
/** 검증한 계정의 열쇠를 그대로 반환한다. 확인 도중 비밀번호가 재발급되어도 새 열쇠로 세션을 발급하지 않는다. */
export async function authenticate(dir: string, name: string, password: string): Promise<User | undefined> {
  const user = listUsers(dir).find((u) => u.name === (name ?? "").trim());
  const got = await derive(password ?? "", user?.salt ?? "00");
  if (!user || user.disabledAt) return undefined;
  const want = Buffer.from(user.hash, "hex");
  return want.length === got.length && timingSafeEqual(want, got) ? user : undefined;
}

/** 서명 열쇠(DATA_DIR/auth/secret). 없으면 만든다. */
export function sessionSecret(dir: string): string {
  const file = path.join(dir, "auth", "secret");
  if (existsSync(file)) {
    const s = readFileSync(file, "utf8").trim();
    if (s.length >= 32) return s;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  const s = randomBytes(32).toString("hex");
  writeFileSync(file, s + "\n", { mode: 0o600 });
  return s;
}

const mac = (key: string, body: string) => createHmac("sha256", key).update(body).digest("base64url");

/** 세션 값: base64url(이름).만료(ms).서명 */
export function signSession(key: string, name: string, expiresAt: number): string {
  const body = `${Buffer.from(name, "utf8").toString("base64url")}.${Math.floor(expiresAt)}`;
  return `${body}.${mac(key, body)}`;
}

/** 세션 값에 적힌 이름(서명 확인 전 — 어느 계정의 열쇠로 확인할지 고르는 데만 쓴다) */
export function sessionName(token: string): string | undefined {
  const head = (token ?? "").split(".")[0];
  if (!head || !/^[A-Za-z0-9_-]+$/.test(head)) return undefined;
  return Buffer.from(head, "base64url").toString("utf8") || undefined;
}

/** 서명이 맞고 기한 안이면 이름을, 아니면 undefined(예외 없음). */
export function readSession(key: string, token: string, now: number): string | undefined {
  const parts = (token ?? "").split(".");
  if (parts.length !== 3) return undefined;
  const [head, exp, sig] = parts;
  if (!/^\d+$/.test(exp)) return undefined;
  const want = Buffer.from(mac(key, `${head}.${exp}`));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return undefined;
  if (Number(exp) <= now) return undefined;
  return sessionName(token);
}

/** 로그인 시도 제한: 같은 곳에서 windowMs 안에 max번 틀리면 그 창이 끝날 때까지 막는다. */
export function makeLimiter(max: number, windowMs: number) {
  const fails = new Map<string, number[]>();
  const recent = (id: string, now: number) => (fails.get(id) ?? []).filter((t) => now - t < windowMs);
  return {
    blocked: (id: string, now: number) => recent(id, now).length >= max,
    fail(id: string, now: number) {
      fails.set(id, [...recent(id, now), now]);
      if (fails.size > 10_000) for (const k of fails.keys()) if (recent(k, now).length === 0) fails.delete(k);
    },
    reset: (id: string) => void fails.delete(id),
  };
}
