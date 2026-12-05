// 로그인 계정 관리(AUTH=on으로 켠 서버용). 계정은 DATA_DIR/auth/users.json — 비밀번호는 해시로만 남는다.
// 사용: npm run user -- add 이름      계정을 만들고 임시 비밀번호를 한 번 보여 준다(같은 이름이면 비밀번호를 새로 만든다)
//       npm run user -- set 이름      비밀번호를 직접 정한다(두 번 입력, 화면에 보이지 않음). 계정이 없으면 만든다
//       npm run user -- remove 이름   계정을 지운다(그 사람의 로그인도 바로 풀린다)
//       npm run user -- list          계정 이름 · 역할 · 만든 날
//       역할: add · set 뒤에 --role tax|admin|staff|ext (검수 · 집계 열람은 tax · admin. 주지 않으면 기존 역할 유지, 처음이면 staff)
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { DATA_DIR } from "../src/corpus/paths.ts";
import { addUser, listUsers, MIN_PASSWORD, removeUser, setRole, ROLES, type Role } from "../src/web/auth.ts";

const argv = process.argv.slice(2);
const roleIdx = argv.indexOf("--role");
const roleArg = roleIdx >= 0 ? argv[roleIdx + 1] : undefined;
if (roleIdx >= 0) argv.splice(roleIdx, 2);
if (roleArg !== undefined && !(ROLES as readonly string[]).includes(roleArg)) {
  console.log(`역할은 ${ROLES.join(" · ")} 중 하나여야 합니다(받은 값: ${roleArg}).`);
  process.exit(1);
}
const role = roleArg as Role | undefined;
const [cmd, ...rest] = argv;
const name = rest.join(" ").trim();

/** 읽기 쉬운 임시 비밀번호(헷갈리는 글자 0 · O · 1 · l · I 제외), 16자 */
function makePassword(): string {
  const chars = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return [...randomBytes(16)].map((b) => chars[b % chars.length]).join("");
}

/** 화면에 글자를 보이지 않고 한 줄 입력받는다 */
function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const out = rl as unknown as { _writeToOutput: (s: string) => void };
    let muted = false;
    const write = out._writeToOutput.bind(rl);
    out._writeToOutput = (s: string) => {
      if (!muted) write(s);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write("\n");
      resolve(answer);
    });
    muted = true;
  });
}

if (cmd === "add" && name) {
  const password = makePassword();
  await addUser(DATA_DIR, name, password, role);
  console.log(`계정: ${name}${role ? ` (역할 ${role})` : ""}`);
  console.log(`비밀번호: ${password}`);
  console.log("이 비밀번호는 지금 한 번만 보입니다. 본인에게 전하고, 잊으면 같은 명령으로 새로 만드세요.");
} else if (cmd === "set" && name) {
  if (!process.stdin.isTTY) {
    console.log("비밀번호 입력은 터미널에서만 됩니다(ssh는 -t 옵션).");
    process.exit(1);
  }
  const p1 = await askHidden(`${name}의 새 비밀번호(${MIN_PASSWORD}자 이상, 화면에 보이지 않습니다): `);
  const p2 = await askHidden("한 번 더: ");
  if (p1 !== p2) {
    console.log("두 번 입력한 것이 다릅니다. 바꾸지 않았습니다.");
    process.exit(1);
  }
  try {
    await addUser(DATA_DIR, name, p1, role);
    console.log(`정했습니다: ${name}${role ? ` (역할 ${role})` : ""} — 이 계정의 기존 로그인은 풀렸습니다.`);
  } catch (e) {
    console.log(`바꾸지 않았습니다: ${(e as Error).message}`);
    process.exit(1);
  }
} else if (cmd === "role" && name && role) {
  await setRole(DATA_DIR, name, role);
  console.log(`권한 변경: ${name} → ${role} (비밀번호 유지)`);
} else if (cmd === "remove" && name) {
  console.log((await removeUser(DATA_DIR, name)) ? `지웠습니다: ${name}` : `그런 계정이 없습니다: ${name}`);
} else if (cmd === "list") {
  const users = listUsers(DATA_DIR);
  if (!users.length) console.log("계정이 없습니다.");
  for (const u of users) console.log(`${u.name}\t${u.role ?? "staff"}\t${u.createdAt.slice(0, 10)}`);
} else {
  console.log("사용: npm run user -- add 이름 [--role tax] | set 이름 [--role tax] | role 이름 --role admin | remove 이름 | list");
  process.exitCode = 1;
}
