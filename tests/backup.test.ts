import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, writeFile, readFile, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
// @ts-ignore standalone recovery utility, runnable even without installed application dependencies
import { pack, restore, decryptFile, encryptStream } from "../scripts/backup.mjs";
const script = (name: string) => path.resolve(import.meta.dirname, "..", "scripts", name);
/** bash -n 결과. bash가 없는 환경(일부 Windows)은 null */
function bashSyntax(file: string): { ok: boolean; output: string } | null {
  for (const bash of ["bash", "C:\\Program Files\\Git\\bin\\bash.exe"]) {
    const r = spawnSync(bash, ["-n", file], { encoding: "utf8" });
    if (!r.error) return { ok: r.status === 0, output: r.stderr };
  }
  return null;
}
test("암호화 백업을 새 폴더에 복원하며 변조·덮어쓰기를 거부한다", async () => {
  const dir=await mkdtemp(path.join(tmpdir(),"sebeop-backup-test-")), source=path.join(dir,"source");
  await mkdir(path.join(source,"data","auth"),{recursive:true});
  await writeFile(path.join(source,"data/auth/users.json"),'[{"name":"fictional"}]');
  const keys=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
  await writeFile(path.join(dir,'public.pem'),keys.publicKey); await writeFile(path.join(dir,'private.pem'),keys.privateKey);
  const archive=path.join(dir,'test.sbk');
  const packed=await pack(source,archive,path.join(dir,'public.pem'),'daily'); assert.equal(packed.files,1);
  assert.equal((await readFile(archive)).includes(Buffer.from('fictional')),false);
  const existing=path.join(dir,'keep.txt'); await writeFile(existing,'preserve');
  await assert.rejects(decryptFile(archive,existing,keys.privateKey)); assert.equal(await readFile(existing,'utf8'),'preserve');
  const restored=path.join(dir,'restored'); const result=await restore(archive,path.join(dir,'private.pem'),restored); assert.equal(result.verified,true);
  assert.equal(await readFile(path.join(restored,'data/auth/users.json'),'utf8'),'[{"name":"fictional"}]');
  await assert.rejects(restore(archive,path.join(dir,'private.pem'),restored),/must not exist/);
  const bytes=await readFile(archive); bytes[bytes.length-20]^=1; await writeFile(archive,bytes);
  await assert.rejects(restore(archive,path.join(dir,'private.pem'),path.join(dir,'tampered')),/checksum/);
  // Even a matching external checksum cannot hide a broken authenticated ciphertext.
  const {createHash}=await import('node:crypto'); await writeFile(archive+'.sha256',createHash('sha256').update(bytes).digest('hex'));
  await assert.rejects(restore(archive,path.join(dir,'private.pem'),path.join(dir,'tampered')));
  await assert.rejects(stat(path.join(dir,'tampered')));
});
test("백업은 평문 임시 파일을 남기지 않고, 입력 스트림이 끊기면 출력 파일을 지운다", async () => {
  const dir=await mkdtemp(path.join(tmpdir(),"sebeop-backup-stream-")), source=path.join(dir,"source");
  await mkdir(path.join(source,"config"),{recursive:true});
  await writeFile(path.join(source,"config/app.env"),"ANTHROPIC_API_KEY=fictional-secret\n");
  const keys=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
  await writeFile(path.join(dir,'public.pem'),keys.publicKey);
  const scratchBefore=(await readdir(tmpdir())).filter(n=>n.startsWith('sebeop-pack-'));
  const packed=await pack(source,path.join(dir,'a.sbk'),path.join(dir,'public.pem'),'full'); assert.equal(packed.kind,'full');
  // 출력 폴더에는 암호문과 체크섬만, 임시 폴더에는 payload.tgz 같은 평문 중간 파일이 생기지 않는다.
  assert.deepEqual((await readdir(dir)).sort(),['a.sbk','a.sbk.sha256','public.pem','source']);
  assert.deepEqual((await readdir(tmpdir())).filter(n=>n.startsWith('sebeop-pack-')),scratchBefore);
  assert.equal((await readFile(path.join(dir,'a.sbk'))).includes(Buffer.from('fictional-secret')),false);
  // 압축 스트림이 도중에 실패하면(tar 오류와 같은 경로) 반쯤 쓴 암호문을 남기지 않는다.
  const broken=Readable.from((async function*(){ yield Buffer.from('partial'); throw Error('stream broke'); })());
  await assert.rejects(encryptStream(broken,path.join(dir,'b.sbk'),keys.publicKey),/stream broke/);
  await assert.rejects(stat(path.join(dir,'b.sbk')));
});
test("서버 백업 스크립트: 잠금 대기 · 잔존물 정리 · 여유 공간 확인 · stats 폴더 권한 (bash -n)", (t) => {
  const sh=readFileSync(script("backup-server.sh"),"utf8");
  assert.match(sh,/^flock -w 1800 9 \|\|/m,"flock -n 대신 30분 대기");
  assert.match(sh,/^rm -rf -- \/srv\/sebeop-backup-stage\.\* \/tmp\/sebeop-pack-\*$/m,"시작 시 이전 잔존물 정리");
  assert.ok(sh.indexOf("rm -rf -- /srv/sebeop-backup-stage.*")>sh.indexOf("flock -w"),"정리는 잠금을 받은 뒤");
  assert.ok(sh.indexOf("df --output=avail")<sh.indexOf("systemctl stop sebeop"),"여유 공간 확인은 서비스를 멈추기 전");
  assert.match(sh,/\[ "\$AVAIL" -lt \$\(\(NEED \* 2\)\) \]/,"필요 용량의 2배 미만이면 중단");
  assert.ok(sh.indexOf("install -d -o sebeop -g sebeop -m 0750 /srv/sebeop-data/stats")<sh.indexOf("stats/backup.json"),"stats 폴더는 sebeop 소유로 먼저 만든다");
  assert.doesNotMatch(sh,/mkdirSync/,"root의 umask 077로 stats 폴더를 만들지 않는다");
  for (const [unit,start] of [["sebeop-backup.service",3600],["sebeop-backup-full.service",5400]] as const) {
    const text=readFileSync(script(unit),"utf8");
    assert.match(text,new RegExp(`^TimeoutStartSec=${start}$`,"m"),`${unit}: 잠금 대기 30분을 포함한 시작 제한`);
    assert.match(text,/^TimeoutStopSec=900$/m,`${unit}: 정리 trap이 끝날 시간`);
  }
  const syntax=bashSyntax(script("backup-server.sh"));
  if (!syntax) return t.skip("bash 없음");
  assert.ok(syntax.ok,syntax.output);
});
test("PC 수신 스크립트: 모든 ssh/scp에 시간제한 · 시작 즉시 running 기록 · 체크섬 한 번에 · 재해시 생략", (t) => {
  const ps=readFileSync(script("pull-backups.ps1"),"utf8"), lines=ps.split(/\r?\n/);
  const opts=lines.find(l=>l.startsWith("$sshOpts = "))!;
  for (const o of ["BatchMode=yes","ConnectTimeout=20","ServerAliveInterval=15","ServerAliveCountMax=3"]) assert.ok(opts.includes(o),o);
  const remote=lines.filter(l=>/& (ssh|scp)\b/.test(l));
  assert.equal(remote.length,4,"목록 · 체크섬 · 내려받기 · 확인 네 번만 접속");
  for (const l of remote) assert.ok(l.includes("@sshOpts"),l);
  const first=lines.findIndex(l=>/& ssh\b/.test(l));
  assert.ok(lines.findIndex(l=>l.includes("status = 'running'"))<first,"첫 접속 전에 running 상태를 쓴다");
  assert.ok(lines.findIndex(l=>l.includes(".sbk\\.partial$"))<first,"첫 접속 전에 .partial 잔존물을 지운다");
  assert.ok(lines.some(l=>l.includes("grep -H '''' /srv/sebeop-backups/*.sha256")),"체크섬은 한 번의 접속으로 모두 받는다");
  assert.ok(lines.some(l=>l.includes("ReadAllText($sidecar).Trim() -eq $digest")),"사이드카와 크기가 같으면 재해시 생략");
  assert.ok(lines.some(l=>l.includes("install -d -o sebeop -g sebeop -m 0750 /srv/sebeop-data/stats")),"stats 폴더가 없으면 만든 뒤 확인 시각을 쓴다");
  for (const l of remote) assert.ok(!/& ssh[^']*'[^']*"/.test(l),"원격 명령 안에 큰따옴표를 겹치지 않는다: "+l);
  if (process.platform!=="win32") return t.skip("Windows PowerShell 구문 검사는 Windows에서만");
  const file=script("pull-backups.ps1").replace(/'/g,"''");
  const r=spawnSync("powershell",["-NoProfile","-NonInteractive","-Command",`$t=$null;$e=$null;[void][System.Management.Automation.Language.Parser]::ParseFile('${file}',[ref]$t,[ref]$e);if($e.Count){$e|ForEach-Object{$_.Message};exit 1}`],{encoding:"utf8"});
  if (r.error) return t.skip("powershell 없음");
  assert.equal(r.status,0,r.stdout+r.stderr);
});
