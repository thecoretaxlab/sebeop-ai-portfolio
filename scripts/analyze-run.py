# -*- coding: utf-8 -*-
"""평가 실행 폴더(eval/runs/<stamp>) 하나를 요약한다 — 비용 · 왕복 · 도구별 호출 수와 결과 글자 수 · 검색어 · 미호출 · 핵심 표식.
사용: python scripts/analyze-run.py eval/runs/20261006-0324 [표식1 표식2 …]
"""
import collections
import io
import json
import os
import sys

run = sys.argv[1]
markers = sys.argv[2:] or ["0107", "0507", "4341", "33264", "사무처리규정", "농어촌특별세", "지방소득세", "원문 미확인", "요지만", "재산세제과-720"]
r = json.load(io.open(os.path.join(run, "results.json"), encoding="utf8"))
for row in r["rows"]:
    print(f"== {row['id']}번 {row['variant']}")
    if row.get("error"):
        print("  실패:", row["error"][:200])
        continue
    res = row["result"]
    u = res["usage"]
    print(f"  비용 ${res['costUsd']:.3f} · {res['durationMs']/1000:.0f}초 · 왕복 {res['turns']} · 도구 {len(res['toolCalls'])}회 · 출력 {u['output']:,} · 캐시읽기 {u['cacheRead']:,} · 캐시쓰기 {u['cacheWrite']:,}")
    by = collections.defaultdict(lambda: [0, 0])
    for c in res["toolCalls"]:
        by[c["name"]][0] += 1
        by[c["name"]][1] += c.get("chars", 0)
    print("  도구별:", " · ".join(f"{k} {v[0]}회 {v[1]:,}자" for k, v in sorted(by.items(), key=lambda x: -x[1][1])))
    print("  검색어:")
    for c in res["toolCalls"]:
        if c["name"] in ("search_rulings", "search_materials", "search_admrul"):
            i = c["input"]
            print("   -", c["name"], json.dumps({k: v for k, v in i.items() if v not in (None, [])}, ensure_ascii=False)[:150], "→", c["status"], c.get("chars", ""))
    na = [c for c in res["toolCalls"] if c["status"] != "found"]
    print(f"  확인할 수 없음 {len(na)}건:", "; ".join(f"{c['name']} {json.dumps(c['input'], ensure_ascii=False)[:60]} [{c.get('reason')}]" for c in na))
    print("  도구 미호출 미확인:", row.get("toolGaps") or "없음")
    cits = row.get("citations") or []
    cnt = collections.Counter(c["status"] for c in cits)
    print("  인용 대조:", dict(cnt), "· 사건번호:", dict(collections.Counter(c["status"] for c in row.get("cases") or [])))
    md = os.path.join(run, f"q{row['id'].zfill(2)}.{row['variant']}.md")
    if os.path.exists(md):
        text = io.open(md, encoding="utf8").read()
        print("  표식:", " · ".join(f"{m} {text.count(m)}" for m in markers))
