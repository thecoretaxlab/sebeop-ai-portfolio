// 로그인(허용 목록 인증) 테스트. 자료 없이 돈다: 순수 함수 + 빈 임시 자료 폴더로 띄운 서버.
// 테스트용 계정은 여기서 만들어 임시 폴더에만 둔다(실제 계정 · 비밀번호를 쓰지 않는다).
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { addUser, checkLogin, listUsers, makeLimiter, readSession, removeUser, signSession } from "../src/web/auth.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const pw = () => randomBytes(9).toString("base64url");

describe("계정", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "sebeop-auth-"));
  const secret = pw();

  test("추가한 계정은 맞는 비밀번호로만 통과한다", async () => {
    await addUser(dir, "직원1", secret);
    assert.equal(await checkLogin(dir, "직원1", secret), true);
    assert.equal(await checkLogin(dir, "직원1", secret + "x"), false);
    assert.equal(await checkLogin(dir, "없는사람", secret), false);
    assert.equal(await checkLogin(dir, "", ""), false);
  });

  test("비밀번호는 파일에 그대로 남지 않는다", async () => {
    const { readFileSync } = await import("node:fs");
    assert.ok(!readFileSync(path.join(dir, "auth", "users.json"), "utf8").includes(secret));
  });

  test("같은 이름을 다시 추가하면 비밀번호가 바뀐다(옛 비밀번호는 안 됨)", async () => {
    const next = pw();
    await addUser(dir, "직원1", next);
    assert.equal(await checkLogin(dir, "직원1", secret), false);
    assert.equal(await checkLogin(dir, "직원1", next), true);
    assert.deepEqual(listUsers(dir).map((u) => u.name), ["직원1"]);
  });

  test("지운 계정은 통과하지 못한다", async () => {
    const p = pw();
    await addUser(dir, "퇴사자", p);
    await removeUser(dir, "퇴사자");
    assert.equal(await checkLogin(dir, "퇴사자", p), false);
  });

  test("너무 짧은 비밀번호 · 빈 이름은 받지 않는다", async () => {
    await assert.rejects(addUser(dir, "직원2", "1234567"));
    await assert.rejects(addUser(dir, " ", pw()));
  });
});

describe("세션", () => {
  const key = "k".repeat(32);
  const now = Date.parse("2026-10-01T00:00:00Z");

  test("서명한 세션은 읽히고, 고치면 안 읽힌다", () => {
    const t = signSession(key, "직원1", now + 1000);
    assert.equal(readSession(key, t, now), "직원1");
    assert.equal(readSession(key, t.replace(/.$/, (c) => (c === "A" ? "B" : "A")), now), undefined);
    assert.equal(readSession("x".repeat(32), t, now), undefined);
  });

  test("기한이 지나면 안 읽힌다", () => {
    const t = signSession(key, "직원1", now - 1);
    assert.equal(readSession(key, t, now), undefined);
  });

  test("엉뚱한 값 · 빈 값은 예외 없이 undefined", () => {
    for (const bad of ["", "abc", "a.b", "a.b.c.d", "%%%.###.$$$"]) assert.equal(readSession(key, bad, now), undefined);
  });
});

describe("로그인 시도 제한", () => {
  test("같은 곳에서 5번 틀리면 10분 동안 막힌다", () => {
    const lim = makeLimiter(5, 10 * 60_000);
    let now = 0;
    for (let i = 0; i < 5; i++) {
      assert.equal(lim.blocked("1.2.3.4", now), false);
      lim.fail("1.2.3.4", now);
    }
    assert.equal(lim.blocked("1.2.3.4", now), true);
    assert.equal(lim.blocked("5.6.7.8", now), false);
    now += 10 * 60_000 + 1;
    assert.equal(lim.blocked("1.2.3.4", now), false);
  });
});

describe("로그인을 켠 서버(AUTH=on)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "sebeop-authsrv-"));
  const secret = pw();
  let child: ChildProcess;
  let base = "";

  before(async () => {
    await addUser(dir, "직원1", secret);
    const port = await new Promise<number>((resolve, reject) => {
      const s = createServer();
      s.listen(0, "127.0.0.1", () => {
        const { port } = s.address() as { port: number };
        s.close(() => resolve(port));
      });
      s.on("error", reject);
    });
    base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ["src/web/server.ts", "--no-update"], {
      cwd: ROOT,
      env: { ...process.env, LAW_DATA_DIR: dir, PORT: String(port), AUTH: "on" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    child.stdout!.on("data", (d) => (log += d));
    child.stderr!.on("data", (d) => (log += d));
    for (let i = 0; i < 100; i++) {
      if (/세법 검색 서버/.test(log)) return;
      if (child.exitCode !== null) throw new Error(`서버가 바로 꺼짐: ${log}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`서버가 10초 안에 뜨지 않음: ${log}`);
  });

  after(() => {
    child?.kill();
  });

  const req = (p: string, init: RequestInit = {}) => fetch(base + p, { redirect: "manual", signal: AbortSignal.timeout(5000), ...init });
  const login = (name: string, password: string) =>
    req("/login", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ name, password }).toString() });

  test("로그인 없이 화면을 열면 로그인 화면으로 보낸다", async () => {
    const r = await req("/");
    assert.equal(r.status, 302);
    assert.equal(r.headers.get("location"), "/login");
  });

  test("로그인 없이 API를 부르면 401", async () => {
    for (const p of ["/api/status", "/api/search?q=x", "/api/popular"]) assert.equal((await req(p)).status, 401, p);
  });

  test("로그인 화면은 누구나 열 수 있다", async () => {
    const r = await req("/login");
    assert.equal(r.status, 200);
    assert.match(await r.text(), /<form/);
  });

  test("틀린 비밀번호는 쿠키를 주지 않는다", async () => {
    const r = await login("직원1", secret + "x");
    assert.equal(r.status, 401);
    assert.equal(r.headers.get("set-cookie"), null);
  });

  test("맞는 비밀번호로 들어오면 쿠키로 API가 열리고, 로그아웃하면 닫힌다", async () => {
    const r = await login("직원1", secret);
    assert.equal(r.status, 302);
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
    assert.match(r.headers.get("set-cookie") ?? "", /HttpOnly/i);
    assert.match(r.headers.get("set-cookie") ?? "", /SameSite=Lax/i);
    const ok = await req("/api/status", { headers: { cookie } });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).user, "직원1");
    const out = await req("/logout", { method: "POST", headers: { cookie } });
    assert.match(out.headers.get("set-cookie") ?? "", /Max-Age=0/i);
  });

  test("계정을 지우면 남아 있던 쿠키도 통하지 않는다", async () => {
    const p = pw();
    await addUser(dir, "임시", p);
    const r = await login("임시", p);
    const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
    assert.equal((await req("/api/status", { headers: { cookie } })).status, 200);
    await removeUser(dir, "임시");
    assert.equal((await req("/api/status", { headers: { cookie } })).status, 401);
  });

  test("여러 번 틀리면 맞는 비밀번호도 잠시 막힌다(429)", async () => {
    for (let i = 0; i < 5; i++) await login("직원1", "틀린비밀번호" + i);
    assert.equal((await login("직원1", secret)).status, 429);
  });
});
