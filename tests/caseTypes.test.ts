// 사례 유형 카드(data/case-types/*.json) 검사 — 카드가 적은 조문이 받아 둔 시행본에 실제로 있고, 선례 검색이 예외 없이 도는지.
// 카드는 사람이 보는 점검표의 초안이라 내용의 옳고 그름은 세무사 검수가 가리지만, 없는 조문을 적는 일은 기계가 막는다(CLAUDE.md 3 · 8).
// 모델에 넣는 글(프롬프트 · 도구 설명)에는 카드가 들어가지 않는다(tests/evalLeak.test.ts의 MODEL_TEXT에 없음) — 평가 문항과 겹쳐도 누출이 아니다.
// 실행 전: 법령 수집(npm run fetch:laws) · 선례 색인(npm run index:rulings)
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { getArticle } from "../src/corpus/lookup.ts";
import { findRulings } from "../src/corpus/rulings.ts";

const DIR = path.join(import.meta.dirname, "..", "data", "case-types");
const files = readdirSync(DIR).filter((f) => f.endsWith(".json"));
const CAPABILITIES = new Set(["가능", "부분", "미흡"]);

for (const file of files) {
  const pack = JSON.parse(readFileSync(path.join(DIR, file), "utf8"));
  describe(`${file} — ${pack.domain}`, () => {
    test("카드 모양: 고유 id · 허용된 capability · 빈 칸 없음", () => {
      const ids = pack.cases.map((c: any) => c.id);
      assert.equal(new Set(ids).size, ids.length, "id가 겹친다");
      for (const c of pack.cases) {
        assert.ok(CAPABILITIES.has(c.capability), `${c.id} capability "${c.capability}"`);
        for (const k of ["type", "stage", "ask"]) assert.ok(typeof c[k] === "string" && c[k].trim(), `${c.id} ${k} 비어 있음`);
        assert.ok(c.axes.length >= 2 && c.facts.length >= 2 && c.articles.length >= 3, `${c.id} 축 · 사실 · 조문이 너무 적다`);
        for (const a of c.articles) assert.ok(a.why?.trim(), `${c.id} ${a.law} ${a.article}: why가 비어 있다`);
      }
    });

    test("카드가 적은 조문은 모두 기준일 시행본에 있다(항 · 호까지)", async () => {
      const missing: string[] = [];
      for (const c of pack.cases) {
        for (const a of c.articles) {
          const r = await getArticle(a.law, a.article, c.asOf ?? pack.asOf);
          if (r.status !== "found") missing.push(`${c.id} ${a.law} ${a.article} — ${r.reason}: ${r.message}`);
        }
      }
      assert.deepEqual(missing, []);
    });

    test("선례 검색은 예외 없이 돌고 결과 모양이 맞다(0건이면 0건으로)", async () => {
      for (const c of pack.cases) {
        for (const s of c.searches ?? []) {
          const r = await findRulings(s.law, s.article, { keywords: s.keywords ?? undefined, limit: 2, sources: ["ttSpecialDecc", "prec", "expc", "detc", "ntsCgmExpc"] });
          assert.equal(r.status, "found", `${c.id} ${s.law} ${s.article}: ${(r as any).message ?? r.status}`);
          assert.ok(typeof (r as any).total === "number");
        }
      }
    });

    test("실제 정비구역 · 자치구 이름이 카드에 없다(유형만 적는다)", () => {
      const text = JSON.stringify(pack);
      assert.doesNotMatch(text, /\d+\s*구역|재정비촉진|[가-힣]{2,}(?:구|시)\s*[가-힣]{1,3}\s*\d+\s*구역/);
      assert.doesNotMatch(text, /(?:강남|서초|송파|용산|마포|성동|방배|한남|노량진|자양|마천|증산|삼선|대치|가락)/);
    });
  });
}
