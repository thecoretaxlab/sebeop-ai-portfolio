import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { addUser, checkLogin, inviteUser, listUsers, manageUser, needsSetup, NOTICE_VERSION, publicUser, readSession, removeUser, sessionKey, setRole, signSession, updateAccount } from "../src/web/auth.ts";
const password = "test-only-password";
async function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "sebeop-accounts-"));
  await addUser(dir, "owner", password, "admin"); return dir;
}
test("초대 계정은 첫 비밀번호 변경·안내 확인 후에만 사용할 수 있다", async () => {
  const dir = await fixture();
  const invited = await inviteUser(dir, "owner", { name: "tax_a", displayName: "가상 세무사", firm: "시험 사무소" });
  const before = listUsers(dir).find((u) => u.name === "tax_a")!;
  assert.equal(needsSetup(before), true);
  await assert.rejects(updateAccount(dir, "tax_a", invited.temporaryPassword, undefined, true));
  await assert.rejects(updateAccount(dir, "tax_a", invited.temporaryPassword, password, false));
  const updated = await updateAccount(dir, "tax_a", invited.temporaryPassword, password, true);
  assert.equal(needsSetup(updated), false);
  assert.equal(updated.notice?.version, NOTICE_VERSION);
  assert.equal(await checkLogin(dir, "tax_a", invited.temporaryPassword), false);
  assert.equal(await checkLogin(dir, "tax_a", password), true);
  const persisted = readFileSync(path.join(dir, "auth/users.json"), "utf8");
  assert.ok(!persisted.includes(password)); assert.ok(!persisted.includes(invited.temporaryPassword));
  assert.ok(!("salt" in publicUser(updated))); assert.ok(!("hash" in publicUser(updated)));
});
test("중복 발급은 기존 비밀번호를 바꾸지 않으며 비관리자는 계정을 발급할 수 없다", async () => {
  const dir = await fixture();
  const input = { name: "tax_a", displayName: "시험", firm: "" };
  const a = await inviteUser(dir, "owner", input);
  await assert.rejects(inviteUser(dir, "owner", input), /이미/);
  await assert.rejects(inviteUser(dir, "owner", { ...input, name: "TAX_A" }), /이미/);
  assert.equal(await checkLogin(dir, "tax_a", a.temporaryPassword), true);
  await assert.rejects(inviteUser(dir, "tax_a", { ...input, name: "tax_b" }), /관리자/);
  await assert.rejects(inviteUser(dir, "owner", { ...input, name: "../x" }));
});
test("동시 발급과 변경에도 계정·프로필·동의가 유실되지 않는다", async () => {
  const dir = await fixture();
  await Promise.all(Array.from({ length: 6 }, (_, i) => inviteUser(dir, "owner", { name: `tax_${i}`, displayName: `시험${i}`, firm: "가상" })));
  assert.equal(listUsers(dir).length, 7);
  await setRole(dir, "tax_0", "tax");
  const before = listUsers(dir).find((u) => u.name === "tax_0")!;
  await addUser(dir, "tax_0", password);
  const after = listUsers(dir).find((u) => u.name === "tax_0")!;
  assert.equal(after.firm, before.firm); assert.equal(after.role, "tax"); assert.equal(after.mustChangePassword, true);
});
test("정지 뒤 재허용해도 과거 세션은 살아나지 않고 재발급도 기존 세션을 무효화한다", async () => {
  const dir = await fixture(); await addUser(dir, "staff", password);
  const user = () => listUsers(dir).find((u) => u.name === "staff")!;
  const key = "k".repeat(32), token = signSession(sessionKey(key, user()), "staff", Date.now() + 100000);
  await manageUser(dir, "owner", "staff", "disable"); assert.equal(await checkLogin(dir, "staff", password), false);
  await manageUser(dir, "owner", "staff", "enable"); assert.equal(await checkLogin(dir, "staff", password), true);
  assert.equal(readSession(sessionKey(key, user()), token, Date.now()), undefined);
  const token2 = signSession(sessionKey(key, user()), "staff", Date.now() + 100000);
  await manageUser(dir, "owner", "staff", "reset");
  assert.equal(readSession(sessionKey(key, user()), token2, Date.now()), undefined);
  assert.equal(user().mustChangePassword, true);
});
test("관리자 지정은 비밀번호를 유지하며 본인 정지·마지막 관리자 삭제를 막는다", async () => {
  const dir = await fixture();
  await assert.rejects(manageUser(dir, "owner", "owner", "disable"));
  await assert.rejects(setRole(dir, "owner", "staff"));
  await assert.rejects(removeUser(dir, "owner"));
  await addUser(dir, "second", password); await setRole(dir, "second", "admin");
  assert.equal(await checkLogin(dir, "second", password), true);
  await setRole(dir, "owner", "staff");
  await assert.rejects(manageUser(dir, "owner", "second", "disable"), /관리자/);
});
test("깨진 계정 목록을 빈 목록으로 덮어쓰지 않는다", async () => {
  const dir = await fixture(), file = path.join(dir, "auth/users.json");
  writeFileSync(file, "{broken"); await assert.rejects(addUser(dir, "new", password));
  assert.equal(readFileSync(file, "utf8"), "{broken");
});
test("고아 잠금(죽은 pid · 옛 판의 빈 파일)은 회수해 정상 처리하고, 산 프로세스의 잠금은 기다리다 409", async () => {
  const { spawnSync } = await import("node:child_process");
  const { existsSync, mkdirSync, utimesSync } = await import("node:fs");
  const { consumeQuota } = await import("../src/web/quota.ts");
  const dir = await fixture(), lock = path.join(dir, "auth", "users.lock");
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid!; // 끝난 프로세스의 pid
  writeFileSync(lock, JSON.stringify({ pid: dead, at: new Date().toISOString() }));
  let t = Date.now(); await addUser(dir, "a1", password); assert.ok(Date.now() - t < 1500, "죽은 pid의 잠금은 기다리지 않고 회수한다");
  assert.ok(!existsSync(lock));
  // 이 판 전의 잠금(내용 없음)은 오래됐으면 회수한다
  writeFileSync(lock, ""); const past = new Date(Date.now() - 60_000); utimesSync(lock, past, past);
  await addUser(dir, "a2", password); assert.equal(listUsers(dir).length, 3);
  // 이용 횟수 잠금도 같은 도우미
  mkdirSync(path.join(dir, "quota"), { recursive: true });
  writeFileSync(path.join(dir, "quota", "write.lock"), JSON.stringify({ pid: dead, at: new Date().toISOString() }));
  t = Date.now(); await consumeQuota(dir, "a1", "questions"); assert.ok(Date.now() - t < 1500);
  // 살아 있는 프로세스(여기서는 이 프로세스)가 방금 잡은 잠금은 뺏지 않는다
  writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  await assert.rejects(addUser(dir, "a3", password), /진행 중/);
  assert.equal(listUsers(dir).some((u) => u.name === "a3"), false);
});
