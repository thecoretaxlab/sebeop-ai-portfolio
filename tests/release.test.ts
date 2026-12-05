import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { releaseTests, assertReleaseState } from "../scripts/release-check.ts";
const tests = ["tests/auth.test.ts", "tests/web.page.test.ts", "tests/admin.server.test.ts", "tests/calc.gift.test.ts", "tests/search.test.ts"];
test("배포 검사: 서버·갱신·의존성·알 수 없는 변경은 전체 검사", () => {
  for (const changes of [[], ["src/web/server.ts"], ["scripts/update.ts"], ["package-lock.json"], ["something-new.ts"], ["docs/a.md", "src/calc/giftTax.ts"]]) assert.deepEqual(releaseTests(changes, tests), [...tests].sort());
});
test("배포 검사: 화면·문서만 바뀌어도 HTTP 권한과 화면 검사는 유지", () => {
  assert.deepEqual(releaseTests(["docs/a.md", "src/web/public/index.html"], tests), ["tests/admin.server.test.ts", "tests/auth.test.ts", "tests/web.page.test.ts"]);
});
test("배포 검사: 다른 커밋·미커밋 변경·잘못된 판은 통과 기록을 만들 수 없다", () => {
  const rev = "a".repeat(40);
  assert.doesNotThrow(() => assertReleaseState(rev, rev, ""));
  for (const [expected, actual, dirty] of [[rev, "b".repeat(40), ""], [rev, rev, " M src/web/server.ts"], ["short", "short", ""]]) assert.throws(() => assertReleaseState(expected, actual, dirty));
});
test("배포 스크립트: REVISION은 검사 통과 뒤에만 새 판으로 남고 실패하면 이전 판 복구 명령을 안내한다", (t) => {
  const file = path.resolve(import.meta.dirname, "../scripts/deploy.sh"), sh = readFileSync(file, "utf8");
  const remote = sh.slice(sh.indexOf("<<'REMOTE'"), sh.indexOf("\nREMOTE\n"));
  const at = (s: string) => { const i = remote.indexOf(s); assert.ok(i >= 0, s); return i; };
  assert.ok(at("trap restore_revision EXIT") > at('!= "$PREV_REV"'), "다른 담당자의 배포를 발견한 종료는 REVISION을 건드리지 않는다");
  assert.ok(at("trap restore_revision EXIT") < at('echo "$NEW_REV" > REVISION'), "새 판을 쓰기 전에 되돌림 trap을 건다");
  assert.ok(at('echo "$NEW_REV" > REVISION') < at("systemctl restart sebeop"), "서버는 시작할 때 REVISION을 읽으므로 재시작 전에 쓴다");
  assert.ok(at("DEPLOY_OK=1") > at("scripts/deploy-smoke.ts") && at("DEPLOY_OK=1") > at("systemctl is-active --quiet sebeop"), "검사 통과 뒤에만 새 판이 남는다");
  assert.match(remote, /echo "\$PREV_REV" > REVISION/);
  assert.ok(at("comm -23") < at('echo "$NEW_REV" > REVISION') && remote.includes("DEPLOY_FILES"), "이전 배포 목록에만 있던 파일을 지운다");
  assert.match(sh, /git archive --add-file="\$MANIFEST" "\$MAIN"/, "추적 파일 목록을 함께 보낸다");
  assert.match(sh, /git archive \$BEFORE \| ssh -i \$KEY \$HOST/, "실패 안내에 이전 판 재반영 명령");
  for (const bash of ["bash", "C:\\Program Files\\Git\\bin\\bash.exe"]) {
    const r = spawnSync(bash, ["-n", file], { encoding: "utf8" });
    if (r.error) continue;
    return assert.equal(r.status, 0, r.stderr);
  }
  t.skip("bash 없음");
});
