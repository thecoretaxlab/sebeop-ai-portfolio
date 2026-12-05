import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getAddenda, type AddendaFound, type Addendum } from "../src/corpus/addenda.ts";
import { getArticle } from "../src/corpus/lookup.ts";
import { MAX_ADDENDA, trimAddenda, trimArticle } from "../src/answer/trim.ts";

const size = (x: unknown) => JSON.stringify(x).length;

describe("도구 결과 다이어트", () => {
  test("항을 지정한 조회는 그 항만 싣고, 잘라냈다고 표시한다", async () => {
    const full = await getArticle("소득세법", "제45조", "2025-12-31");
    const focused = await getArticle("소득세법", "제45조제3항", "2025-12-31");
    const t: any = trimArticle(focused);
    assert.equal(t.text, undefined);
    assert.ok(t.focus.text.includes("15년"));
    assert.ok(t.note.includes("부분만"));
    assert.ok(size(t) < size(full) / 2, `줄어야 한다: ${size(t)} vs ${size(full)}`);
  });

  test("조문 전체 조회는 본문을 그대로 둔다", async () => {
    const r = await getArticle("소득세법", "제97조의2", "2025-12-31");
    const t: any = trimArticle(r);
    assert.equal(t.text, (r as any).text);
    assert.equal(t.version.effectiveDate, (r as any).version.effectiveDate);
  });

  test("확인할 수 없음은 그대로 넘긴다", async () => {
    const r = await getArticle("소득세법", "제999조", "2025-12-31");
    assert.deepEqual(trimArticle(r), r);
  });

  test("부칙은 경과조치 · 적용례 · 시행일만, 최대 개수까지, 생략 건수를 밝힌다", async () => {
    const r = await getAddenda("소득세법", "제14조");
    const t: any = trimAddenda(r);
    assert.ok(t.addenda.length <= MAX_ADDENDA);
    assert.ok(t.addenda.every((a: any) => a.kind !== "기타"));
    assert.ok(t.addenda.every((a: any) => a.text && a.promulgationDate && a.provision !== undefined));
    if ((r as any).addenda.length > t.addenda.length) assert.ok(t.note.includes("생략"));
    assert.ok(size(t) < size(r), `줄어야 한다: ${size(t)} vs ${size(r)}`);
  });

  // 2026-10-05: 부칙의 시행일(effectiveDates · 시행일 조항 원문)이 모델까지 가야 "이 법 시행 전"의 날짜를 추정하지 않는다
  test("부칙마다 시행일이 남고, 시행일 조항 원문은 부칙(공포번호)마다 한 번만 싣는다", async () => {
    const r = await getAddenda("상속세 및 증여세법 시행령", "제15조");
    const t: any = trimAddenda(r);
    assert.ok(t.addenda.length > 0);
    assert.ok(t.addenda.every((a: any) => Array.isArray(a.effectiveDates) && a.enforcementText === undefined));
    const a = t.addenda.find((x: any) => x.promulgationDate === "20200211" && x.provision === "제17조");
    assert.deepEqual(a.effectiveDates, ["20200211", "20210101"]);
    assert.ok(t.enforcement[a.lawNumber].includes("2021년 1월 1일부터 시행한다"), JSON.stringify(t.enforcement));
    // 실린 부칙의 공포번호만, 시행일 조항이 곧 그 항목이면 다시 싣지 않는다
    const shown = new Set(t.addenda.filter((x: any) => x.kind !== "시행일").map((x: any) => x.lawNumber));
    assert.deepEqual(Object.keys(t.enforcement).sort(), [...shown].sort());
    assert.ok(size(t) < size(r), `줄어야 한다: ${size(t)} vs ${size(r)}`);
  });

  test("경과조치가 시행일 조항보다 앞에 온다", async () => {
    const t: any = trimAddenda(await getAddenda("소득세법", "제97조의2"));
    const kinds = t.addenda.map((a: any) => a.kind);
    const lastTransitional = kinds.lastIndexOf("경과조치");
    const firstEffective = kinds.indexOf("시행일");
    if (lastTransitional >= 0 && firstEffective >= 0) assert.ok(lastTransitional < firstEffective);
  });
});

