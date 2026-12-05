// Encrypted archives. Server holds only the public key; private recovery key stays on the owner's PC.
import { createCipheriv, createDecipheriv, createHash, randomBytes, publicEncrypt, privateDecrypt, constants } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, readFile, writeFile, appendFile, readdir, lstat, stat, mkdir, rm, rename, mkdtemp } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const MAGIC = Buffer.from('SEBEOP01');
// Git Bash의 GNU tar는 C: 경로를 원격 호스트로 읽는다. Windows에서는 기본 제공 tar로 경로를 처리한다.
const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe') : 'tar';
async function command(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(TAR, args, { stdio: ['ignore','pipe','pipe'] }); let out='', error='';
    p.stdout.on('data', b => out += b); p.stderr.on('data', b => error += b);
    p.on('error', reject); p.on('close', code => code === 0 ? resolve(out) : reject(Error(`tar failed (${code}): ${error.slice(0,200)}`)));
  });
}
async function hash(file) { const h=createHash('sha256'); for await (const b of createReadStream(file)) h.update(b); return h.digest('hex'); }
async function files(dir, prefix='') {
  const result=[];
  for (const name of (await readdir(path.join(dir,prefix))).sort()) {
    const rel=prefix ? `${prefix}/${name}` : name, s=await lstat(path.join(dir,rel));
    if (s.isSymbolicLink() || (!s.isDirectory() && !s.isFile())) throw Error('Backup only accepts regular files and directories');
    // A corpus directory can contain 150,000+ files; spreading it exceeds V8's argument limit.
    if (s.isDirectory()) { for (const file of await files(dir,rel)) result.push(file); }
    else if (rel !== 'manifest.json') result.push({ path:rel, size:s.size, sha256:await hash(path.join(dir,rel)) });
  }
  return result;
}
export async function encryptStream(input, output, publicKey) {
  const key=randomBytes(32), iv=randomBytes(12);
  const header=Buffer.from(JSON.stringify({ algorithm:'RSA-OAEP-SHA256/AES-256-GCM', iv:iv.toString('base64'), key:publicEncrypt({key:publicKey,oaepHash:'sha256',padding:constants.RSA_PKCS1_OAEP_PADDING},key).toString('base64') }));
  const length=Buffer.alloc(4); length.writeUInt32BE(header.length);
  const prefix=Buffer.concat([MAGIC,length,header]), cipher=createCipheriv('aes-256-gcm',key,iv); cipher.setAAD(prefix);
  await writeFile(output,prefix,{flag:'wx',mode:0o600});
  try {
    await pipeline(input,cipher,createWriteStream(output,{flags:'a',mode:0o600}));
    await appendFile(output,cipher.getAuthTag());
  } catch(e) { await rm(output,{force:true}); throw e; }
}
export async function encryptFile(input, output, publicKey) { return encryptStream(createReadStream(input), output, publicKey); }
export async function decryptFile(input, output, privateKey) {
  const h=await open(input,'r'), size=(await h.stat()).size; let prefix, meta, tag;
  try {
    const head=Buffer.alloc(12); await h.read(head,0,12,0);
    const len=head.readUInt32BE(8);
    if (!head.subarray(0,8).equals(MAGIC) || len>16384 || len<32 || size<12+len+16) throw Error('Invalid backup header');
    const body=Buffer.alloc(len); await h.read(body,0,len,12); meta=JSON.parse(body.toString());
    prefix=Buffer.concat([head,body]); tag=Buffer.alloc(16); await h.read(tag,0,16,size-16);
  } finally { await h.close(); }
  const key=privateDecrypt({key:privateKey,oaepHash:'sha256',padding:constants.RSA_PKCS1_OAEP_PADDING},Buffer.from(meta.key,'base64'));
  const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(meta.iv,'base64')); decipher.setAAD(prefix); decipher.setAuthTag(tag);
  // Establish ownership before cleanup: a failed exclusive open must never remove an existing file.
  await writeFile(output,Buffer.alloc(0),{flag:'wx',mode:0o600});
  try { await pipeline(createReadStream(input,{start:prefix.length,end:size-17}),decipher,createWriteStream(output,{flags:'w',mode:0o600})); }
  catch(e) { await rm(output,{force:true}); throw e; }
}
export async function pack(source, output, keyFile, kind) {
  if (!['daily','full'].includes(kind)) throw Error('Expected daily or full');
  const list=await files(source);
  await writeFile(path.join(source,'manifest.json'),JSON.stringify({format:1,kind,at:new Date().toISOString(),files:list},null,2),{flag:'wx',mode:0o600});
  // The tar stream is encrypted as it is produced. No plaintext payload (it would contain config/app.env) touches the
  // disk, so a run that systemd kills leaves nothing to clean up and needs no scratch space beyond the archive itself.
  const publicKey=await readFile(keyFile);
  const tar=spawn(TAR,['-czf','-','-C',source,'.'],{stdio:['ignore','pipe','pipe']}); let error='';
  tar.stderr.on('data',b=>error+=b);
  const exited=new Promise((resolve,reject)=>{ tar.on('error',reject); tar.on('close',code=>code===0 ? resolve() : reject(Error(`tar failed (${code}): ${error.slice(0,200)}`))); });
  exited.catch(()=>{});
  try { await encryptStream(tar.stdout,output,publicKey); await exited; }
  catch(e) { tar.kill(); await rm(output,{force:true}); throw e; }
  const digest=await hash(output);
  await writeFile(output+'.sha256',digest+'\n',{flag:'wx',mode:0o600});
  return {file:path.basename(output),kind,files:list.length,bytes:(await stat(output)).size,sha256:digest};
}
export async function restore(input, keyFile, destination) {
  // Never overlay production or an existing directory. The caller performs any real cutover separately.
  try { await stat(destination); throw Error('Restore destination must not exist'); }
  catch(e) { if(e.code!=='ENOENT') throw e; }
  await mkdir(path.dirname(destination),{recursive:true});
  const temp=await mkdtemp(path.join(path.dirname(destination),'.sebeop-restore-'));
  try {
    const tar=path.join(temp,'payload.tgz'), tree=path.join(temp,'tree');
    const expected=(await readFile(input+'.sha256','utf8')).trim();
    if(!/^[0-9a-f]{64}$/.test(expected) || expected!==await hash(input)) throw Error('Backup checksum mismatch');
    await decryptFile(input,tar,await readFile(keyFile));
    const entries=(await command(['-tzf',tar])).trim().split(/\r?\n/);
    if(entries.some(x=>x.startsWith('/') || x.includes('\\') || /^[A-Za-z]:/.test(x) || x.split('/').includes('..'))) throw Error('Unsafe archive path');
    const modes=(await command(['-tvzf',tar])).trim().split(/\r?\n/);
    if(modes.some(x=>!/^[-d]/.test(x))) throw Error('Archive links are not permitted');
    await mkdir(tree,{mode:0o700}); await command(['-xzf',tar,'-C',tree]);
    const manifest=JSON.parse(await readFile(path.join(tree,'manifest.json'),'utf8')), actual=await files(tree);
    if(manifest.format!==1 || JSON.stringify(actual)!==JSON.stringify(manifest.files)) throw Error('Restored files do not match manifest');
    await rename(tree,destination);
    return {kind:manifest.kind,at:manifest.at,files:actual.length,verified:true};
  } finally { await rm(temp,{recursive:true,force:true}); }
}
if(process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [cmd,a,b,c,d]=process.argv.slice(2);
    if(cmd==='pack') console.log(JSON.stringify(await pack(a,b,c,d)));
    else if(cmd==='restore') console.log(JSON.stringify(await restore(a,b,c)));
    else throw Error('Usage: backup.mjs pack SOURCE OUTPUT PUBLIC_KEY daily|full / restore INPUT PRIVATE_KEY NEW_DIRECTORY');
  } catch(e) { console.error(e.message); process.exitCode=1; }
}
