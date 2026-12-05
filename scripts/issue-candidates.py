# -*- coding: utf-8 -*-
"""쟁점 후보 목록 — 최근 5년 선례(재결례 · 판례 · 헌재 · 해석례)와 예규가 가장 많이 다룬 조문을 자료에서 센다(AI 0원).
세무사께 "자주 받는 질문"을 묻지 않고도 쟁점 카드 · 요건표의 순서를 정하려고 만들었다(2026-10-06).
입력: DATA_DIR/index/rulings.jsonl · rulings-nts.jsonl   출력: docs/쟁점-후보.md
사용: python scripts/issue-candidates.py [시작연도=2021] [조문 수=150]
"""
import collections
import io
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.environ.get("LAW_DATA_DIR") or "C:/sebeop-data"
SINCE = sys.argv[1] if len(sys.argv) > 1 else "2021"
TOP = int(sys.argv[2]) if len(sys.argv) > 2 else 150
OUT = os.path.join(ROOT, "docs", "쟁점-후보.md")

STOP = set(
    "여부 적용 해당 경우 관련 대한 대하여 따른 따라 규정 해석 질의 회신 가능 불가 대상 요건 시행령 시행규칙 법률 법령 판단 처분 청구 사건 결정 포함 계산 산정 방법 기준 범위 시점 이후 이전 당시 전후 산입 불산입 경우의 등의 대해 관한 기타 위헌 소원 사항 발생 과세 납세 신고 납부 부과 세액 기한 요지 의미 구체 취소 재결 심판 판결 대법원 조세 국세 지방세 세법 처분의 청구인 처분청 제기 거부 경정 고지 통지 부분 이의 심사 국승 국패 일부 전부 관하여 있는 없는 하는 되는 않는 아니 않은 받은 받는 보는 보아 본건 쟁점 다툼 조세심판원 심판원".split()
)
TAIL = re.compile(r"(으로부터|에서는|에게는|으로는|로서는|에게|으로|로써|로서|에는|에서|부터|까지|이나|이며|이고|하여|하는|하지|하고|되는|되어|된|한|인|의|에|을|를|이|가|은|는|과|와|도|만)$")
SRC = {"ttSpecialDecc": "재결례", "prec": "판례", "detc": "헌재", "expc": "해석례", "ntsCgmExpc": "예규"}


STOP |= set("청구주장 것으로 한다 당부 청구법인 심의 다른 사실 있다 없다 않다 쟁점 하였 한것 한것으로 적법한지 적법 심판청구 심판청구인지 적법청구 것인지 인지 처분이 처분은 처분을 청구인이 청구인의 청구인에게 청구법인이 청구법인의 정당 부당 타당 봄이 보기 어려움 어렵 있음 없음 함이 함 임 됨 등을 등에 등은 등이 등의 또는 및".split())


def words(title):
    out = set()
    for raw in re.split(r"[^가-힣0-9]+", title or ""):
        if not re.fullmatch(r"[가-힣]{2,}", raw):
            continue
        w = TAIL.sub("", raw)
        if len(w) < 2:
            w = raw
        # 재결례 제목의 "쟁점주택 · 쟁점사업장"은 그 사건의 대상을 가리키는 접두 — 떼고 센다
        if w.startswith("쟁점") and len(w) > 3:
            w = w[2:]
        if w in STOP or len(w) < 2:
            continue
        out.add(w)
    return out


def main():
    by_art = collections.defaultdict(lambda: collections.Counter())  # (law, art) → src → docs
    titles = collections.defaultdict(list)
    names = {}
    n = 0
    for f in ["rulings.jsonl", "rulings-nts.jsonl"]:
        p = os.path.join(DATA, "index", f)
        if not os.path.exists(p):
            continue
        for line in io.open(p, encoding="utf8"):
            if not line.strip():
                continue
            o = json.loads(line)
            if "meta" in o:
                continue
            if str(o.get("date", "")) < SINCE:
                continue
            n += 1
            seen = set()
            for r in o.get("refs") or []:
                if not r.get("lawId"):
                    continue
                law = (r.get("lawName") or "").replace(" ", "")
                art = f"제{r.get('no')}조" + (f"의{r['branch']}" if r.get("branch") else "")
                key = (r["lawId"], art)
                names[key] = law
                if key in seen:
                    continue
                seen.add(key)
                by_art[key][o.get("src", "?")] += 1
                if len(titles[key]) < 400:
                    titles[key].append(o.get("title") or "")
    rows = sorted(by_art.items(), key=lambda kv: -sum(kv[1].values()))[:TOP]
    by_law = collections.Counter()
    for key, c in by_art.items():
        by_law[names[key]] += sum(c.values())

    lines = [
        f"# 쟁점 후보 — {SINCE}년 이후 선례 · 예규가 가장 많이 다룬 조문 {len(rows)}개",
        "",
        f"> 자료에서 센 것이다(`scripts/issue-candidates.py`, {SINCE}-01-01 이후 결정 · 회신 {n:,}건의 관련법령 · 참조조문 · 제목). 쟁점 카드 · 요건표 · 선례 지도를 만드는 **순서**를 정하는 데 쓴다 — 건수가 많다는 것은 실무에서 자주 다툰다는 뜻이지 중요도의 전부는 아니다. '제목 낱말'은 그 조문의 선례 제목에 자주 나오는 말(건수)로, 쟁점을 쪼갤 때의 실마리다. 만든 날: 2026-10-06.",
        "",
        "## 법령별 합계 (문서 수)",
        "",
        "| 법령 | 선례 · 예규 문서 수 |",
        "|---|---|",
    ]
    for law, c in by_law.most_common(25):
        lines.append(f"| {law} | {c:,} |")
    lines += ["", f"## 조문별 상위 {len(rows)}개", "", "| 순위 | 조문 | 합계 | 재결례 | 판례 | 헌재 | 해석례 | 예규 | 제목 낱말(건수) |", "|---|---|---|---|---|---|---|---|---|"]
    for i, (key, c) in enumerate(rows, 1):
        tw = collections.Counter()
        for t in titles[key]:
            for w in words(t):
                tw[w] += 1
        total = len(titles[key])
        top = [(w, k) for w, k in tw.most_common(40) if k >= 2 and k <= max(2, int(total * 0.6))][:6]
        lines.append(
            f"| {i} | {names[key]} {key[1]} | {sum(c.values()):,} | {c.get('ttSpecialDecc', 0)} | {c.get('prec', 0)} | {c.get('detc', 0)} | {c.get('expc', 0)} | {c.get('ntsCgmExpc', 0)} | {' · '.join(f'{w} {k}' for w, k in top)} |"
        )
    io.open(OUT, "w", encoding="utf8", newline="\n").write("\n".join(lines) + "\n")
    print("saved", OUT, "docs", n, "articles", len(by_art))


if __name__ == "__main__":
    main()