// 2026-10-05: 생략 안내가 "5건 중 3건만 실었습니다"처럼 숫자만 있어, 모델이 빠진 것을 최신 부칙으로 짐작하고
// "2024 부칙 경과조치 미확인"이라는 헛된 확인 과제를 남겼다(실제로 빠진 것은 2015 · 2018년 다른 법률의 개정 조항). 무엇을 뺐는지 적는다.
describe("생략한 부칙 밝히기", () => {
  const dot = (ymd: string) => `${Number(ymd.slice(0, 4))}.${Number(ymd.slice(4, 6))}.${Number(ymd.slice(6, 8))}.`;
  const keyOf = (a: { promulgationDate: string; lawNumber: string; provision: string }) => `${a.promulgationDate}|${a.lawNumber}|${a.provision}`;

  const mk = (date: string, kind: Addendum["kind"], lawNumber: string): Addendum => ({
    promulgationDate: date,
    lawNumber,
    heading: `부칙 <제${lawNumber}호>`,
    provision: "제2조",
    title: "",
    kind,
    text: `제2조 ${kind} ${date}`,
    refs: [],
    effectiveDates: [date],
    enforcementText: "",
  });

  test("한도를 넘으면 이 조문 경과조치 · 적용례를 먼저, 같은 무리에서는 최신 공포부터 남기고, 뺀 것의 공포일 · 번호를 적는다", () => {
    const specific = [mk("20090101", "경과조치", "900")];
    for (let i = 0; i < MAX_ADDENDA - 2; i++) specific.push(mk(`${2011 + i}0101`, "적용례", String(1000 + i)));
    const general = [mk("20210101", "일반적용례", "2101"), mk("20220101", "일반적용례", "2201"), mk("20230101", "일반적용례", "2301")];
    const other = [mk("20150601", "기타", "1506"), mk("20160601", "기타", "1606")];
    const r: AddendaFound = {
      status: "found",
      law: "가상법",
      lawId: "0",
      article: "제1조",
      searchedFrom: "",
      addenda: [...general, ...other, ...specific].sort((a, b) => b.promulgationDate.localeCompare(a.promulgationDate)),
      source: { effectiveDate: "20250101" },
      notes: [],
    };
    const t: any = trimAddenda(r);
    assert.equal(t.addenda.length, MAX_ADDENDA);
    // 이 조문 경과조치 · 적용례는 전부, 남는 자리에는 일반 적용례 중 가장 최근 것
    assert.ok(specific.every((s) => t.addenda.some((a: any) => keyOf(a) === keyOf(s))));
    assert.deepEqual(t.addenda.filter((a: any) => a.kind === "일반적용례").map((a: any) => a.promulgationDate), ["20230101"]);
    // 뺀 것: 일반 적용례 2022 · 2021, 조문을 언급만 한 조항 2016 · 2015 — 공포일과 번호를 적는다
    for (const [date, no] of [["20220101", "2201"], ["20210101", "2101"], ["20160601", "1606"], ["20150601", "1506"]]) {
      assert.ok(t.note.includes(dot(date)) && t.note.includes(`제${no}호`), `${dot(date)} 제${no}호: ${t.note}`);
    }
    // 실은 것은 생략 목록에 없다
    assert.ok(!t.note.includes(dot("20230101")), t.note);
  });

  test("실제 조회에서 빠진 조항은 모두 공포일로 밝힌다", async () => {
    for (const [law, art] of [["조세특례제한법", "제97조의3"], ["조세특례제한법 시행령", "제97조의3"], ["소득세법", "제14조"]]) {
      const r = await getAddenda(law, art);
      assert.equal(r.status, "found");
      const t: any = trimAddenda(r);
      const shown = new Set(t.addenda.map(keyOf));
      const omitted = (r as AddendaFound).addenda.filter((a) => !shown.has(keyOf(a)));
      if (omitted.length === 0) continue;
      // 생략 안내는 공포마다 한 토막("2015.12.15. 부칙(제13560호) 제2조 일반적용례ㆍ제64조 일반경과조치")
      const segments: string[] = t.note.split(/생략: |; /);
      for (const a of omitted) {
        const seg = segments.find((s) => s.startsWith(`${dot(a.promulgationDate)} 부칙(제${a.lawNumber}호) `));
        assert.ok(seg?.includes(a.provision), `${law} ${art}: ${keyOf(a)} 가 생략 안내에 없다 — ${t.note}`);
      }
      // 이 조문 경과조치 · 적용례가 빠졌으면 일반 조항 · 시행일은 싣지 않았어야 한다
      if (omitted.some((a) => a.kind === "경과조치" || a.kind === "적용례")) {
        assert.ok(t.addenda.every((a: any) => a.kind === "경과조치" || a.kind === "적용례"), `${law} ${art}`);
      }
    }
  });

  test("'고유 경과조치 없음' 노트는 줄인 결과에도 남고, 공포마다 한 토막으로 한 노트에 모은다", async () => {
    const r = await getAddenda("조세특례제한법 시행령", "제97조의3");
    const t: any = trimAddenda(r);
    const merged = t.notes.filter((n: any) => n.code === "no_specific_transition");
    assert.equal(merged.length, 1, JSON.stringify(t.notes));
    for (const part of ["고유 경과조치 없음", "제33264호(2023.2.28.): 일반 적용례(제2조)만", "제31086호(2020.10.7.): 이 조문 적용례(제2조)만"]) {
      assert.ok(merged[0].message.includes(part), `${part} — ${merged[0].message}`);
    }
    // 원래 노트 수만큼 공포가 다 들어 있다
    const count = (r as AddendaFound).notes.filter((n) => n.code === "no_specific_transition").length;
    assert.equal((merged[0].message.match(/제\d+호\(\d{4}\.\d{1,2}\.\d{1,2}\.\):/g) ?? []).length, count);
    // 항을 지정한 조회도 같은 모양으로 모은다
    const p: any = trimAddenda(await getAddenda("조세특례제한법 시행령", "제97조의3제2항"));
    const m2 = p.notes.filter((n: any) => n.code === "no_specific_transition");
    assert.equal(m2.length, 1);
    assert.ok(m2[0].message.startsWith("제97조의3 개정 공포 중 제97조의3제2항 고유 경과조치 없음"), m2[0].message);
    assert.ok(m2[0].message.includes("제33264호(2023.2.28.): 일반 적용례(제2조)만"), m2[0].message);
  });
});
