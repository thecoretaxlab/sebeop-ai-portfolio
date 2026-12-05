// 법령 3단비교(법률 ↔ 시행령 ↔ 시행규칙) 원본을 DATA_DIR/thdCmp/ 에 그대로(gzip) 받고, 조회용 색인 thdCmp/index.json을 만든다.
// 3단비교는 현행만 제공된다(docs/sources.md). 그래서 받을 때마다 그 시점의 법률 · 시행령 · 시행규칙 MST 세 개를 "기준"으로 묶어
// thdCmp/{법률ID}/{법률MST}_{시행령MST}_{시행규칙MST}/ 에 둔다. 셋 중 하나라도 바뀌면 새 기준으로 다시 받고, 옛 기준은 지우지 않는다
// — 옛 기준은 그 시행본들이 시행되던 기간의 3단비교로 계속 쓴다.
//
// 사용: npm run fetch:thdcmp                 대상 법령 전체(targets.ts ALL_LAWS) — 바뀐 기준만 받는다
//       npm run fetch:thdcmp -- 소득세법 법인세법
//       npm run fetch:thdcmp -- --index-only  받지 않고 색인만 다시 만든다
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { compact } from "../src/corpus/corpus.ts";
import { THDCMP_DIR, writeThdCmpIndex, type BasisMeta } from "../src/corpus/delegation.ts";
import { fetchThdCmp, searchThdCmp, thdCmpPair, type ThdCmpListItem } from "../src/corpus/thdCmpApi.ts";
import { ALL_LAWS, withSubordinates } from "../src/corpus/targets.ts";

const args = process.argv.slice(2);
const indexOnly = args.includes("--index-only");
const names = args.filter((a) => !a.startsWith("--"));
const laws = names.length ? names : [...ALL_LAWS];

const DELAY_MS = 300;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

if (!indexOnly) {
  const oc = process.env.LAW_OC;
  if (!oc) {
    console.error("LAW_OC가 없습니다. .env를 확인하세요.");
    process.exit(1);
  }
  let fetched = 0;
  let unchanged = 0;
  let failed = 0;
  for (const law of laws) {
    try {
      const { text: listText, items } = await searchThdCmp(oc, compact(law));
      await sleep(DELAY_MS);
      // 목록은 부분일치라 다른 법령도 섞인다. 이름이 정확히 같은 것만.
      const pick = (name: string): ThdCmpListItem | undefined => items.find((it) => compact(it.법령명한글) === compact(name));
      const [lawName, decreeName, ruleName] = withSubordinates(law);
      const L = pick(lawName);
      const O = pick(decreeName);
      const R = pick(ruleName);
      if (!L) {
        console.log(`[${law}] 3단비교 목록에 법률이 없음 — 건너뜀`);
        continue;
      }
      if (!O && !R) {
        console.log(`[${law}] 시행령 · 시행규칙이 없어 3단비교 대상 아님 — 건너뜀`);
        continue;
      }
      const key = `${L.삼단비교일련번호}_${O?.삼단비교일련번호 ?? "-"}_${R?.삼단비교일련번호 ?? "-"}`;
      const dir = path.join(THDCMP_DIR, L.법령ID, key);
      const metaFile = path.join(dir, "meta.json");
      // 법률 기준 인용조문은 짝(법률 · 시행령 · 시행규칙 ID)을 지정해 부른다. MST만 주면 시행령이 여럿인 법률에서
      // 다른 짝(조세특례제한법 ↔ 제주특별자치도 여행객 면세점 특례 규정)이 온다.
      const pairParams = { ID: L.법령ID, prslId: O?.법령ID ?? "0", prmlId: R?.법령ID ?? "0" };
      const wantPair = { 법률: L.법령ID, 시행령: O?.법령ID ?? "", 시행규칙: R?.법령ID ?? "" };
      const l1File = path.join(dir, "L1.json.gz");
      // 기준에 있는 수준만 맞춰 본다(상가건물 임대차보호법처럼 우리가 받지 않는 시행규칙이 짝으로 붙어 올 수 있다)
      const l1Ok = () => {
        if (!existsSync(l1File)) return false;
        const got = thdCmpPair(gunzipSync(readFileSync(l1File)).toString("utf8"));
        return !!got && (["법률", "시행령", "시행규칙"] as const).every((l) => !wantPair[l] || got[l] === wantPair[l]);
      };
      if (existsSync(metaFile)) {
        if (l1Ok()) {
          unchanged++;
          continue;
        }
        // 짝이 틀린 L1(2026-09-29 첫 수집분)만 다시 받는다
        await writeFile(l1File, gzipSync(await fetchThdCmp(oc, pairParams, "1")));
        await sleep(DELAY_MS);
        if (!l1Ok()) throw new Error(`법률 기준 3단비교의 짝이 요청과 다름: ${JSON.stringify(wantPair)}`);
        fetched++;
        console.log(`[${law}] L1 다시 받음 ${key}`);
        continue;
      }
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "list.json.gz"), gzipSync(listText));

      // L1 · O1 · R1 = 법률 · 시행령 · 시행규칙 기준 인용조문 3단비교, L2 = 법률 기준 위임조문 3단비교
      const jobs: [string, Record<string, string>, "1" | "2"][] = [
        ["L1", pairParams, "1"],
        ["L2", { MST: L.삼단비교일련번호 }, "2"],
      ];
      if (O) jobs.push(["O1", { MST: O.삼단비교일련번호 }, "1"]);
      if (R) jobs.push(["R1", { MST: R.삼단비교일련번호 }, "1"]);
      for (const [name, params, knd] of jobs) {
        const file = path.join(dir, `${name}.json.gz`);
        if (existsSync(file)) continue;
        const text = await fetchThdCmp(oc, params, knd);
        await writeFile(file, gzipSync(text));
        await sleep(DELAY_MS);
      }
      if (!l1Ok()) throw new Error(`법률 기준 3단비교의 짝이 요청과 다름: ${JSON.stringify(wantPair)}`);
      const summary = (it: ThdCmpListItem | undefined) =>
        it && {
          lawId: it.법령ID,
          name: it.법령명한글,
          mst: it.삼단비교일련번호,
          effectiveDate: it.시행일자,
          promulgationDate: it.공포일자,
          promulgationNo: it.공포번호,
        };
      const meta: BasisMeta = {
        law,
        fetchedAt: new Date().toISOString(),
        basis: { 법률: summary(L)!, ...(O && { 시행령: summary(O) }), ...(R && { 시행규칙: summary(R) }) },
      };
      // meta.json은 마지막에 쓴다 — 이것이 있으면 이 기준은 다 받은 것이다(이어받기 기준).
      await writeFile(metaFile, JSON.stringify(meta, null, 2), "utf8");
      fetched++;
      console.log(`[${law}] 받음 ${key}`);
    } catch (e) {
      failed++;
      console.error(`[${law}] 실패: ${(e as Error).message}`);
      if ((e as Error).message.includes("인증 실패")) {
        process.exitCode = 1;
        break;
      }
    }
  }
  console.log(`3단비교: 새 기준 ${fetched}, 바뀌지 않음 ${unchanged}, 실패 ${failed}`);
  if (failed) process.exitCode = 1;
}

const stats = await writeThdCmpIndex();
console.log(`색인 ${path.join(THDCMP_DIR, "index.json")}: 기준 ${stats.bases}개(법률 ${stats.laws}개), 연결 ${stats.edges}건`);
for (const w of stats.warnings) console.warn(`  주의: ${w}`);
