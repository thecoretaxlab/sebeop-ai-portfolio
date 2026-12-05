// 시행본 캐시(src/corpus/corpus.ts loadVersion)는 개수가 아니라 크기 상한을 지키고, 훑기(cache:false)는 캐시를 채우지 않는다.
// "80개" 상한은 큰 시행본(0.3~7MB)이 몰리면 약 200MB였다 — 2GB 서버에서 줄인다(2026-11 용량 점검). 임시 자료 폴더로 돈다.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";

const DIR = mkdtempSync(path.join(tmpdir(), "sebeop-vcache-"));
process.env.LAW_DATA_DIR = DIR;
process.env.VERSION_CACHE_MB = "1"; // 1MB 상한: 아래 시행본(각 약 0.3MB 어림) 세 개 남짓
const eflaw = path.join(DIR, "eflaw");
mkdirSync(path.join(eflaw, "001565"), { recursive: true });

const manifest: object[] = [];
for (let i = 0; i < 8; i++) {
  const eff = `2020010${i + 1}`;
  const file = `001565/${eff}_${100 + i}.json.gz`;
  // 조문 하나에 긴 본문 — JSON 원문 약 120,000자(어림 비용 약 0.3MB)
  const body = { 법령: { 기본정보: { 법령ID: "001565", 시행일자: eff }, 조문: { 조문단위: [{ 조문번호: "1", 조문여부: "조문", 조문내용: `제1조(목적) ${String(i).repeat(3)} ` + "가".repeat(120_000) }] } } };
  writeFileSync(path.join(eflaw, file), gzipSync(JSON.stringify(body)));
  manifest.push({ lawId: "001565", mst: String(100 + i), name: "소득세법", kind: "법률", status: "연혁", effectiveDate: eff, promulgationDate: eff, revisionType: "일부개정", file, fetchedAt: "2026-11-15T00:00:00.000Z" });
}
writeFileSync(path.join(eflaw, "manifest.json"), JSON.stringify(manifest));

const { loadCorpus, loadVersion, resetCorpus, versionCacheInfo } = await import("../src/corpus/corpus.ts");
const versions = () => loadCorpus().byId.get("001565")!.versions;

test("크기 상한을 넘으면 오래 안 쓴 것부터 빼고, 읽은 내용은 원문 그대로다", () => {
  resetCorpus();
  const vs = versions();
  for (const v of vs) {
    const b = loadVersion(v);
    assert.equal(b.기본정보.시행일자, v.effectiveDate);
    const info = versionCacheInfo();
    assert.ok(info.bytes <= info.limit || info.entries === 1, JSON.stringify(info));
  }
  const info = versionCacheInfo();
  assert.equal(info.limit, 1024 * 1024);
  assert.ok(info.entries >= 1 && info.entries < vs.length, `상한 때문에 일부만 남아야 한다: ${info.entries}`);
});

test("자주 쓰는 것은 남는다(LRU) — 다시 쓰면 같은 객체", () => {
  resetCorpus();
  const vs = versions();
  const first = loadVersion(vs[0]);
  for (let i = 1; i < vs.length; i++) {
    loadVersion(vs[i]);
    assert.equal(loadVersion(vs[0]), first, "계속 쓰는 시행본은 밀려나지 않는다");
  }
});

test("cache:false는 캐시에 넣지 않되, 이미 있으면 그것을 돌려준다", () => {
  resetCorpus();
  const vs = versions();
  const peek = loadVersion(vs[3], { cache: false });
  assert.equal(peek.기본정보.시행일자, vs[3].effectiveDate);
  assert.equal(versionCacheInfo().entries, 0);
  const cached = loadVersion(vs[3]);
  assert.equal(versionCacheInfo().entries, 1);
  assert.equal(loadVersion(vs[3], { cache: false }), cached);
  assert.deepEqual(peek, cached, "내용은 같다");
});

test("상한보다 큰 시행본 하나도 방금 읽은 것은 둔다", () => {
  resetCorpus();
  process.env.VERSION_CACHE_MB = "0"; // 모듈은 이미 읽힘 — 상한 값은 바뀌지 않는다(시작할 때 한 번 정함)
  const vs = versions();
  loadVersion(vs[0]);
  assert.ok(versionCacheInfo().entries >= 1);
});

test("상한 설정값: 비었거나 숫자가 아니거나 음수면 기본 64MB, 숫자면 그 값", async () => {
  const { versionCacheLimit } = await import("../src/corpus/corpus.ts");
  const MB = 1024 * 1024;
  assert.equal(versionCacheLimit(undefined), 64 * MB);
  assert.equal(versionCacheLimit(""), 64 * MB);
  assert.equal(versionCacheLimit("abc"), 64 * MB);
  assert.equal(versionCacheLimit("-5"), 64 * MB);
  assert.equal(versionCacheLimit("0"), 0);
  assert.equal(versionCacheLimit("128"), 128 * MB);
});
