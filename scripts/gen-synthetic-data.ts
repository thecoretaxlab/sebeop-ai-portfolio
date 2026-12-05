// 합성 자료 만들기 — 실제 자료(C:\sebeop-data, 약 5GB)와 같은 파일 형식 · 같은 규모의 LAW_DATA_DIR을 만든다.
//
// 왜: 서버(2GB · 힙 한도 1.5GB)의 메모리는 실제 규모 자료로 재야 한다(lessons 54, scripts/measure-memory.ts). 실제 자료는 노트북에만 있어
// 클라우드 작업 공간 · CI에서는 잴 수 없었다. 이 스크립트가 만든 폴더를 LAW_DATA_DIR로 주면 서버의 읽기 경로(loadCorpus → warmDocuments →
// buildArticleIndex → searchRulings → runSearch)가 실제와 같은 파일 · 같은 필드 · 비슷한 크기를 읽는다.
//
// 내용은 뜻 없는 한국어 문장(세법 낱말을 이어 붙인 것)이다 — 검색 결과 · 조문으로 쓰면 안 된다. 실제 고객 정보 · 실제 조문은 없다.
// 법령 이름은 수집 대상(src/corpus/targets.ts)의 실제 이름이고, 법령ID는 확인된 것(소득세법 001565 등)만 실제 값, 나머지는 지어낸 값이다.
// 같은 --seed면 언제 만들어도 같은 자료가 나온다(난수는 씨앗을 가진 의사난수, 자료마다 따로 씨앗).
//
// 규모(--scale=1)는 docs/진행상황.md "데이터"(2026-09-30 ~ 10-24)의 실제 건수다. 고른 것:
//   eflaw       현행본 185개 법령(69개 법률 + 시행령 65 + 시행규칙 51), 조문 18,954개, 별표 521 · 서식 3,361.
//               시행본 하나의 힙 크기를 실측 범위(0.3 ~ 7.0MB, 소득세법 시행규칙 7.0 · 시행령 2.8)에 맞췄다(LAW_TABLE의 힙 MB).
//               연혁은 일부만: 소득세법 · 시행령 · 시행규칙 옛 시행본 90 · 100 · 70개(실제 셋 합쳐 776), 다른 법령은 2~5개,
//               세법 일부는 시행예정본(2027.1.1.) 하나. 실제 버전 12,527개 중 약 1,100개라 매니페스트는 실제보다 작다(loadCorpus 힙 약 −9MB).
//   사건 목록   재결례 141,088 · 판례 60,063(국세법령정보시스템 출처 50,044) · 헌재 1,043 · 해석례 275 · 예규 136,541.
//               본문 파일은 일부만: 재결례 3,000 · 판례 1,000(법원 출처) · 헌재 · 해석례 전부 · 예규 본문은 요지 색인(gist.jsonl)과 같은 수.
//   taxlaw      국세법령정보시스템 목록 01~09 219,178줄, 요지 길이를 맞춰 약 250MB. 질의회신 등(01~04) 대부분은 예규 목록의 원문 링크와
//               같은 문서 ID(법제처 목록에 없는 해석 2,352건), 판례(09) 대부분은 법제처 판례와 같은 사건번호.
//   색인        index/rulings.jsonl 152,408건(본문이 있는 재결례 · 판례 · 해석례 · 헌재) 약 139MB, 참조 조문 건당 약 1.6개(법령ID는 eflaw와 같다),
//               index/rulings-nts.jsonl 약 22,600건.
//   그 밖       행정규칙 468개 규칙 · 2,507개 버전(현행본 조문 약 2백만 자), 기본통칙 15개 법령 · 97개 판, 세법집행기준 15권 3,529항목(약 140만 자).
//   만들지 않음 thdCmp(3단비교 — 없으면 본문 역참조로 답한다), semantic · models(SEMANTIC=off), 이용 기록 · 계정 · 장부.
//
// 사용: node scripts/gen-synthetic-data.ts [출력 폴더] [--scale=0.1] [--only=eflaw,cases] [--seed=7] [--nts-gists=4000] [--plan]
//   출력 폴더 기본값: <os.tmpdir()>/sebeop-synthetic. 이미 있는 폴더는 비었거나 이 스크립트가 만든 것(SYNTHETIC.txt)이어야 한다 — 실제 자료를 덮어쓰지 않게.
//   --scale    건수 배율(조문 · 서식 · 연혁 · 목록 · 색인). 0.05면 몇십 초 안에 시험용 폴더가 나온다.
//   --only     일부만 다시 만든다: eflaw · cases · nts · taxlaw · index · admrul · bsc · exe (같은 씨앗이면 서로 맞물린 번호가 그대로다)
//   --nts-gists 받아 둔 예규 본문 수(요지 색인). 운영 서버는 켜져 있는 동안 13.6만 건까지 채운다 — 그때의 메모리를 보려면 136541.
//   --plan     파일을 쓰지 않고 법령별 조문 수 · 목표 힙만 보인다.
// 측정: LAW_DATA_DIR=<폴더> SEMANTIC=off node --expose-gc --max-old-space-size=1536 scripts/measure-memory.ts
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { EXE_BOOKS } from "../src/corpus/exeBase.ts";
import { ADMIN_LAWS, CIVIL_CORPORATE_LAWS, FORMER_NAMES, LABOR_INSURANCE_LAWS, LOCAL_TAX_LAWS, NATIONAL_TAX_LAWS, PROFESSION_LAWS, REAL_ESTATE_LAWS } from "../src/corpus/targets.ts";

// ── 실행 옵션 ─────────────────────────────────────────────────────

const argv = process.argv.slice(2);
const opt = (name: string) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const OUT = path.resolve(argv.find((a) => !a.startsWith("--")) ?? path.join(tmpdir(), "sebeop-synthetic"));
const SCALE = Number(opt("scale") ?? 1);
const SEED = Number(opt("seed") ?? 20261014);
const NTS_GISTS_WANTED = Number(opt("nts-gists") ?? 4000);
/** 국세법령정보시스템 목록 JSONL 합계(MB). 기본 150 — 아래 REAL.taxlawBytes 설명 */
const TAXLAW_MB = Number(opt("taxlaw-mb") ?? 150);
const PLAN_ONLY = argv.includes("--plan");
const DATASETS = ["eflaw", "cases", "nts", "taxlaw", "index", "admrul", "bsc", "exe"] as const;
type Dataset = (typeof DATASETS)[number];
const ONLY = new Set<Dataset>((opt("only")?.split(",") as Dataset[] | undefined) ?? DATASETS);
for (const d of ONLY) if (!DATASETS.includes(d)) throw new Error(`--only에 모르는 자료 ${d} — ${DATASETS.join(", ")}`);
if (!(SCALE > 0)) throw new Error("--scale은 0보다 커야 합니다.");

/** 자료 기준일(이 날까지 받은 것처럼 만든다) */
const SNAPSHOT = "20261014";

/** 실제 건수(--scale=1). 출처: docs/진행상황.md "데이터", docs/sources.md */
const REAL = {
  articles: 18_954,
  /** 매니페스트 시행본 수(2026-09-30) — 옛 시행본 대부분은 작은 "깊은 연혁"으로 채운다 */
  versions: 12_527,
  /** 소득세법 · 상속세 및 증여세법 계열의 실제 시행본 수(법률 · 시행령 · 시행규칙, docs/sources.md 776 · 302를 나눔) */
  incomeVersions: [250, 290, 236],
  inheritanceVersions: [100, 110, 92],
  annexes: 521,
  forms: 3_361,
  incomeHistory: [90, 100, 70], // 소득세법 · 시행령 · 시행규칙 옛 시행본(실제 776개 중 일부)
  tribunal: 141_088,
  tribunalUnindexed: 17, // 목록에는 있지만 본문을 못 받아 색인에 없는 재결례
  tribunalBodies: 3_000,
  prec: 60_063,
  precFromNts: 50_044, // 데이터출처명 "국세법령정보시스템"(법제처가 본문을 주지 않는다)
  precBodies: 1_000,
  detc: 1_043,
  expc: 275,
  nts: 136_541,
  ntsWithoutTaxlaw: 66, // 원문 링크의 문서 ID가 국세법령정보시스템 목록에 없는 예규
  qaOnly: 2_352, // 국세법령정보시스템 질의회신 목록에만 있는 해석(기재부 해석 등)
  taxlaw: { "01": 5_144, "02": 132_625, "03": 1_044, "04": 14, "05": 533, "06": 1_484, "07": 22_235, "09": 56_099 } as Record<string, number>,
  prec09Nts: 46_000, // 국세법령정보시스템 판례 중 법제처 판례(국세법령정보시스템 출처)와 같은 사건
  prec09Court: 3_000, // 법제처 판례(법원 출처)와 같은 사건
  // 진행상황.md의 "219,178건 · 250MB"는 taxlaw/list/ 폴더(원본 쪽 raw/**/p*.json.gz 포함) 크기로 보인다. JSONL을 250MB로 만들면
  // 목록 힙이 약 256MB가 되어 warmDocuments 단계가 실측(363MB)보다 100MB 넘게 크다. 그래서 기본은 JSONL 약 150MB(--taxlaw-mb로 바꿈).
  taxlawBytes: TAXLAW_MB * 1e6,
  rulingsBytes: 139e6,
  ntsIndexed: 22_582,
  admrulRules: 468,
  admrulVersions: 2_507,
  admrulCurrent: 280,
  admrulCurrentChars: 2_000_000,
  bscEditions: 97,
  exeItems: 3_529,
  exeChars: 1_400_000,
};
const n = (real: number, min = 1) => Math.max(min, Math.round(real * SCALE));

// ── 의사난수 ──────────────────────────────────────────────────────

/** 32비트 FNV-1a — 자료 종류 · 번호로 씨앗을 만든다 */
function hash(...parts: (string | number)[]): number {
  let h = 0x811c9dc5;
  for (const p of parts) {
    const s = String(p);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h ^= 0x7c; // 조각 경계("ab","c" ≠ "a","bc")
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32 의사난수 */
class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0;
  }
  /** [0, 1) */
  next(): number {
    this.s = (this.s + 0x6d2b79f5) | 0;
    let t = Math.imul(this.s ^ (this.s >>> 15), 1 | this.s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  /** lo ~ hi(포함) 정수 */
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  pick<T>(xs: readonly T[]): T {
    return xs[Math.floor(this.next() * xs.length)];
  }
  /** 가중치 고르기: [[값, 가중치], …] */
  weighted<T>(pairs: readonly (readonly [T, number])[]): T {
    let total = 0;
    for (const [, w] of pairs) total += w;
    let x = this.next() * total;
    for (const [v, w] of pairs) if ((x -= w) < 0) return v;
    return pairs[pairs.length - 1][0];
  }
  /** 평균이 mean인 로그 정규 분포(길이 · 개수). sigma가 클수록 긴 꼬리 */
  logn(mean: number, sigma = 0.5): number {
    const u = 1 - this.next();
    const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * this.next());
    return mean * Math.exp(sigma * z - (sigma * sigma) / 2);
  }
}

/** 자료 종류 · 번호마다 따로 씨앗 — 일부만 다시 만들어도(--only) 같은 값이 나온다 */
const rng = (...parts: (string | number)[]) => new Rng(hash(SEED, ...parts));

// ── 한국어 문장 ───────────────────────────────────────────────────

/** 세법 · 법령 낱말. 검색 측정(measure-memory)의 검색어(사업자등록 · 임대주택 · 이월결손금 · 가산세 · 감면 · 비과세 · 식대 · 준비)가 들어 있다. */
const WORDS = `거주자 비거주자 내국법인 외국법인 납세의무자 원천징수의무자 사업자 간이과세자 일반과세자 과세표준 세율 세액 산출세액 결정세액
소득금액 종합소득 근로소득 사업소득 이자소득 배당소득 연금소득 기타소득 퇴직소득 양도소득 필요경비 총수입금액 취득가액 양도가액 기준시가
시가 감정가액 환산취득가액 장기보유특별공제 기본공제 1세대 1주택 주택 조합원입주권 분양권 토지 건물 부동산 임대주택 임대사업자 임대료
보증금 간주임대료 사업자등록 사업장 고정사업장 과세기간 사업연도 귀속연도 신고기한 납부기한 확정신고 예정신고 중간예납 수정신고 기한후신고
경정청구 결정 경정 부과처분 부과제척기간 소멸시효 가산세 무신고가산세 과소신고가산세 납부지연가산세 감면 세액공제 세액감면 소득공제 비과세
분리과세 종합과세 원천징수 연말정산 이월결손금 결손금 손금 익금 손금산입 손금불산입 익금산입 감가상각비 내용연수 대손금 대손충당금 준비금
퇴직급여충당금 기업업무추진비 기부금 부당행위계산 특수관계인 출자자 주주 지분 배당 의제배당 잉여금 자본금 감자 합병 분할 현물출자 영업권
사업양도 재화 용역 공급 공급가액 공급시기 세금계산서 매입세액 매출세액 영세율 면세 수출 대손세액 상속재산 증여재산 상속인 수증자 증여자
피상속인 상속세 증여세 과세가액 재산평가 보충적평가방법 명의신탁 증여의제 증여추정 가업상속공제 배우자상속공제 동거주택 금융재산 공익법인
출연재산 취득세 재산세 종합부동산세 등록면허세 지방소득세 지방교육세 농어촌특별세 개별소비세 주세 인지세 증권거래세 관세 과세대상
조정대상지역 투기과열지구 중과세율 일시적 보유기간 거주기간 실지거래가액 등기 소유권이전 잔금청산일 취득시기 양도시기 수용 보상금 농지
자경 대토 공익사업 재개발 재건축 정비사업 관리처분계획 청산금 중소기업 창업중소기업 벤처기업 연구개발비 투자세액공제 고용증대 최저한세
외국납부세액 이전가격 정상가격 국외특수관계인 조세조약 국외전출세 해외금융계좌 실질과세 신의성실 세무조사 제2차납세의무 연대납세의무 체납
압류 공매 납세담보 환급금 환급가산금 심판청구 심사청구 이의신청 과세전적부심사 처분청 청구인 쟁점 쟁점토지 쟁점주택 쟁점금액 사실관계
증빙 장부 기장 추계 단순경비율 기준경비율 성실신고확인 근로자 임원 상여 퇴직금 식대 근로장려금 연금계좌 퇴직연금 주식 비상장주식 대주주
신탁 수탁자 위탁자 수익자 리스 할부 금융기관 이자 채권 사채 전환사채 해당 경우 규정 다음 각호 어느하나 대통령령 기획재정부령 금액 이하
이상 초과 미만 이내 날 때 그 이 및 또는 등 외 같은 다른 각각 본문 단서 준용 적용 계산 산정 공제 차감 가산 합산 안분 기준 범위 시점
이후 이전 당시 직전 개시일 종료일 말일 사유 요건 방법 절차 신청 승인 통지 고지 제출 보관 확인 판단 여부 해석 사안 질의 회신 취지
청구주장 처분 당부 경위 내용 사업 운영 관리 지급 수령 사용 보유 소유 거래 계약 약정 이행 매매 교환 대가 비용 수익 손실 이익 자산 부채`
  .split(/\s+/)
  .filter(Boolean);
const PARTICLES = ["은", "는", "이", "가", "을", "를", "의", "에", "에서", "으로", "로", "와", "과", "에게", "부터", "까지", "로서", "만", "도"];
const ENDINGS = ["한다.", "본다.", "말한다.", "아니한다.", "있다.", "없다.", "할 수 있다.", "하여야 한다.", "적용한다.", "포함한다.", "제외한다.", "정한다.", "것으로 본다.", "해당한다."];
/** 낱말 + 조사 조합을 미리 만들어 둔다(문장 만들기가 빨라진다) */
const TOKENS: string[] = (() => {
  const r = rng("tokens");
  const out: string[] = [];
  for (let i = 0; i < 8192; i++) {
    const w = r.pick(WORDS);
    out.push(r.chance(0.55) ? w + r.pick(PARTICLES) : w);
  }
  return out;
})();

function numberToken(r: Rng): string {
  switch (r.int(0, 4)) {
    case 0:
      return `${r.int(1990, 2026)}년`;
    case 1:
      return `100분의 ${r.int(1, 90)}`;
    case 2:
      return `${r.int(1, 999)}억원`;
    case 3:
      return `${r.int(1, 12)}월 ${r.int(1, 28)}일`;
    default:
      return `${r.int(2, 30)}년`;
  }
}

/** 대략 chars 글자의 문장(낱말 · 숫자 · 조문 표기, 몇 낱말마다 마침) */
function prose(r: Rng, chars: number): string {
  const out: string[] = [];
  let len = 0;
  let k = 0;
  let end = r.int(5, 12);
  while (len < chars) {
    let t: string;
    if (k >= end) {
      t = ENDINGS[Math.floor(r.next() * ENDINGS.length)];
      k = 0;
      end = r.int(5, 12);
    } else {
      const x = r.next();
      if (x < 0.035) t = numberToken(r);
      else if (x < 0.05) t = `제${r.int(1, 180)}조${r.chance(0.2) ? `의${r.int(2, 5)}` : ""}${r.chance(0.4) ? `제${r.int(1, 8)}항` : ""}`;
      else t = TOKENS[Math.floor(r.next() * TOKENS.length)];
    }
    out.push(t);
    len += t.length + 1;
    k++;
  }
  return out.join(" ");
}

/** 제목 · 이름: 낱말 min ~ max개 */
function phrase(r: Rng, min: number, max: number): string {
  const count = r.int(min, max);
  const ws: string[] = [];
  for (let i = 0; i < count; i++) ws.push(i < count - 1 && r.chance(0.35) ? r.pick(WORDS) + r.pick(["의", "에 대한", " 및", " 등의", "에 관한"]) : r.pick(WORDS));
  return ws.join(" ");
}

/** 대략 chars 글자의 제목(낱말을 이어 길이를 맞춘다) */
function titleOf(r: Rng, chars: number): string {
  const ws: string[] = [];
  let len = 0;
  while (len < chars) {
    const w = r.chance(0.4) ? r.pick(WORDS) + r.pick(["의", "에 대한", " 및", "을", "를", "이", "가"]) : r.pick(WORDS);
    ws.push(w);
    len += w.length + 1;
  }
  return ws.join(" ");
}

// ── 날짜 · 숫자 ───────────────────────────────────────────────────

const pad = (x: number, w: number) => String(x).padStart(w, "0");
const DAY = 86_400_000;
const dayNumber = (ymd: string) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8))) / DAY;
const fromDay = (d: number) => new Date(d * DAY).toISOString().slice(0, 10).replaceAll("-", "");
const dotted = (ymd: string) => `${ymd.slice(0, 4)}.${ymd.slice(4, 6)}.${ymd.slice(6, 8)}`;
const spaced = (ymd: string) => `${ymd.slice(0, 4)}. ${Number(ymd.slice(4, 6))}. ${Number(ymd.slice(6, 8))}.`;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** from ~ to 연도의 날짜. bias가 1보다 크면 최근 쪽이 많다. 자료 기준일을 넘지 않는다. */
function randomDate(r: Rng, fromYear: number, toYear: number, bias = 1): string {
  const a = dayNumber(`${fromYear}0101`);
  const b = Math.min(dayNumber(`${toYear}1231`), dayNumber(SNAPSHOT));
  return fromDay(a + Math.floor(r.next() ** (1 / bias) * (b - a)));
}

// ── 파일 쓰기 ─────────────────────────────────────────────────────

const madeDirs = new Set<string>();
function ensureDir(dir: string): void {
  if (madeDirs.has(dir)) return;
  mkdirSync(dir, { recursive: true });
  madeDirs.add(dir);
}

/** gzip JSON 파일 하나(원본 보관 형식과 같은 body/{끝 2자리}/{id}.json.gz 등) */
function writeGz(file: string, data: unknown): number {
  ensureDir(path.dirname(file));
  const gz = gzipSync(typeof data === "string" ? data : JSON.stringify(data));
  writeFileSync(file, gz);
  return gz.length;
}

/** JSONL을 1MB씩 모아 쓴다 — 파일 전체를 문자열 하나로 만들지 않는다 */
class Jsonl {
  private fd: number;
  private parts: string[] = [];
  private pending = 0;
  lines = 0;
  bytes = 0;
  readonly file: string;
  constructor(file: string) {
    this.file = file;
    ensureDir(path.dirname(file));
    this.fd = openSync(file, "w");
  }
  write(o: unknown): void {
    const s = JSON.stringify(o) + "\n";
    this.parts.push(s);
    this.pending += s.length;
    this.lines++;
    if (this.pending > 1 << 20) this.flush();
  }
  private flush(): void {
    if (!this.parts.length) return;
    const b = Buffer.from(this.parts.join(""), "utf8");
    writeSync(this.fd, b);
    this.bytes += b.length;
    this.parts = [];
    this.pending = 0;
  }
  close(): void {
    this.flush();
    closeSync(this.fd);
  }
}

const bodyFile = (dir: string, id: string) => path.join(OUT, dir, "body", id.slice(-2), `${id}.json.gz`);

/** 결과 보고용: 자료마다 건수 · 크기 */
const report: Record<string, Record<string, number | string>> = {};

// ── 법령 계획 ─────────────────────────────────────────────────────
//
// 법률마다: [법률명, 법령ID(법률 · 시행령 · 시행규칙, 없으면 -), 조문 수, 시행본 힙 MB(현행본), 별표 수, 서식 수(시행규칙), 제정 연도]
// 조문 수 · 별표 · 서식은 비율만 쓰고 합계를 실제 건수(조문 18,954 · 별표 521 · 서식 3,361)에 맞춘다.
// 법령ID: 소득세법 001565 · 시행규칙 007507 · 조세특례제한법 001584 · 시행령 004920 · 시행규칙 008218 · 종합부동산세법 009873 등은 실제 값,
// 나머지는 지어냈다(옛 법률 00xxxx, 시행령 002~004xxx, 시행규칙 006~008xxx, 2000년 뒤 제정 법률은 0086xx~0140xx).
// 서버는 매니페스트를 법령ID 순으로 읽어(fetch-laws가 법령ID로 정렬해 쓴다) 시행본 캐시(최근 80개)에 남는 것이 이 순서로 정해진다.
const LAW_TABLE: [string, string, string, string, string, number, number][] = [
  ["국세기본법", "001586 002620 006990", "170 160 90", "1.6 1.4 2.2", "0 3 2", 90, 1974],
  ["국세징수법", "001585 002608 006980", "120 110 60", "1.2 1.0 2.4", "0 1 1", 110, 1961],
  ["소득세법", "001565 002712 007507", "290 420 150", "2.6 2.8 7.0", "0 6 12", 170, 1949],
  ["법인세법", "001563 002710 007500", "230 310 120", "2.2 2.6 5.0", "0 4 12", 130, 1949],
  ["부가가치세법", "001571 002720 007510", "110 150 90", "1.1 1.6 3.4", "0 3 6", 80, 1976],
  ["상속세 및 증여세법", "001561 002700 007490", "130 140 60", "1.4 1.5 2.0", "0 2 3", 50, 1950],
  ["종합부동산세법", "009873 009874 009875", "50 40 20", "0.6 0.6 1.1", "0 0 1", 25, 2005],
  ["개별소비세법", "001570 002730 007520", "50 60 40", "0.6 0.8 1.4", "1 3 4", 45, 1976],
  ["주세법", "001566 002740 007530", "60 60 40", "0.6 0.7 1.4", "1 3 4", 45, 1949],
  ["인지세법", "001568 002750 007540", "20 20 12", "0.3 0.35 0.5", "0 0 1", 8, 1949],
  ["증권거래세법", "000621 002760 007550", "25 20 12", "0.35 0.35 0.6", "0 0 0", 10, 1978],
  ["교육세법", "001555 002770 007560", "20 15 10", "0.35 0.35 0.6", "0 0 0", 8, 1981],
  ["교통ㆍ에너지ㆍ환경세법", "000623 002780 007570", "30 30 20", "0.4 0.45 0.8", "0 1 1", 15, 1993],
  ["농어촌특별세법", "001520 002790 -", "25 20", "0.45 0.4", "0 1", 0, 1994],
  ["조세특례제한법", "001584 004920 008218", "560 520 120", "3.6 3.2 3.4", "0 14 12", 140, 1965],
  ["국제조세조정에 관한 법률", "000603 002800 007580", "110 160 60", "1.0 1.4 2.0", "0 1 3", 60, 1995],
  ["조세범 처벌법", "001510 - -", "25", "0.4", "0", 0, 1951],
  ["조세범 처벌절차법", "001511 002810 007590", "25 20 10", "0.3 0.35 0.8", "0 0 0", 25, 1956],
  ["관세법", "001502 002820 007600", "400 380 120", "3.0 2.2 1.9", "1 6 10", 60, 1949],
  ["지방세기본법", "011570 011571 011572", "170 140 60", "1.1 0.8 2.2", "0 2 3", 110, 2010],
  ["지방세징수법", "013350 013351 013352", "110 100 40", "0.7 0.6 1.1", "0 0 1", 60, 2016],
  ["지방세법", "001697 002830 007610", "230 220 110", "1.8 2.0 2.6", "0 4 6", 70, 1949],
  ["지방세특례제한법", "011580 011581 011582", "230 180 30", "1.3 1.3 0.8", "0 2 2", 20, 2010],
  ["세무사법", "001700 002840 007620", "60 40 20", "0.5 0.5 0.6", "0 0 1", 15, 1961],
  ["공인회계사법", "001699 002850 007630", "70 50 20", "0.5 0.5 0.5", "0 1 0", 10, 1966],
  ["주식회사 등의 외부감사에 관한 법률", "001701 002860 007640", "50 50 20", "0.5 0.6 0.4", "0 1 0", 5, 1980],
  ["국민건강보험법", "001790 002870 007650", "150 110 60", "1.0 1.2 1.3", "0 6 4", 40, 1999],
  ["노인장기요양보험법", "009900 009901 009902", "80 60 50", "0.6 0.6 1.0", "0 2 3", 30, 2007],
  ["국민연금법", "001781 002880 007660", "160 120 60", "1.0 0.9 0.9", "0 3 1", 20, 1973],
  ["고용보험법", "001795 002890 007670", "140 150 150", "1.0 1.2 1.5", "0 3 2", 60, 1993],
  ["산업재해보상보험법", "001796 002900 007680", "160 130 80", "1.0 1.2 1.0", "0 6 3", 30, 1963],
  ["고용보험 및 산업재해보상보험의 보험료징수 등에 관한 법률", "008800 008801 008802", "60 60 40", "0.6 0.8 0.9", "0 1 1", 30, 2003],
  ["근로기준법", "001872 002910 007690", "120 60 20", "0.8 0.6 0.5", "0 3 0", 12, 1953],
  ["근로자퇴직급여 보장법", "009860 009861 -", "60 40", "0.5 0.5", "0 1", 0, 2005],
  ["최저임금법", "001873 002920 007700", "35 30 10", "0.3 0.3 0.3", "0 0 0", 5, 1986],
  ["민법", "001706 - -", "1150", "1.6", "0", 0, 1958],
  ["상법", "001703 002930 -", "1000 50", "1.8 0.5", "0 0", 0, 1962],
  ["신탁법", "001704 002940 -", "150 20", "0.6 0.3", "0 0", 0, 1961],
  ["채무자 회생 및 파산에 관한 법률", "009880 009881 -", "660 40", "1.2 0.3", "0 0", 0, 2005],
  ["민사집행법", "008740 008741 -", "310 20", "0.9 0.3", "0 0", 0, 2002],
  ["금융실명거래 및 비밀보장에 관한 법률", "001708 002960 -", "25 20", "0.3 0.35", "0 0", 0, 1997],
  ["자본시장과 금융투자업에 관한 법률", "010040 010041 010042", "650 620 40", "1.9 2.0 0.5", "0 2 1", 10, 2007],
  ["외국환거래법", "001525 002970 -", "40 50", "0.4 0.6", "0 1", 0, 1961],
  ["독점규제 및 공정거래에 관한 법률", "001709 002980 -", "140 90", "1.0 1.0", "0 2", 0, 1980],
  ["중소기업기본법", "001710 002990 007710", "30 20 10", "0.3 0.4 0.3", "0 1 0", 3, 1966],
  ["중소기업창업 지원법", "001711 003000 007720", "60 40 10", "0.5 0.5 0.3", "0 1 0", 5, 1986],
  ["벤처기업육성에 관한 특별법", "001471 003010 007730", "100 70 20", "0.7 0.7 0.4", "0 1 0", 10, 1997],
  ["공익법인의 설립ㆍ운영에 관한 법률", "001712 003020 007740", "20 30 15", "0.3 0.35 0.4", "0 0 0", 10, 1975],
  ["부동산 거래신고 등에 관한 법률", "013400 013401 013402", "60 40 30", "0.5 0.7 0.9", "0 2 1", 20, 2016],
  ["부동산등기법", "001713 - -", "120", "0.6", "0", 0, 1960],
  ["부동산 실권리자명의 등기에 관한 법률", "001714 003030 -", "15 10", "0.3 0.3", "0 0", 0, 1995],
  ["부동산 가격공시에 관한 법률", "001827 003040 007750", "40 80 30", "0.4 0.6 0.6", "0 1 1", 15, 1989],
  ["주택법", "001809 003050 007760", "120 120 60", "1.2 1.3 1.2", "0 4 3", 40, 1972],
  ["건축법", "001823 003060 007770", "120 130 60", "1.1 1.6 1.4", "0 4 3", 40, 1962],
  ["도시 및 주거환경정비법", "008700 008701 008702", "140 100 30", "1.0 1.0 0.5", "0 3 1", 15, 2002],
  ["빈집 및 소규모주택 정비에 관한 특례법", "013600 013601 013602", "70 50 20", "0.6 0.6 0.4", "0 1 0", 10, 2017],
  ["민간임대주택에 관한 특별법", "000243 003070 007780", "70 60 40", "0.8 0.9 0.7", "0 1 1", 25, 1984],
  ["공공주택 특별법", "008850 008851 008852", "80 80 40", "0.8 0.9 0.6", "0 2 2", 15, 2003],
  ["주택임대차보호법", "001715 003080 -", "30 30", "0.3 0.3", "0 1", 0, 1981],
  ["상가건물 임대차보호법", "008600 008601 -", "25 15", "0.3 0.3", "0 0", 0, 2001],
  ["공익사업을 위한 토지 등의 취득 및 보상에 관한 법률", "008710 008711 008712", "110 90 70", "0.8 0.9 0.7", "0 2 2", 25, 2002],
  ["농지법", "001716 003090 007790", "70 80 60", "0.7 0.9 0.8", "0 2 2", 30, 1994],
  ["국토의 계획 및 이용에 관한 법률", "008720 008721 008722", "160 180 30", "1.1 1.6 0.5", "0 30 2", 10, 2002],
  ["재건축초과이익 환수에 관한 법률", "009890 009891 009892", "30 20 15", "0.3 0.4 0.4", "0 1 0", 8, 2006],
  ["건설산업기본법", "001717 003100 007800", "110 90 40", "0.9 1.0 0.8", "0 6 2", 30, 1958],
  ["행정기본법", "014000 014001 -", "40 10", "0.3 0.3", "0 0", 0, 2021],
  ["행정절차법", "001718 003110 -", "60 30", "0.4 0.4", "0 0", 0, 1996],
  ["행정심판법", "001719 003120 007810", "70 40 10", "0.5 0.4 0.4", "0 0 0", 15, 1984],
  ["행정소송법", "001720 - -", "50", "0.3", "0", 0, 1951],
];

type Group = "national" | "local" | "profession" | "labor" | "civil" | "realEstate" | "admin";
const GROUP_OF = new Map<string, Group>([
  ...NATIONAL_TAX_LAWS.map((x) => [x, "national"] as const),
  ...LOCAL_TAX_LAWS.map((x) => [x, "local"] as const),
  ...PROFESSION_LAWS.map((x) => [x, "profession"] as const),
  ...LABOR_INSURANCE_LAWS.map((x) => [x, "labor"] as const),
  ...CIVIL_CORPORATE_LAWS.map((x) => [x, "civil"] as const),
  ...REAL_ESTATE_LAWS.map((x) => [x, "realEstate"] as const),
  ...ADMIN_LAWS.map((x) => [x, "admin"] as const),
]);
// 수집 대상과 표가 어긋나지 않게(대상이 바뀌면 여기서 멈춘다). PUBLIC_LAWS(헌법 · 형법 …)는 2026-09-30 자료에 없어 넣지 않았다.
for (const [name] of LAW_TABLE) if (!GROUP_OF.has(name)) throw new Error(`LAW_TABLE의 ${name}이 src/corpus/targets.ts 수집 대상에 없습니다.`);
for (const name of GROUP_OF.keys()) if (!LAW_TABLE.some(([x]) => x === name)) throw new Error(`수집 대상 ${name}이 LAW_TABLE에 없습니다.`);

/** 시행규칙의 법종구분 */
const RULE_KIND: Record<Group, string> = {
  national: "기획재정부령",
  local: "행정안전부령",
  profession: "기획재정부령",
  labor: "고용노동부령",
  civil: "총리령",
  realEstate: "국토교통부령",
  admin: "총리령",
};

interface VersionPlan {
  effectiveDate: string;
  promulgationDate: string;
  mst: string;
  status: "연혁" | "현행" | "시행예정";
  revisionType: string;
  /** 연혁상 위치: 가장 옛 시행본 0에 가깝고 현행본 1, 시행예정본 1보다 조금 큼. 깊은 연혁은 0 ~ 0.3 */
  t: number;
  /** 글자 · 부칙 · 별표 수 배율(현행 · 최근 연혁 1, 깊은 연혁 0.06 ~ 0.18 — 옛 법령은 짧았다) */
  size: number;
  name: string;
  fetchedAt: string;
}

interface Unit {
  heading: boolean;
  chapter: number;
  no: number;
  branch: number;
  /** 이 조문이 생긴 연혁 위치(0 = 처음부터) */
  born: number;
  /** 글자가 바뀐 연혁 위치들 */
  changes: number[];
  len: number;
  deleted: boolean;
}

interface LawPlan {
  index: number;
  name: string;
  base: string;
  level: 0 | 1 | 2;
  lawId: string;
  kind: string;
  group: Group;
  tax: boolean;
  since: number;
  articles: number;
  heapMb: number;
  annexes: number;
  forms: number;
  meanArticle: number;
  addendaUnits: number;
  addendaChars: number;
  annexChars: number;
  formChars: number;
  units: Unit[];
  versions: VersionPlan[];
}

/** 옛 명칭을 쓰던 마지막 해(그 해까지 시행본은 FORMER_NAMES의 첫 이름 — 같은 법령ID로 이름이 바뀐 것을 조회가 풀어야 한다) */
const RENAMED_UNTIL: Record<string, number> = {
  "상속세 및 증여세법": 1996,
  조세특례제한법: 1998,
  개별소비세법: 2007,
  국민연금법: 1994,
  주택법: 2002,
  "주식회사 등의 외부감사에 관한 법률": 2017,
  외국환거래법: 1998,
  "교통ㆍ에너지ㆍ환경세법": 2006,
  "벤처기업육성에 관한 특별법": 2023,
  "민간임대주택에 관한 특별법": 2014,
  "부동산 가격공시에 관한 법률": 2015,
};

/** 그 시행일 당시 법령명: 옛 명칭, 2005년 무렵까지 붙여 쓴 "소득세법시행규칙" */
function nameAt(L: LawPlan, ymd: string): string {
  const former = FORMER_NAMES[L.base]?.[0];
  let name = former && Number(ymd.slice(0, 4)) <= (RENAMED_UNTIL[L.base] ?? 0) ? L.name.replace(L.base, former) : L.name;
  if (L.level > 0 && ymd < "20050101") name = name.replace(/ (시행령|시행규칙)$/, "$1");
  return name;
}

// 힙 크기 어림(조문 · 부칙 · 별표 글자 → 힙 바이트). 글자는 2바이트(한글이 섞인 문자열), 그 위에 객체 · 짧은 문자열 몫.
// 이 스크립트로 만든 현행본을 하나씩 읽어 힙 증가를 재서 맞췄다(시행본 힙이 LAW_TABLE의 MB에 가깝게).
const HEAP_PER_ARTICLE_CHAR = 2.1;
const HEAP_PER_ARTICLE = 900;
const HEAP_PER_EXTRA_CHAR = 2.35;
const MB = 1024 * 1024;

function planLaws(): LawPlan[] {
  const rows: Omit<LawPlan, "addendaUnits" | "addendaChars" | "annexChars" | "formChars" | "units" | "versions">[] = [];
  let index = 0;
  for (const [base, ids, arts, heaps, annexes, forms, since] of LAW_TABLE) {
    const idList = ids.split(" ");
    const artList = arts.split(" ").map(Number);
    const heapList = heaps.split(" ").map(Number);
    const annexList = annexes.split(" ").map(Number);
    const group = GROUP_OF.get(base)!;
    const tax = group === "national" || group === "local";
    for (const level of [0, 1, 2] as const) {
      const lawId = idList[level];
      if (!lawId || lawId === "-") continue;
      const name = level === 0 ? base : `${base} ${level === 1 ? "시행령" : "시행규칙"}`;
      rows.push({
        index: index++,
        name,
        base,
        level,
        lawId,
        kind: level === 0 ? "법률" : level === 1 ? "대통령령" : RULE_KIND[group],
        group,
        tax,
        since,
        articles: artList[level],
        heapMb: heapList[level],
        annexes: annexList[level],
        forms: level === 2 ? forms : 0,
        // 조문 평균 글자: 세법은 길고, 민법 · 상법은 짧다. 합계(현행본 조문 본문 약 1,170만 자)는 실측에서 역산했다 —
        // 첫 검색이 띄어쓰기 뺀 조문 복사본(compact 결과는 원문 조각을 잇는 rope)을 펴면서 힙이 91MB 줄었다(2026-10-17 측정)
        meanArticle: tax ? 700 : base === "민법" ? 125 : base === "상법" ? 180 : 330,
      });
    }
  }
  if (rows.length !== 185) throw new Error(`법령 ${rows.length}개 — 185개여야 합니다.`);
  const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + f(r), 0);
  const kArticles = (REAL.articles * SCALE) / sum((r) => r.articles);
  const kAnnex = (REAL.annexes * SCALE) / sum((r) => r.annexes);
  const kForms = (REAL.forms * SCALE) / sum((r) => r.forms);
  const laws = rows.map((row) => {
    const L: LawPlan = {
      ...row,
      articles: Math.max(3, Math.round(row.articles * kArticles)),
      annexes: Math.round(row.annexes * kAnnex),
      forms: Math.round(row.forms * kForms),
      addendaUnits: 0,
      addendaChars: 0,
      annexChars: 0,
      formChars: 0,
      units: [],
      versions: [],
    };
    L.units = planUnits(L);
    budget(L);
    L.versions = planVersions(L, 0);
    return L;
  });
  // 깊은 연혁: 매니페스트가 실제 시행본 수(12,527)가 되도록 옛 시행본을 작게 더한다.
  // 소득세법 · 상속세 및 증여세법 계열은 실제 수(776 · 302)까지, 나머지는 세법 · 오래된 법령일수록 많이.
  const fixed = (L: LawPlan) => (L.base === "소득세법" ? REAL.incomeVersions[L.level] : L.base === "상속세 및 증여세법" ? REAL.inheritanceVersions[L.level] : undefined);
  let rest = REAL.versions;
  for (const L of laws) rest -= fixed(L) ?? L.versions.length;
  const weight = (L: LawPlan) => (fixed(L) !== undefined ? 0 : (L.tax ? 3 : 1) * (2026 - Math.max(L.since, 1950)));
  const wsum = laws.reduce((s, L) => s + weight(L), 0);
  for (const L of laws) {
    const f = fixed(L);
    const deep = f !== undefined ? f - L.versions.length : Math.round((Math.max(0, rest) * weight(L)) / wsum);
    if (deep > 0) L.versions = planVersions(L, Math.round(deep * SCALE));
  }
  return laws;
}

/** 조문 배치: 장 제목(전문) · 조문 · 가지조문(제n조의2) · 삭제된 조문. 연혁마다 같은 배치를 쓰고 생긴 때 · 바뀐 때로 거른다. */
function planUnits(L: LawPlan): Unit[] {
  const r = rng("units", L.lawId);
  const units: Unit[] = [];
  let no = 0;
  let chapter = 1;
  let untilHeading = 0;
  let made = 0;
  while (made < L.articles) {
    if (untilHeading <= 0) {
      units.push({ heading: true, chapter: chapter++, no: no + 1, branch: 0, born: 0, changes: [], len: 0, deleted: false });
      untilHeading = r.int(8, 16);
    }
    no++;
    const branches = r.chance(0.13) ? r.int(1, 3) : 0;
    for (let b = 0; b <= branches && made < L.articles; b++) {
      const changes: number[] = [];
      const k = r.weighted([[0, 30], [1, 30], [2, 20], [3, 12], [4, 8]] as const);
      for (let c = 0; c < k; c++) changes.push(r.next());
      changes.sort((x, y) => x - y);
      units.push({
        heading: false,
        chapter: 0,
        no,
        branch: b === 0 ? 0 : b + 1,
        born: b === 0 ? (r.chance(0.85) ? 0 : r.next()) : 0.1 + 0.9 * r.next(),
        changes,
        len: Math.round(clamp(r.logn(L.meanArticle, 0.7), 40, 12_000)),
        deleted: r.chance(0.03),
      });
      made++;
      untilHeading--;
    }
  }
  return units;
}

/** 현행본이 목표 힙(heapMb)이 되도록 부칙 · 별표 · 서식 글자 수를 정한다 */
function budget(L: LawPlan): void {
  let articleHeap = 0;
  for (const u of L.units) if (!u.heading) articleHeap += u.deleted ? 300 : HEAP_PER_ARTICLE_CHAR * u.len + HEAP_PER_ARTICLE;
  const rest = Math.max(0, L.heapMb * MB * Math.min(1, SCALE) - articleHeap - 40_000) / HEAP_PER_EXTRA_CHAR;
  // 법률: 부칙이 대부분 / 시행령: 부칙 · 별표 / 시행규칙: 서식이 대부분
  const share = L.level === 0 ? { add: 0.85, annex: 0.15, form: 0 } : L.level === 1 ? { add: 0.55, annex: 0.45, form: 0 } : { add: 0.2, annex: 0.15, form: 0.65 };
  if (!L.annexes) share.annex = 0;
  if (!L.forms) share.form = 0;
  const total = share.add + share.annex + share.form;
  const addChars = (rest * share.add) / total;
  L.addendaUnits = clamp(Math.round(addChars / 900), 3, 600);
  L.addendaChars = addChars / L.addendaUnits;
  L.annexChars = L.annexes ? (rest * share.annex) / total / L.annexes : 0;
  // 서식의 약 4분의 1은 글자가 없다(파일로만 본다)
  L.formChars = L.forms ? (rest * share.form) / total / (L.forms * 0.75) : 0;
}

/** 시행본 목록: 깊은 연혁(작은 옛 시행본 deep개) + 최근 연혁 + 현행본 + 시행예정본 */
function planVersions(L: LawPlan, deep: number): VersionPlan[] {
  const r = rng("versions", L.lawId);
  const current = L.tax
    ? r.weighted([["20260101", 50], ["20260227", 8], ["20260401", 6], ["20260701", 12], ["20251001", 6], ["20250101", 8], ["20260312", 5], ["20260911", 5]] as const)
    : randomDate(r, 2023, 2026, 1.5);
  const income = L.base === "소득세법";
  const historyCount = income ? n(REAL.incomeHistory[L.level], 0) : SCALE >= 0.5 ? r.int(2, 5) : r.int(0, 1);
  // 소득세법 계열은 1995년부터, 그 밖은 최근 10년 안의 개정
  const from = dayNumber(`${Math.max(L.since, income ? 1995 : 2016)}0101`);
  const to = dayNumber(current);
  const dates = new Set<string>();
  for (let guard = 0; dates.size < historyCount && guard < historyCount * 50; guard++) {
    let d = fromDay(from + Math.floor(r.next() * (to - from)));
    if (r.chance(0.45)) d = `${d.slice(0, 4)}0101`; // 세법 개정은 1월 1일 시행이 많다
    if (d < current) dates.add(d);
  }
  const history = [...dates].sort();
  const future = L.tax && r.chance(0.55) ? (income ? ["20270101", "20280101"] : ["20270101"]) : [];
  // 깊은 연혁: 제정(또는 1949년)부터 최근 연혁 앞까지. 따로 씨앗을 써서 deep이 바뀌어도 최근 연혁은 같다
  const dr = rng("deep-versions", L.lawId);
  const deepFrom = dayNumber(`${Math.max(L.since, 1949)}0101`);
  const deepTo = dayNumber(history[0] ?? current) - 1;
  const deepDates = new Set<string>();
  for (let guard = 0; deepDates.size < deep && guard < deep * 30 && deepTo > deepFrom; guard++) {
    let d = fromDay(deepFrom + Math.floor(dr.next() * (deepTo - deepFrom)));
    if (dr.chance(0.4)) d = `${d.slice(0, 4)}0101`;
    if (dayNumber(d) <= deepTo && dayNumber(d) >= deepFrom) deepDates.add(d);
  }
  const deepList = [...deepDates].sort();
  const all = [
    ...deepList.map((d, j) => ({ d, status: "연혁" as const, t: (0.3 * (j + 1)) / (deepList.length + 1), deep: true })),
    ...history.map((d, j) => ({ d, status: "연혁" as const, t: 0.3 + (0.7 * (j + 1)) / (history.length + 1), deep: false })),
    { d: current, status: "현행" as const, t: 1, deep: false },
    ...future.map((d) => ({ d, status: "시행예정" as const, t: 1.02, deep: false })),
  ];
  return all.map(({ d, status, t, deep: isDeep }, i) => {
    const promulgation = fromDay(dayNumber(d) - (d.endsWith("0101") ? r.int(1, 40) : r.int(0, 180)));
    const recent = d >= "20260901";
    return {
      effectiveDate: d,
      promulgationDate: promulgation,
      mst: String(100_000 + (dayNumber(promulgation) - dayNumber("19480101")) * 3 + (L.index % 3)),
      status,
      revisionType: i === 0 && deepList.length && Number(d.slice(0, 4)) <= L.since ? "제정" : i === 0 && all.length > 4 ? "전부개정" : r.weighted([["일부개정", 70], ["타법개정", 28], ["전부개정", 2]] as const),
      t,
      size: isDeep ? 0.06 + 0.4 * t : 1,
      name: nameAt(L, d),
      fetchedAt: recent ? `2026-10-${pad(r.int(1, 14), 2)}T21:${pad(r.int(0, 59), 2)}:${pad(r.int(0, 59), 2)}.000Z` : `2026-09-13T0${r.int(0, 9)}:${pad(r.int(0, 59), 2)}:${pad(r.int(0, 59), 2)}.000Z`,
    };
  });
}

// ── 법령 원문(eflaw) ──────────────────────────────────────────────

const CIRCLED = (k: number) => (k <= 15 ? String.fromCodePoint(0x2460 + k - 1) : `<${k}>`); // 16항부터는 원문에 "<16>"(lookup.ts paragraphNumber)
const MOK = "가나다라마바사아자차카타파하";
/** 원문 JSON은 항목이 하나면 배열 대신 객체로 온다(docs/sources.md) */
const one = <T>(xs: T[]): T | T[] => (xs.length === 1 ? xs[0] : xs);

function items(r: Rng, chars: number): unknown {
  const count = r.int(2, 9);
  const out: unknown[] = [];
  for (let k = 1; k <= count; k++) {
    const ho: Record<string, unknown> = { 호번호: `${k}.`, 호내용: `${k}. ${prose(r, chars / count)}` };
    if (r.chance(0.15)) {
      const m = r.int(2, 5);
      const moks: unknown[] = [];
      for (let j = 0; j < m; j++) {
        const text = `${MOK[j]}. ${prose(r, r.int(30, 120))}`;
        moks.push({ 목번호: `${MOK[j]}.`, 목내용: r.chance(0.2) ? [[text]] : text });
      }
      ho.목 = one(moks);
    }
    out.push(ho);
  }
  return one(out);
}

/** 조문 제목(조문 · 연혁 위치마다 같은 값 — 재결례 관련법령 표기에도 쓴다) */
const articleRng = (L: LawPlan, i: number, epoch: number) => rng("article", L.lawId, i, epoch);
const epochAt = (u: Unit, t: number) => u.changes.filter((c) => c <= t).length;
const articleTitle = (L: LawPlan, i: number, epoch: number) => phrase(articleRng(L, i, epoch), 1, 4);

function articleJson(L: LawPlan, u: Unit, i: number, t: number, eff: string, size = 1): unknown {
  const key = `${pad(u.no, 4)}${pad(u.branch, 2)}${u.heading ? 0 : 1}`;
  if (u.heading) {
    const r = rng("chapter", L.lawId, u.chapter);
    return { 조문키: key, 조문번호: String(u.no), 조문여부: "전문", 조문내용: `제${u.chapter}장 ${phrase(r, 2, 5)}`, 조문시행일자: eff, 조문이동이전: "", 조문이동이후: "", 조문변경여부: "N" };
  }
  const epoch = epochAt(u, t);
  const r = articleRng(L, i, epoch);
  const title = phrase(r, 1, 4);
  const label = `제${u.no}조${u.branch ? `의${u.branch}` : ""}`;
  const base: Record<string, unknown> = {
    조문키: key,
    조문번호: String(u.no),
    ...(u.branch ? { 조문가지번호: String(u.branch) } : {}),
    조문여부: "조문",
    조문제목: title,
    조문시행일자: eff,
    조문제개정유형: epoch ? r.pick(["개정", "전문개정", "신설"]) : "",
    조문이동이전: "",
    조문이동이후: "",
    조문변경여부: r.chance(0.05) ? "Y" : "N",
  };
  if (u.deleted) return { ...base, 조문제목: "", 조문내용: `${label} 삭제 <${spaced(eff)}>` };
  const len = Math.round(u.len * size * (0.92 + 0.16 * r.next()));
  if (r.chance(0.1)) base.조문참고자료 = [[`[제목개정 ${spaced(eff)}]`]];
  if (len < 260) return { ...base, 조문내용: `${label}(${title}) ${prose(r, len)}` };
  const count = clamp(Math.round(len / r.logn(380, 0.3)), 1, 22);
  if (count === 1) return { ...base, 조문내용: `${label}(${title}) ${prose(r, len * 0.4)}`, 항: { 호: items(r, len * 0.6) } };
  const paras: unknown[] = [];
  for (let k = 1; k <= count; k++) {
    const each = len / count;
    const withItems = r.chance(0.35);
    const p: Record<string, unknown> = { 항번호: CIRCLED(k), 항내용: `${CIRCLED(k)} ${prose(r, withItems ? each * 0.4 : each)}` };
    if (r.chance(0.3)) Object.assign(p, { 항제개정유형: "개정", 항제개정일자문자열: dotted(eff) });
    if (withItems) p.호 = items(r, each * 0.6);
    paras.push(p);
  }
  return { ...base, 조문내용: `${label}(${title})`, 항: paras };
}

/** 부칙: 개정마다 하나. 옛 시행본일수록 적다(앞의 몇 개만) */
function addendaJson(L: LawPlan, count: number): unknown[] {
  const out: unknown[] = [];
  const from = dayNumber(`${Math.max(L.since, 1980)}0101`);
  const span = dayNumber(SNAPSHOT) - from;
  for (let i = 0; i < count; i++) {
    const r = rng("addendum", L.lawId, i);
    const date = fromDay(from + Math.floor(((i + 1) / (L.addendaUnits + 1)) * span));
    const num = String(r.int(1000, 21999));
    const lines = [`부칙 <제${num}호,${dotted(date)}.>`];
    let len = 0;
    const want = r.logn(L.addendaChars, 0.6);
    for (let k = 1; len < want; k++) {
      const line = `제${k}조(${phrase(r, 1, 3)}) ${prose(r, r.int(60, 260))}`;
      lines.push(line);
      len += line.length;
    }
    out.push({ 부칙키: `${date}${num}`, 부칙공포일자: date, 부칙공포번호: num, 부칙내용: [lines] });
  }
  return out;
}

/** 표 모양 줄(괘선 문자 · 칸 채움 공백 — 별표 · 서식 원문이 이렇게 생겼다) */
function tableLines(r: Rng, chars: number): string[] {
  const lines: string[] = [];
  let len = 0;
  while (len < chars) {
    const w = r.int(30, 70);
    let line: string;
    if (r.chance(0.2)) line = `┌${"─".repeat(Math.floor(w / 2) - 1)}┬${"─".repeat(Math.ceil(w / 2) - 1)}┐`;
    else {
      const a = phrase(r, 1, 3);
      const b = prose(r, r.int(8, 40));
      line = `│ ${a}${" ".repeat(Math.max(1, 14 - a.length))}│ ${b} │`;
    }
    lines.push(line);
    len += line.length;
  }
  return lines;
}

function annexesJson(L: LawPlan, kind: "별표" | "서식", count: number, t: number, eff: string): unknown[] {
  const out: unknown[] = [];
  for (let k = 1; k <= count; k++) {
    // 별표 · 서식 글자는 연혁 위치를 세 토막으로 나눠 그 안에서는 같다
    const r = rng("annex", L.lawId, kind, k, Math.min(2, Math.floor(t * 3)));
    const form = kind === "서식";
    const empty = form && r.chance(0.25);
    const title = form ? `${phrase(r, 2, 4)} 신고서` : `${phrase(r, 2, 4)}(제${r.int(1, 200)}조 관련)`;
    const head = `■ ${L.name} [${form ? `별지 제${k}호서식` : `별표 ${k}`}] <개정 ${spaced(eff)}>`;
    const flSeq = hash(L.lawId, kind, k, eff) % 100_000_000;
    out.push({
      별표키: `${pad(k, 4)}00${form ? "F" : "E"}`,
      별표번호: pad(k, 4),
      별표가지번호: "00",
      별표구분: kind,
      별표제목: title,
      별표제목문자열: title,
      별표시행일자: eff,
      별표서식파일링크: `/LSW/flDownload.do?flSeq=${flSeq}`,
      별표서식PDF파일링크: `/LSW/flDownload.do?flSeq=${flSeq + 1}`,
      별표HWP파일명: `${L.lawId}_${kind}${k}.hwp`,
      별표PDF파일명: `${L.lawId}_${kind}${k}.pdf`,
      ...(form && { 별표서식이미지파일링크: `/LSW/flDownload.do?flSeq=${flSeq + 2}` }),
      별표내용: empty ? "" : [[head, ...tableLines(r, r.logn(form ? L.formChars : L.annexChars, 0.5))]],
    });
  }
  return out;
}

function lawBody(L: LawPlan, v: VersionPlan): unknown {
  const t = v.t;
  const eff = v.effectiveDate;
  const units: unknown[] = [];
  L.units.forEach((u, i) => {
    if (u.born <= t) units.push(articleJson(L, u, i, t, eff, v.size));
  });
  const grow = (0.55 + 0.45 * Math.min(1, t)) * v.size;
  const annexes = [
    ...annexesJson(L, "별표", Math.round(L.annexes * (0.6 + 0.4 * Math.min(1, t)) * v.size), t, eff),
    ...annexesJson(L, "서식", Math.round(L.forms * (0.6 + 0.4 * Math.min(1, t)) * v.size), t, eff),
  ];
  const r = rng("info", L.lawId, eff);
  return {
    법령: {
      기본정보: {
        법령ID: L.lawId,
        법령명_한글: v.name,
        법령명약칭: "",
        법종구분: { content: L.kind, 법종구분코드: L.level === 0 ? "A0002" : L.level === 1 ? "A0003" : "A0004" },
        시행일자: eff,
        공포일자: v.promulgationDate,
        공포번호: String(r.int(1000, 21999)),
        제개정구분: v.revisionType,
        소관부처: { content: L.tax ? "재정경제부" : "법무부", 소관부처코드: "1053000" },
        연락부서: { 부서단위: { 부서명: `${phrase(r, 1, 2)}과`, 부서연락처: `044-215-${r.int(1000, 9999)}` } },
        편장절관: "",
        공포법령여부: "Y",
        언어: "한글",
      },
      조문: { 조문단위: units },
      부칙: { 부칙단위: addendaJson(L, Math.max(1, Math.round(L.addendaUnits * grow))) },
      ...(annexes.length ? { 별표: { 별표단위: annexes } } : {}),
      제개정이유: { 제개정이유내용: [[`[${v.revisionType}]`, "◇ 개정이유 및 주요내용", prose(r, r.int(300, 1500))]] },
      개정문: { 개정문내용: [[`${v.name} 일부를 다음과 같이 개정한다.`, prose(r, r.int(200, 1200))]] },
    },
  };
}

function genEflaw(laws: LawPlan[]): void {
  const dir = path.join(OUT, "eflaw");
  rmSync(dir, { recursive: true, force: true });
  const manifest: Record<string, string>[] = [];
  let bytes = 0;
  let largest = { name: "", raw: 0 };
  const started = Date.now();
  for (const L of laws) {
    for (const v of L.versions) {
      const file = `${L.lawId}/${v.effectiveDate}_${v.mst}.json.gz`; // RAW_DIR 기준 상대경로(fetch-laws와 같은 모양)
      const json = JSON.stringify(lawBody(L, v));
      if (v.status === "현행" && json.length > largest.raw) largest = { name: L.name, raw: json.length };
      bytes += writeGz(path.join(dir, file), json);
      manifest.push({
        lawId: L.lawId,
        mst: v.mst,
        name: v.name,
        kind: L.kind,
        status: v.status,
        effectiveDate: v.effectiveDate,
        promulgationDate: v.promulgationDate,
        revisionType: v.revisionType,
        file,
        fetchedAt: v.fetchedAt,
      });
    }
    if (L.index % 20 === 19 || L.versions.length > 200) console.log(`  eflaw ${L.index + 1}/${laws.length} ${L.name}: 시행본 ${L.versions.length}개 (누적 ${manifest.length}개, ${((Date.now() - started) / 1000).toFixed(0)}초)`);
  }
  // fetch-laws와 같은 순서 · 모양(법령ID → 시행일, 들여쓰기 2칸)
  manifest.sort((a, b) => a.lawId.localeCompare(b.lawId) || a.effectiveDate.localeCompare(b.effectiveDate));
  writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  writeFileSync(path.join(dir, "checked.json"), JSON.stringify({ checkedAt: `${SNAPSHOT.slice(0, 4)}-${SNAPSHOT.slice(4, 6)}-${SNAPSHOT.slice(6)}T21:00:00.000Z` }) + "\n");
  report.eflaw = {
    laws: laws.length,
    versions: manifest.length,
    current: laws.length,
    history: manifest.filter((m) => m.status === "연혁").length,
    future: manifest.filter((m) => m.status === "시행예정").length,
    articles: laws.reduce((s, L) => s + L.units.filter((u) => !u.heading).length, 0),
    largestCurrentJsonMB: `${largest.name} ${(largest.raw / MB).toFixed(1)}`,
    gzMB: Math.round(bytes / MB),
  };
}

// ── 조문 참조(재결례 · 판례 · 예규 색인의 refs) ─────────────────────

/** 선례가 자주 적는 법령(가중치). 나머지 법령은 조금씩 */
const REF_WEIGHTS: Record<string, number> = {
  소득세법: 18,
  "소득세법 시행령": 14,
  법인세법: 12,
  "법인세법 시행령": 10,
  부가가치세법: 10,
  "부가가치세법 시행령": 7,
  "상속세 및 증여세법": 7,
  "상속세 및 증여세법 시행령": 5,
  국세기본법: 9,
  "국세기본법 시행령": 2,
  조세특례제한법: 6,
  "조세특례제한법 시행령": 4,
  국세징수법: 3,
  지방세법: 4,
  "지방세법 시행령": 2,
  지방세특례제한법: 2,
  지방세기본법: 1,
  종합부동산세법: 1,
  "국제조세조정에 관한 법률": 1,
  관세법: 1,
};
/** 수집하지 않은 법령(법령ID를 못 맞춘 참조) */
const UNCOLLECTED = ["대한민국헌법", "민사소송법", "형법", "형사소송법", "특정범죄 가중처벌 등에 관한 법률", "헌법재판소법", "지방자치법", "국유재산법"];

interface RefTarget {
  L: LawPlan;
  /** 현행본 조문(장 제목 · 삭제 조문 제외)의 배치 번호 */
  articles: number[];
}
let refTargets: [RefTarget, number][] | undefined;

function refTable(laws: LawPlan[]): [RefTarget, number][] {
  refTargets ??= laws.map((L) => [{ L, articles: L.units.flatMap((u, i) => (!u.heading && !u.deleted && u.born <= 1 ? [i] : [])) }, REF_WEIGHTS[L.name] ?? 0.08] as [RefTarget, number]);
  return refTargets;
}

interface Ref {
  lawName: string;
  lawId?: string;
  no: string;
  branch: string;
  paragraph?: number;
  item?: string;
  oldVersionNote?: string;
}

/** 참조 조문 count개(법령ID는 매니페스트와 같다). withNote: 판례의 "구 …법(… 개정되기 전의 것)" */
function makeRefs(r: Rng, laws: LawPlan[], count: number, withNote: boolean): { refs: Ref[]; titles: string[] } {
  const refs: Ref[] = [];
  const titles: string[] = [];
  for (let k = 0; k < count; k++) {
    if (r.chance(0.12)) {
      refs.push({ lawName: r.pick(UNCOLLECTED), no: String(r.int(1, 120)), branch: "" });
      titles.push("");
      continue;
    }
    const target = r.weighted(refTable(laws));
    if (!target.articles.length) continue;
    // 앞 번호 조문이 더 자주 인용된다
    const i = target.articles[Math.floor(target.articles.length * r.next() ** 1.6)];
    const u = target.L.units[i];
    const variant = r.next();
    const lawName = variant < 0.08 ? target.L.name.replace(/ (시행령|시행규칙)$/, "$1") : variant < 0.1 && target.L.base === "상속세 및 증여세법" ? target.L.name.replace("상속세 및 증여세법", "상속세법") : target.L.name;
    const ref: Ref = { lawName, lawId: target.L.lawId, no: String(u.no), branch: u.branch ? String(u.branch) : "" };
    if (r.chance(0.4)) ref.paragraph = r.int(1, 6);
    if (ref.paragraph && r.chance(0.35)) ref.item = r.chance(0.15) ? `${r.int(1, 12)}의${r.int(2, 3)}` : String(r.int(1, 12));
    if (withNote && r.chance(0.3)) ref.oldVersionNote = `${spaced(randomDate(r, 1995, 2023))} 법률 제${r.int(4000, 19999)}호로 개정되기 전의 것`;
    refs.push(ref);
    titles.push(articleTitle(target.L, i, u.changes.length));
  }
  return { refs, titles };
}

const refCount = (r: Rng) => r.weighted([[0, 8], [1, 45], [2, 28], [3, 12], [4, 5], [6, 2]] as const);
const citeText = (refs: Ref[], titles: string[]) =>
  refs.map((x, k) => `「${x.lawName}」 제${x.no}조${x.branch ? `의${x.branch}` : ""}${titles[k] ? ` 【${titles[k]}】` : ""}`).join(" / ");
/** 색인의 요약은 공백을 하나로 접고 600자까지(scripts/index-rulings.ts clip) */
const clip = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 600);

// ── 사건 번호 대장(목록 · 색인 · 본문이 같은 번호를 쓰도록 먼저 정한다) ─────────────

interface TribunalDoc {
  id: string;
  date: string;
  no: string;
}
interface PrecDoc {
  id: string;
  date: string;
  no: string;
  court: string;
  sign: string;
  year: number;
  num: number;
  nts: boolean;
}
interface QaDoc {
  dcm: string;
  cl: string;
  date: string;
  no: string;
  /** 국세법령정보시스템 목록에만 있는 해석(법제처 예규 목록에 없다) */
  qaOnly: boolean;
}
interface NtsDoc {
  id: string;
  /** 같은 문서의 국세법령정보시스템 항목(없으면 -1) */
  qa: number;
  dcm: string;
  date: string;
  no: string;
  agency: string;
}

const REGIONS = [["서", 35], ["중", 25], ["부", 12], ["광", 8], ["대", 7], ["전", 4], ["지", 9]] as const;
const TAX_TAGS = [["양도소득", 20], ["종합소득", 15], ["법인", 15], ["부가", 18], ["상속", 5], ["증여", 6], ["국기", 5], ["취득", 5], ["재산", 2], ["기타", 4], ["원천", 3], ["개별소비", 2]] as const;

let tribunalDocs: TribunalDoc[] | undefined;
function tribunalRegistry(): TribunalDoc[] {
  if (tribunalDocs) return tribunalDocs;
  const r = rng("tribunal-registry");
  const seq = new Map<string, number>();
  const out: TribunalDoc[] = [];
  let id = 10_000;
  for (let i = 0; i < n(REAL.tribunal); i++) {
    id += r.int(1, 4);
    // 2008년 조세심판원 개편 뒤가 더 많다
    const year = r.chance(0.3) ? r.int(1991, 2007) : r.int(2008, 2026);
    const date = randomDate(r, year, year);
    const region = r.weighted(REGIONS);
    const prefix = year < 2008 ? "국심" : "조심";
    const key = `${year}${region}`;
    const num = (seq.get(key) ?? 0) + r.int(1, 3);
    seq.set(key, num);
    out.push({ id: String(id), date, no: `${prefix} ${year}${region}${pad(num, 4)}` });
  }
  return (tribunalDocs = out);
}

const COURTS = [["서울행정법원", 30], ["대법원", 15], ["서울고등법원", 20], ["수원지방법원", 5], ["부산지방법원", 5], ["대구지방법원", 4], ["대전지방법원", 4], ["광주지방법원", 4], ["인천지방법원", 4], ["부산고등법원", 4], ["대구고등법원", 3], ["광주고등법원", 2]] as const;
const signOf = (r: Rng, court: string, year: number) => (court === "대법원" ? (year < 1998 ? "누" : "두") : court.includes("고등") ? "누" : r.chance(0.8) ? "구합" : "구단");

let precDocs: PrecDoc[] | undefined;
function precRegistry(): PrecDoc[] {
  if (precDocs) return precDocs;
  const r = rng("prec-registry");
  const used = new Set<string>();
  const out: PrecDoc[] = [];
  const total = n(REAL.prec);
  const fromNts = n(REAL.precFromNts);
  let id = 150_000;
  for (let i = 0; i < total; i++) {
    id += r.int(1, 5);
    const nts = i < fromNts;
    const court = r.weighted(COURTS);
    const year = nts ? r.int(1998, 2026) : r.chance(0.3) ? r.int(1965, 1997) : r.int(1998, 2026);
    const sign = signOf(r, court, year);
    let num = court === "대법원" ? r.int(1000, 79999) : r.int(100, 19999);
    while (used.has(`${year}${sign}${num}|${court}`)) num++;
    used.add(`${year}${sign}${num}|${court}`);
    out.push({ id: String(id), date: randomDate(r, year, year), no: `${year}${sign}${num}`, court, sign, year, num, nts });
  }
  return (precDocs = out);
}

let precSplit: { nts: PrecDoc[]; court: PrecDoc[] } | undefined;
/** 판례 대장을 출처별로(국세법령정보시스템 출처 · 법원 출처) */
function precGroups(): { nts: PrecDoc[]; court: PrecDoc[] } {
  precSplit ??= { nts: precRegistry().filter((p) => p.nts), court: precRegistry().filter((p) => !p.nts) };
  return precSplit;
}

const OLD_DEPTS = ["소득세과", "재산세과", "법인세과", "부가가치세과", "원천세과", "서면1팀", "서면2팀", "서면3팀", "서면4팀", "징세과", "국조과", "법규과", "부동산거래관리과"];
const OLDER_DEPTS = ["소득46011", "법인46012", "부가46015", "재산01254", "재일46014", "징세46101"];
const NEW_DEPTS = ["법규소득", "법규재산", "법규법인", "법규부가", "법령해석소득", "법령해석재산", "법령해석법인", "법령해석부가", "부동산", "상속증여", "소득", "법인", "원천", "징세", "국조", "기타"];
const MOF_DEPTS = ["소득세제과", "재산세제과", "법인세제과", "부가가치세제과", "조세정책과", "국제조세제도과", "금융세제과"];

function qaNumber(r: Rng, cl: string, date: string, qaOnly: boolean): string {
  const y = Number(date.slice(0, 4));
  if (qaOnly) return `${y < 2008 ? "재정경제부" : "기획재정부"} ${r.pick(MOF_DEPTS)}-${r.int(1, 1800)}`;
  if (cl === "01") return `사전-${y}-${r.pick(NEW_DEPTS.slice(0, 8))}-${pad(r.int(1, 1200), 4)}`;
  if (cl === "03" || cl === "04") return `기준-${y}-${r.pick(NEW_DEPTS.slice(4, 8))}-${pad(r.int(1, 400), 4)}`;
  let no = y >= 2012 ? `서면-${y}-${r.pick(NEW_DEPTS)}-${pad(r.int(1, 6000), 4)}` : y >= 2005 ? `${r.pick(OLD_DEPTS)}-${r.int(1, 5000)}` : `${r.pick(OLDER_DEPTS)}-${r.int(1, 4000)}`;
  // 일부는 옛 번호를 대괄호로 함께 적는다(ntsNoKeys가 둘 다 열쇠로 쓴다)
  if (r.chance(0.08)) no = `${no} [${r.pick(OLD_DEPTS)}-${r.int(1, 3000)}]`;
  return no;
}

let qaDocs: QaDoc[] | undefined;
function qaRegistry(): QaDoc[] {
  if (qaDocs) return qaDocs;
  const r = rng("qa-registry");
  const out: QaDoc[] = [];
  const total = ["01", "02", "03", "04"].reduce((s, cl) => s + n(REAL.taxlaw[cl]), 0);
  const qaOnlyRate = (REAL.qaOnly * SCALE) / total;
  let serial = 10_000;
  for (const cl of ["01", "02", "03", "04"]) {
    const from = cl === "02" ? 1990 : cl === "04" ? 2015 : 2008;
    for (let i = 0; i < n(REAL.taxlaw[cl]); i++) {
      serial += r.int(1, 6);
      const date = randomDate(r, from, 2026, 1.6);
      const qaOnly = r.chance(qaOnlyRate);
      out.push({ dcm: `010000000000${pad(serial, 6)}`, cl, date, no: qaNumber(r, cl, date, qaOnly), qaOnly });
    }
  }
  return (qaDocs = out);
}

let ntsDocs: NtsDoc[] | undefined;
function ntsRegistry(): NtsDoc[] {
  if (ntsDocs) return ntsDocs;
  const r = rng("nts-registry");
  const out: NtsDoc[] = [];
  let id = 100_000;
  const linked = qaRegistry().flatMap((d, k) => (d.qaOnly ? [] : [k]));
  const want = n(REAL.nts);
  const extra = Math.max(0, want - linked.length);
  for (let i = 0; i < linked.length + extra; i++) {
    id += r.int(1, 2);
    if (i < linked.length) {
      const d = qaRegistry()[linked[i]];
      out.push({ id: String(id), qa: linked[i], dcm: d.dcm, date: d.date, no: d.no, agency: r.weighted([["국세청", 95], ["기획재정부", 3], ["재정경제부", 2]] as const) });
    } else {
      // 원문 링크의 문서 ID가 국세법령정보시스템 목록에 없는 예규
      const date = randomDate(r, 1995, 2026);
      out.push({ id: String(id), qa: -1, dcm: `010000000099${pad(i % 1_000_000, 6)}`, date, no: qaNumber(r, "02", date, false), agency: "국세청" });
    }
  }
  return (ntsDocs = out);
}

// ── 사건 문서 내용(목록 · 색인 · 본문이 같은 씨앗에서 같은 글자를 만든다) ───────────

const OUTCOMES = [["기각", 60], ["경정", 13], ["취소", 12], ["각하", 10], ["재조사", 5]] as const;

function tribunalText(d: TribunalDoc) {
  const r = rng("tribunal-title", d.id);
  const outcome = r.weighted(OUTCOMES);
  const tag = r.weighted(TAX_TAGS);
  const title = `${titleOf(r, r.logn(34, 0.35))} 청구주장의 당부${r.chance(0.6) ? `(${outcome})` : ""}`;
  return { title, tag, outcome };
}

function tribunalSummary(d: TribunalDoc, outcome: string, k: number) {
  const r = rng("tribunal-summary", d.id);
  const order = outcome === "기각" ? "심판청구를 기각한다." : outcome === "각하" ? "심판청구를 각하한다." : `${phrase(r, 1, 2)}세무서장이 청구인에게 한 처분은 ${outcome === "재조사" ? "재조사하여 그 결과에 따라 과세표준 및 세액을 경정한다." : "이를 취소한다."}`;
  const gist = prose(r, r.logn(170 * k, 0.6));
  return { order, gist };
}

function precText(p: PrecDoc) {
  const r = rng("prec-title", p.id);
  const tax = r.pick(["양도소득세", "종합소득세", "법인세", "부가가치세", "증여세", "상속세", "취득세", "원천징수", "종합부동산세"]);
  return { title: `${tax}${r.chance(0.3) ? "등" : ""}${r.pick(["부과처분취소", "경정거부처분취소", "부과처분무효확인", "환급청구"])}` };
}

function qaText(q: QaDoc, k: number) {
  const r = rng("qa-text", q.dcm);
  const title = titleOf(r, r.logn(32, 0.4));
  const mean = { "01": 330, "02": 260, "03": 380, "04": 300 }[q.cl] ?? 280;
  const gist = prose(r, r.logn(mean * k, 0.55));
  const tlaw = r.weighted([["양도소득세", 22], ["종합소득세", 14], ["법인세", 16], ["부가가치세", 18], ["상속증여세", 12], ["원천세", 6], ["국세기본", 4], ["조세특례", 5], ["국제조세", 3]] as const);
  return { title, gist, tlaw };
}

// ── 사건 목록(재결례 · 판례 · 헌재 · 해석례) ─────────────────────────

function genCases(laws: LawPlan[]): void {
  for (const d of ["ttSpecialDecc", "prec", "detc", "expc"]) rmSync(path.join(OUT, d), { recursive: true, force: true });
  const k = summaryFactor(laws);
  // 재결례 — 목록은 최신이 위(받은 순서)
  const tt = tribunalRegistry();
  const ttIndex = new Jsonl(path.join(OUT, "ttSpecialDecc", "index.jsonl"));
  for (let i = tt.length - 1; i >= 0; i--) {
    const d = tt[i];
    const { title, tag, outcome } = tribunalText(d);
    const r = rng("tribunal-item", d.id);
    ttIndex.write({
      id: d.id,
      date: dotted(d.date),
      title,
      item: {
        특별행정심판재결례일련번호: d.id,
        사건명: title,
        청구번호: d.no,
        처분일자: dotted(fromDay(dayNumber(d.date) - r.int(120, 900))),
        의결일자: dotted(d.date),
        처분청: `${phrase(r, 1, 1)}세무서장`,
        재결청: "조세심판원",
        재결구분명: outcome,
        재결구분코드: String(r.int(1, 9)),
        세목: tag,
        특별행정심판재결례상세링크: `/DRF/lawService.do?OC=&target=ttSpecialDecc&ID=${d.id}&type=HTML&mobileYn=`,
      },
    });
  }
  ttIndex.close();
  // 본문: 최신 몇천 건만(실제는 141,071건 전부) — 색인은 본문 없이 같은 씨앗으로 만든다
  let ttBodies = 0;
  for (let i = tt.length - 1; i >= 0 && ttBodies < n(REAL.tribunalBodies); i--) {
    const d = tt[i];
    if (!indexedTribunal(i)) continue;
    const { title, tag, outcome } = tribunalText(d);
    const { order, gist } = tribunalSummary(d, outcome, k);
    const { refs, titles } = makeRefs(rng("tribunal-refs", d.id), laws, refCount(rng("tribunal-refcount", d.id)), false);
    const r = rng("tribunal-body", d.id);
    writeGz(bodyFile("ttSpecialDecc", d.id), {
      SpecialDeccService: {
        특별행정심판재결례일련번호: d.id,
        사건명: title,
        청구번호: d.no,
        의결일자: d.date,
        처분청: `${phrase(r, 1, 1)}세무서장`,
        재결청: "조세심판원",
        재결구분명: outcome,
        세목: tag,
        주문: order,
        재결요지: gist,
        청구취지: prose(r, r.int(150, 500)),
        이유: Array.from({ length: r.int(6, 20) }, () => prose(r, r.int(200, 900))).join("<br/>"),
        관련법령: citeText(refs, titles),
        참조결정: r.chance(0.4) ? `조심 ${r.int(2010, 2025)}서${pad(r.int(1, 5000), 4)}` : "",
        따른결정: "",
      },
    });
    ttBodies++;
  }
  report.ttSpecialDecc = { list: tt.length, bodies: ttBodies, indexMB: Math.round(ttIndex.bytes / MB) };

  // 판례 — 국세법령정보시스템 출처(본문 없음)와 법원 출처
  const precs = precRegistry();
  const precIndex = new Jsonl(path.join(OUT, "prec", "index.jsonl"));
  for (const p of precs) {
    const { title } = precText(p);
    precIndex.write({
      id: p.id,
      date: dotted(p.date),
      title,
      item: {
        판례일련번호: p.id,
        사건명: title,
        사건번호: p.no,
        선고일자: dotted(p.date),
        법원명: p.nts ? "" : p.court,
        법원종류코드: p.court === "대법원" ? "400201" : "400202",
        사건종류명: "세무",
        사건종류코드: "400107",
        판결유형: "판결",
        선고: "선고",
        데이터출처명: p.nts ? "국세법령정보시스템" : "대법원",
        판례상세링크: `/DRF/lawService.do?OC=&target=prec&ID=${p.id}&type=HTML&mobileYn=`,
      },
    });
  }
  precIndex.close();
  let precBodies = 0;
  for (const p of precs) {
    if (p.nts || precBodies >= n(REAL.precBodies)) continue;
    const { title } = precText(p);
    const s = precSummary(p, k);
    const { refs, titles } = makeRefs(rng("prec-refs", p.id), laws, refCount(rng("prec-refcount", p.id)) + 1, true);
    const r = rng("prec-body", p.id);
    writeGz(bodyFile("prec", p.id), {
      PrecService: {
        판례정보일련번호: p.id,
        사건명: title,
        사건번호: p.no,
        선고일자: p.date,
        선고: "선고",
        법원명: p.court,
        사건종류명: "세무",
        판결유형: "판결",
        판시사항: s.holding,
        판결요지: s.gist,
        참조조문: citeText(refs, titles).replaceAll("「", "").replaceAll("」", ""),
        참조판례: r.chance(0.5) ? `대법원 ${spaced(randomDate(r, 1990, 2024))} 선고 ${r.int(1990, 2024)}두${r.int(1000, 30000)} 판결` : "",
        판례내용: Array.from({ length: r.int(8, 30) }, () => prose(r, r.int(200, 900))).join("<br/>"),
      },
    });
    precBodies++;
  }
  report.prec = { list: precs.length, fromNts: precs.filter((p) => p.nts).length, bodies: precBodies, indexMB: Math.round(precIndex.bytes / MB) };

  // 헌재 결정례 · 법제처 해석례 — 목록 · 본문 전부(작다)
  const detc = new Jsonl(path.join(OUT, "detc", "index.jsonl"));
  for (const d of detcDocs()) {
    const r = rng("detc-body", d.id);
    detc.write({ id: d.id, date: d.date === "0" ? "0" : dotted(d.date), title: d.title, item: { 헌재결정례일련번호: d.id, 사건번호: d.no, 사건명: d.title, 종국일자: d.date === "0" ? "0" : dotted(d.date), 헌재결정례상세링크: `/DRF/lawService.do?OC=&target=detc&ID=${d.id}&type=HTML` } });
    writeGz(bodyFile("detc", d.id), {
      DetcService: {
        헌재결정례일련번호: d.id,
        사건번호: d.no,
        사건명: d.title,
        종국일자: d.date,
        사건종류명: d.kind,
        판시사항: d.holding,
        결정요지: d.gist,
        심판대상조문: d.cite,
        참조조문: "",
        참조판례: "",
        전문: Array.from({ length: r.int(6, 24) }, () => prose(r, r.int(200, 800))).join("<br/>"),
      },
    });
  }
  detc.close();
  const expc = new Jsonl(path.join(OUT, "expc", "index.jsonl"));
  for (const e of expcDocs()) {
    const r = rng("expc-body", e.id);
    expc.write({ id: e.id, date: e.date ? dotted(e.date) : "", title: e.title, item: { 법령해석례일련번호: e.id, 안건명: e.title, 안건번호: e.no, 질의기관명: e.asker, 질의기관코드: "1741000", 회신기관명: "법제처", 회신기관코드: "1170000", 회신일자: e.date ? dotted(e.date) : "", 법령해석례상세링크: `/DRF/lawService.do?OC=&target=expc&ID=${e.id}&type=HTML` } });
    writeGz(bodyFile("expc", e.id), { ExpcService: { 법령해석례일련번호: e.id, 안건명: e.title, 안건번호: e.no, 해석일자: e.date, 해석기관명: "법제처", 질의기관명: e.asker, 질의요지: e.question, 회답: e.answer, 이유: Array.from({ length: r.int(3, 10) }, () => prose(r, r.int(200, 700))).join("<br/>") } });
  }
  expc.close();
  report.detc = { list: detcDocs().length, bodies: detcDocs().length };
  report.expc = { list: expcDocs().length, bodies: expcDocs().length };
}

/** 색인에 들어간 재결례인가(본문을 못 받은 몇 건은 빠진다) */
const indexedTribunal = (i: number) => i % Math.max(1, Math.floor(REAL.tribunal / REAL.tribunalUnindexed)) !== 7;

function precSummary(p: PrecDoc, k: number) {
  const r = rng("prec-summary", p.id);
  return { holding: `[1] ${prose(r, r.logn(160 * k, 0.5))}`, gist: `[1] ${prose(r, r.logn(420 * k, 0.6))}` };
}

interface DetcDoc {
  id: string;
  date: string;
  no: string;
  title: string;
  kind: string;
  holding: string;
  gist: string;
  cite: string;
}
let detcList: DetcDoc[] | undefined;
function detcDocs(): DetcDoc[] {
  if (detcList) return detcList;
  const r = rng("detc-registry");
  const out: DetcDoc[] = [];
  let id = 2000;
  for (let i = 0; i < n(REAL.detc); i++) {
    id += r.int(1, 30);
    const year = r.int(1989, 2026);
    const sign = r.weighted([["헌바", 70], ["헌가", 15], ["헌마", 15]] as const);
    const law = r.pick(["소득세법", "법인세법", "상속세 및 증여세법", "지방세법", "국세기본법", "조세특례제한법", "부가가치세법", "종합부동산세법"]);
    const empty = r.chance(0.07); // 판시사항 · 결정요지가 없는 결정(각하 등)
    out.push({
      id: String(id),
      // 종국일자가 "0"인 결정이 있다(원천에 없음)
      date: r.chance(0.09) ? "0" : randomDate(r, year, year),
      no: `${pad(year % 100, 2)}${sign}${r.int(1, 999)}`,
      title: `구 ${law} 제${r.int(1, 120)}조 제${r.int(1, 5)}항 위헌${sign === "헌바" ? "소원" : "제청"}`,
      kind: sign,
      holding: empty ? "" : prose(r, r.logn(200, 0.5)),
      gist: empty ? "" : prose(r, r.logn(500, 0.5)),
      cite: `구 ${law}(${spaced(randomDate(r, 1990, 2023))} 법률 제${r.int(4000, 19999)}호로 개정되기 전의 것) 제${r.int(1, 120)}조 제${r.int(1, 5)}항`,
    });
  }
  return (detcList = out);
}

interface ExpcDoc {
  id: string;
  date: string;
  no: string;
  title: string;
  asker: string;
  question: string;
  answer: string;
}
let expcList: ExpcDoc[] | undefined;
function expcDocs(): ExpcDoc[] {
  if (expcList) return expcList;
  const r = rng("expc-registry");
  const out: ExpcDoc[] = [];
  let id = 300_000;
  for (let i = 0; i < n(REAL.expc); i++) {
    id += r.int(1, 40);
    const law = r.pick(["지방세특례제한법", "지방세법", "조세특례제한법", "지방세기본법", "국세기본법"]);
    const art = `제${r.int(1, 180)}조`;
    const asker = r.weighted([["민원인", 78], ["행정안전부", 41], ["기획재정부", 12]] as const);
    out.push({
      id: String(id),
      date: r.chance(0.04) ? "" : randomDate(r, 2005, 2026),
      no: `${pad(r.int(5, 26), 2)}-${pad(r.int(1, 999), 4)}`,
      title: `${asker} - 「${law}」 ${art}에 따른 ${titleOf(r, 25)}(「${law}」 ${art} 등 관련)`,
      asker,
      question: prose(r, r.logn(300, 0.5)),
      answer: prose(r, r.logn(250, 0.5)),
    });
  }
  return (expcList = out);
}

// ── 국세청 예규(법제처 목록) · 요지 색인 · 본문 ──────────────────────

function genNts(): void {
  rmSync(path.join(OUT, "ntsCgmExpc"), { recursive: true, force: true });
  const docs = ntsRegistry();
  const qas = qaRegistry();
  const k = gistFactor();
  const list = new Jsonl(path.join(OUT, "ntsCgmExpc", "index.jsonl"));
  for (let i = docs.length - 1; i >= 0; i--) {
    const d = docs[i];
    const title = d.qa >= 0 ? qaText(qas[d.qa], k).title : titleOf(rng("nts-title", d.id), 40);
    list.write({
      id: d.id,
      date: dotted(d.date),
      title,
      item: {
        법령해석일련번호: d.id,
        안건명: title,
        안건번호: d.no,
        해석일자: dotted(d.date),
        해석기관코드: d.agency === "국세청" ? "1210000" : "1051000",
        해석기관명: d.agency,
        데이터기준일시: "20260929",
        법령해석상세링크: `https://taxlaw.nts.go.kr/qt/USEQTA002P.do?ntstDcmId=${d.dcm}`,
      },
    });
  }
  list.close();
  // 받아 둔 예규 본문: 최신부터 NTS_GISTS건(서버가 켜져 있는 동안 국세법령정보시스템에서 한 건씩 채운다 — documents.ts ntsFillCandidates)
  const gists = new Jsonl(path.join(OUT, "ntsCgmExpc", "gist.jsonl"));
  const recent = docs.map((d, i) => i).sort((a, b) => docs[b].date.localeCompare(docs[a].date));
  const want = Math.min(docs.length, Math.round(NTS_GISTS_WANTED * Math.min(1, SCALE)));
  for (const i of recent.slice(0, want)) {
    const d = docs[i];
    const t = d.qa >= 0 ? qaText(qas[d.qa], k) : { title: "", gist: prose(rng("nts-gist", d.id), 250), tlaw: "" };
    const r = rng("nts-body", d.id);
    const laws = Array.from({ length: r.int(0, 3) }, () => `${r.pick(["소득세법", "법인세법", "부가가치세법", "상속세 및 증여세법", "조세특례제한법"])} 제${r.int(1, 150)}조`);
    writeGz(bodyFile("ntsCgmExpc", d.id), {
      status: "SUCCESS",
      data: {
        ASIQTB002PR01: {
          dcmDVO: { ntstDcmDscmCntn: d.no, ntstDcmTtl: t.title, ntstDcmRgtDt: d.date, ntstDcmGistCntn: t.gist, ntstDcmCntn: prose(r, r.int(100, 600)) },
          dcmHwpEditorDVOList: [{ dcmFleTy: "html", dcmFleByte: `<p>${Array.from({ length: r.int(4, 12) }, () => prose(r, r.int(150, 500))).join("</p><p>")}</p>` }],
          dcmRltnStttList: laws.map((x) => ({ ntstTextNm: x })),
        },
      },
    });
    gists.write({ id: d.id, gist: t.gist });
  }
  gists.close();
  report.ntsCgmExpc = { list: docs.length, linkedToTaxlaw: docs.filter((d) => d.qa >= 0).length, gists: gists.lines, bodies: gists.lines, indexMB: Math.round(list.bytes / MB) };
}

// ── 국세법령정보시스템 목록(taxlaw/list) ────────────────────────────

/** 판례(09) · 심사례(05~07) 항목 */
interface TaxlawLine {
  id: string;
  cl: string;
  no: string;
  title: string;
  gist: string;
  date: string;
  tlaw: string;
  result: string;
  yr: string;
}

function caseLine(cl: string, i: number, k: number): TaxlawLine {
  const r = rng("taxlaw-case", cl, i);
  const id = `${cl === "09" ? "2000000000" : "0000000000"}${cl}${pad(10_000 + i * 3 + r.int(0, 2), 6)}`;
  if (cl === "09") {
    // 법제처 판례와 같은 사건(번호 · 법원 · 선고일이 같다) 또는 국세법령정보시스템에만 있는 사건
    const { nts, court } = precGroups();
    const a = n(REAL.prec09Nts, 0);
    const b = n(REAL.prec09Court, 0);
    let p: PrecDoc | undefined = i < a ? nts[i % nts.length] : i < a + b ? court[(i - a) % court.length] : undefined;
    let date: string;
    let no: string;
    if (p) {
      date = r.chance(0.9) ? p.date : fromDay(dayNumber(p.date) + r.int(1, 40));
      no = `${p.court}-${p.year}-${p.sign}-${p.num}`;
    } else {
      const c = r.weighted(COURTS);
      const year = r.int(2005, 2026);
      p = undefined;
      date = randomDate(r, year, year);
      no = `${c}-${year}-${signOf(r, c, year)}-${90_000 + i}`;
    }
    const tl = r.weighted([["양도소득세", 22], ["종합소득세", 16], ["법인세", 18], ["부가가치세", 18], ["상속증여세", 12], ["국세기본", 6], ["국세징수", 4], ["조세특례", 4]] as const);
    return { id, cl, no, title: titleOf(r, r.logn(38, 0.4)), gist: prose(r, r.logn(430 * k, 0.6)), date, tlaw: tl, result: r.weighted([["국승", 70], ["국패", 15], ["일부국패", 8], ["취하", 4], ["각하", 3]] as const), yr: date.slice(0, 4) };
  }
  const date = randomDate(r, cl === "07" ? 1996 : 2000, 2026, 1.4);
  const y = date.slice(0, 4);
  const [tl, tlaw] = r.weighted([[["양도", "양도소득세"], 25], [["소득", "종합소득세"], 15], [["법인", "법인세"], 12], [["부가", "부가가치세"], 18], [["상속", "상속세"], 6], [["증여", "증여세"], 9], [["국기", "국세기본"], 6], [["기타", "기타"], 9]] as const);
  const no =
    cl === "07"
      ? `심사-${tl}-${y}-${pad(r.int(1, 900), 4)}`
      : cl === "06"
        ? `이의-${y}-${r.pick(["서울청", "중부청", "부산청", "대전청", "광주청", "대구청", "인천청"])}-${pad(r.int(1, 300), 4)}`
        : `적부-국세청-${y}-${pad(r.int(1, 200), 4)}`;
  const result = cl === "05" ? r.weighted([["불채택", 70], ["채택", 20], ["일부채택", 10]] as const) : r.weighted([["기각", 65], ["인용", 12], ["일부인용", 8], ["각하", 10], ["취하", 5]] as const);
  return { id, cl, no, title: titleOf(r, r.logn(40, 0.4)), gist: prose(r, r.logn(380 * k, 0.6)), date, tlaw, result, yr: y };
}

function qaLine(q: QaDoc, k: number): TaxlawLine {
  const t = qaText(q, k);
  return { id: q.dcm, cl: q.cl, no: q.no, title: t.title, gist: t.gist, date: q.date, tlaw: t.tlaw, result: "", yr: q.date.slice(0, 4) };
}

/** 요지 길이 배율 — 목록 전체가 실제 크기(약 250MB)가 되게 표본으로 맞춘다 */
let gistK: number | undefined;
function gistFactor(): number {
  if (gistK !== undefined) return gistK;
  const qas = qaRegistry();
  const kinds = ["05", "06", "07", "09"];
  const sampleBytes = (k: number) => {
    let b = 0;
    let lines = 0;
    for (let i = 0; i < qas.length; i += 97) {
      b += Buffer.byteLength(JSON.stringify(qaLine(qas[i], k))) + 1;
      lines++;
    }
    const qaBytes = (b / lines) * qas.length;
    let caseBytes = 0;
    for (const cl of kinds) {
      let cb = 0;
      let cl2 = 0;
      const total = n(REAL.taxlaw[cl]);
      for (let i = 0; i < total; i += Math.max(1, Math.floor(total / 400))) {
        cb += Buffer.byteLength(JSON.stringify(caseLine(cl, i, k))) + 1;
        cl2++;
      }
      caseBytes += (cb / cl2) * total;
    }
    return qaBytes + caseBytes;
  };
  gistK = solveFactor(sampleBytes, REAL.taxlawBytes * SCALE);
  return gistK;
}

/** f(k)가 목표가 되는 배율 k(f는 k에 거의 직선 — 할선법 몇 번) */
function solveFactor(f: (k: number) => number, target: number): number {
  let k0 = 1;
  let k1 = 2;
  let f0 = f(k0);
  let f1 = f(k1);
  for (let step = 0; step < 4 && Math.abs(f1 - target) / target > 0.01; step++) {
    const k2 = clamp(k1 + ((target - f1) * (k1 - k0)) / (f1 - f0), 0.05, 20);
    [k0, f0] = [k1, f1];
    k1 = k2;
    f1 = f(k1);
  }
  return k1;
}

function genTaxlaw(): void {
  const dir = path.join(OUT, "taxlaw", "list");
  rmSync(dir, { recursive: true, force: true });
  const k = gistFactor();
  const qas = qaRegistry();
  let bytes = 0;
  const counts: Record<string, number> = {};
  for (const cl of Object.keys(REAL.taxlaw)) {
    const out = new Jsonl(path.join(dir, `${cl}.jsonl`));
    if (Number(cl) <= 4) {
      // 받은 순서(최신 쪽이 위)
      for (let i = qas.length - 1; i >= 0; i--) if (qas[i].cl === cl) out.write(qaLine(qas[i], k));
    } else for (let i = n(REAL.taxlaw[cl]) - 1; i >= 0; i--) out.write(caseLine(cl, i, k));
    out.close();
    counts[cl] = out.lines;
    bytes += out.bytes;
  }
  report.taxlaw = { ...counts, total: Object.values(counts).reduce((a, b) => a + b, 0), gistFactor: k.toFixed(2), MB: Math.round(bytes / MB) };
}

// ── 조문 참조 색인(index/rulings.jsonl · rulings-nts.jsonl) ────────────

interface RulingLine {
  src: string;
  id: string;
  date: string;
  title: string;
  caseNo: string;
  tag: string;
  summary: string;
  refs: Ref[];
}

function tribunalEntry(laws: LawPlan[], d: TribunalDoc, k: number): RulingLine {
  const { title, tag, outcome } = tribunalText(d);
  const { order, gist } = tribunalSummary(d, outcome, k);
  const { refs } = makeRefs(rng("tribunal-refs", d.id), laws, refCount(rng("tribunal-refcount", d.id)), false);
  return { src: "ttSpecialDecc", id: d.id, date: d.date, title: clip(title), caseNo: d.no, tag, summary: clip(`${order} — ${gist}`), refs };
}

function precEntry(laws: LawPlan[], p: PrecDoc, k: number): RulingLine {
  const s = precSummary(p, k);
  const { refs } = makeRefs(rng("prec-refs", p.id), laws, refCount(rng("prec-refcount", p.id)) + 1, true);
  return { src: "prec", id: p.id, date: p.date, title: clip(precText(p).title), caseNo: p.no, tag: p.court, summary: clip(`${s.holding} — ${s.gist}`), refs };
}

/** 요약 길이 배율 — 색인 전체가 실제 크기(약 139MB)가 되게 */
let summaryK: number | undefined;
function summaryFactor(laws: LawPlan[]): number {
  if (summaryK !== undefined) return summaryK;
  const tt = tribunalRegistry();
  const court = precRegistry().filter((p) => !p.nts);
  const f = (k: number) => {
    let a = 0;
    let na = 0;
    for (let i = 0; i < tt.length; i += 211) {
      a += Buffer.byteLength(JSON.stringify(tribunalEntry(laws, tt[i], k))) + 1;
      na++;
    }
    let b = 0;
    let nb = 0;
    for (let i = 0; i < court.length; i += 23) {
      b += Buffer.byteLength(JSON.stringify(precEntry(laws, court[i], k))) + 1;
      nb++;
    }
    // 헌재 · 해석례(1,300건)는 배율과 상관없이 약 1.5KB
    return (a / na) * tt.length + (b / nb) * court.length + (n(REAL.detc) + n(REAL.expc)) * 1500;
  };
  summaryK = solveFactor(f, REAL.rulingsBytes * SCALE);
  return summaryK;
}

function genIndex(laws: LawPlan[]): void {
  const dir = path.join(OUT, "index");
  rmSync(dir, { recursive: true, force: true });
  const k = summaryFactor(laws);
  const tt = tribunalRegistry();
  const court = precRegistry().filter((p) => !p.nts);
  const entries = tt.filter((_, i) => indexedTribunal(i)).length + court.length + expcDocs().length + detcDocs().length;
  const indexedAt = `${SNAPSHOT.slice(0, 4)}-${SNAPSHOT.slice(4, 6)}-${SNAPSHOT.slice(6)}T20:40:00.000Z`;
  const out = new Jsonl(path.join(dir, "rulings.jsonl"));
  out.write({ meta: { indexedAt, entries } });
  let refs = 0;
  const put = (e: RulingLine) => {
    refs += e.refs.length;
    out.write(e);
  };
  tt.forEach((d, i) => indexedTribunal(i) && put(tribunalEntry(laws, d, k)));
  for (const p of court) put(precEntry(laws, p, k));
  for (const e of expcDocs()) {
    const { refs: rr } = makeRefs(rng("expc-refs", e.id), laws, 1, false);
    put({ src: "expc", id: e.id, date: e.date, title: clip(e.title), caseNo: e.no, tag: e.asker, summary: clip(`${e.question} — ${e.answer}`), refs: rr });
  }
  for (const d of detcDocs()) {
    const { refs: rr } = makeRefs(rng("detc-refs", d.id), laws, refCount(rng("detc-refcount", d.id)), true);
    put({ src: "detc", id: d.id, date: d.date === "0" ? "" : d.date, title: clip(d.title), caseNo: d.no, tag: d.kind, summary: clip([d.holding, d.gist].filter(Boolean).join(" — ")), refs: rr });
  }
  out.close();

  // 예규 → 조문 색인: 조문 표기를 하나라도 맞춘 예규만(실제 22,582건 / 목록 138,893건)
  const nts = ntsRegistry();
  const qas = qaRegistry();
  const gk = gistFactor();
  const scanned = nts.length + qas.filter((q) => q.qaOnly).length;
  const rate = (REAL.ntsIndexed * SCALE) / scanned;
  const picked: { ref: string; id: string; q?: QaDoc; d?: NtsDoc }[] = [];
  for (const d of nts) if (rng("nts-indexed", d.id).chance(rate)) picked.push({ ref: `ntsCgmExpc:${d.id}`, id: d.id, d, ...(d.qa >= 0 && { q: qas[d.qa] }) });
  for (const q of qas) if (q.qaOnly && rng("nts-indexed", q.dcm).chance(rate)) picked.push({ ref: `ntsQa:${q.dcm}`, id: `qa:${q.dcm}`, q });
  const ntsOut = new Jsonl(path.join(dir, "rulings-nts.jsonl"));
  ntsOut.write({ meta: { indexedAt, entries: picked.length, scanned } });
  for (const x of picked) {
    const t = x.q ? qaText(x.q, gk) : { title: titleOf(rng("nts-title", x.id), 40), gist: "", tlaw: "" };
    const { refs: rr } = makeRefs(rng("nts-refs", x.id), laws, Math.max(1, refCount(rng("nts-refcount", x.id))), false);
    ntsOut.write({
      src: "ntsCgmExpc",
      id: x.id,
      date: x.d?.date ?? x.q!.date,
      title: clip(t.title),
      caseNo: x.d?.no ?? x.q!.no,
      tag: t.tlaw || x.d?.agency || "",
      summary: clip(t.gist),
      ref: x.ref,
      refs: rr,
    });
  }
  ntsOut.close();
  report.index = { rulings: entries, refsPerEntry: (refs / entries).toFixed(2), summaryFactor: k.toFixed(2), rulingsMB: Math.round(out.bytes / MB), rulingsNts: picked.length, rulingsNtsMB: Math.round(ntsOut.bytes / MB) };
}

// ── 행정규칙(admrul) ──────────────────────────────────────────────

function genAdmrul(): void {
  const dir = path.join(OUT, "admrul");
  rmSync(dir, { recursive: true, force: true });
  const r = rng("admrul-registry");
  const rules = n(REAL.admrulRules);
  const totalVersions = n(REAL.admrulVersions);
  const currentRate = REAL.admrulCurrent / REAL.admrulRules;
  // 현행본 조문 글자(합계 약 2백만 자)
  const meanCurrent = REAL.admrulCurrentChars / REAL.admrulCurrent;
  const list = new Jsonl(path.join(dir, "index.jsonl"));
  let versions = 0;
  let current = 0;
  let currentChars = 0;
  let serialOld = 1000;
  let serialNew = 2_100_000_200_000;
  for (let i = 0; i < rules; i++) {
    const remainingRules = rules - i;
    const count = i === rules - 1 ? Math.max(1, totalVersions - versions) : clamp(Math.round(r.logn((totalVersions - versions) / remainingRules, 0.8)), 1, 40);
    const ruleId = String(30_000 + i * 113 + r.int(0, 100));
    const org = r.weighted([["국세청", 85], ["재정경제부", 4], ["행정안전부", 5], ["대법원", 3], ["국토교통부", 1], ["보건복지부", 2]] as const);
    const kind = org === "대법원" ? "예규" : r.weighted([["고시", 45], ["훈령", 40], ["예규", 10], ["공고", 5]] as const);
    const baseName = `${phrase(r, 1, 3)} ${r.pick(["사무처리규정", "고시", "업무처리 지침", "운영규정", "기준", "관리규정"])}`;
    const isCurrent = r.chance(currentRate);
    const abolished = !isCurrent && r.chance(0.35);
    const dates = Array.from({ length: count }, () => randomDate(r, 1995, 2026, 1.3)).sort();
    for (let v = 0; v < count; v++) {
      const last = v === count - 1;
      const serial = dates[v] >= "20100101" ? String((serialNew += r.int(1, 5000))) : String((serialOld += r.int(1, 50)));
      const revision = v === 0 ? r.pick(["제정", "전부개정"]) : last && abolished ? r.pick(["폐지", "타법폐지"]) : r.weighted([["일부개정", 75], ["전부개정", 10], ["폐지제정", 10], ["타법개정", 5]] as const);
      const status = last && isCurrent ? "현행" : "연혁";
      const effective = org === "대법원" && r.chance(0.3) ? "99991231" : dates[v];
      const name = v < count - 2 && r.chance(0.2) ? `${baseName.split(" ")[0]} ${r.pick(["규정", "고시"])}` : baseName;
      list.write({
        id: serial,
        date: effective,
        title: name,
        item: {
          행정규칙일련번호: serial,
          행정규칙명: name,
          행정규칙종류: kind,
          발령일자: dates[v],
          발령번호: String(r.int(1, 1500)),
          소관부처명: org,
          현행연혁구분: status,
          제개정구분명: revision,
          시행일자: effective,
          행정규칙ID: ruleId,
          행정규칙상세링크: `/DRF/lawService.do?OC=&target=admrul&ID=${serial}&type=HTML`,
        },
      });
      // 본문(모든 버전 — 실제처럼). 현행본 조문은 서버가 시작할 때 읽는다(admrul.ts currentText)
      const br = rng("admrul-body", serial);
      const want = revision.includes("폐지") ? br.int(50, 300) : br.logn(meanCurrent * (status === "현행" ? 1 : 0.8), 1.0);
      const articles: string[] = [];
      let len = 0;
      for (let a = 1; len < want; a++) {
        const line = a % 9 === 1 ? `제${Math.ceil(a / 9)}장 ${phrase(br, 1, 3)}` : `제${a}조(${phrase(br, 1, 3)}) ${prose(br, br.int(80, 600))}`;
        articles.push(line);
        len += line.length;
      }
      if (status === "현행") {
        current++;
        currentChars += len;
      }
      writeGz(bodyFile("admrul", serial), {
        AdmRulService: {
          행정규칙기본정보: { 행정규칙일련번호: serial, 행정규칙명: name, 행정규칙종류: kind, 발령일자: dates[v], 발령번호: "1", 소관부처명: org, 소관부처코드: org === "국세청" ? "1210000" : "1053000", 현행여부: status === "현행" ? "Y" : "N", 시행일자: effective, 행정규칙ID: ruleId, 제개정구분명: revision },
          조문내용: articles,
          부칙: { 부칙공포일자: dates[v], 부칙공포번호: "1", 부칙내용: [`부 칙`, `이 ${kind}는 ${spaced(dates[v])}부터 시행한다.`, prose(br, br.int(0, 300))] },
          ...(br.chance(0.15) && { 별표: { 별표단위: Array.from({ length: br.int(1, 4) }, (_, k2) => ({ 별표번호: pad(k2 + 1, 4), 별표구분: "별표", 별표제목: phrase(br, 2, 4), 별표내용: [tableLines(br, br.logn(3000, 0.8))] })) } }),
          제개정이유: { 제개정이유내용: [[prose(br, br.int(100, 800))]] },
          첨부파일: { 첨부파일명: [`${name}.hwp`], 첨부파일링크: [`/LSW/flDownload.do?flSeq=${hash(serial) % 100_000_000}`] },
        },
      });
      versions++;
    }
  }
  list.close();
  report.admrul = { rules, versions, current, currentChars };
}

// ── 국세 기본통칙(taxlaw/bsc) ──────────────────────────────────────

/** [법령, 통칙 ID, 최신 판 항목 수] */
const BSC_LAWS: [string, string, number][] = [
  ["국세기본법", "100000000000001586", 200],
  ["국세징수법", "100000000000001585", 150],
  ["소득세법", "100000000000001565", 450],
  ["법인세법", "100000000000001563", 400],
  ["부가가치세법", "100000000000001571", 260],
  ["상속세 및 증여세법", "100000000000001561", 160],
  ["종합부동산세법", "100000000000009873", 30],
  ["조세특례제한법", "100000000000001584", 150],
  ["국제조세조정에 관한 법률", "100000000000000603", 80],
  ["개별소비세법", "100000000000001570", 60],
  ["주세법", "100000000000001566", 40],
  ["인지세법", "100000000000001568", 25],
  ["증권거래세법", "100000000000000621", 20],
  ["교육세법", "100000000000001555", 15],
  ["농어촌특별세법", "100000000000001520", 20],
];

function genBsc(): void {
  const dir = path.join(OUT, "taxlaw", "bsc");
  rmSync(dir, { recursive: true, force: true });
  const r = rng("bsc");
  // 판 수: 합계 97개(법령마다 3~12개)
  const years = BSC_LAWS.map(() => r.int(3, 9));
  let extra = REAL.bscEditions - years.reduce((a, b) => a + b, 0);
  for (let i = 0; extra !== 0; i = (i + 1) % years.length) {
    const d = extra > 0 ? 1 : -1;
    if (years[i] + d >= 2 && years[i] + d <= 12) {
      years[i] += d;
      extra -= d;
    }
  }
  const laws: { ntstBscId: string; name: string; years: string[] }[] = [];
  let bytes = 0;
  let editions = 0;
  BSC_LAWS.forEach(([name, id, items], li) => {
    let y = 2026;
    const ys = Array.from({ length: years[li] }, () => String((y -= r.int(1, 2))));
    laws.push({ ntstBscId: id, name, years: ys });
    ys.forEach((year, yi) => {
      const er = rng("bsc-edition", id, year);
      const count = Math.max(1, Math.round(items * (1 - yi * 0.04) * SCALE));
      const list: Record<string, string>[] = [];
      let article = 1;
      for (let k = 0; k < count; k++) {
        if (k % 12 === 0) list.push({ ntstTextNm: `제${Math.ceil((k + 1) / 12)}장 ${phrase(er, 1, 3)}`, lawClCd: "3", ntstTextCntn: "" });
        if (er.chance(0.4)) article += er.int(1, 3);
        const decree = er.chance(0.5) ? `${article + er.int(0, 60)}` : "0";
        const no = `${article}${er.chance(0.1) ? `의${er.int(2, 3)}` : ""}-${decree}…${er.int(1, 9)}`;
        const deleted = er.chance(0.04);
        list.push({
          ntstTextNm: `${no} 【 ${phrase(er, 1, 4)} 】`,
          lawClCd: "5",
          ntstTextCntn: deleted ? `<p>&lt;삭제 ${spaced(`${year}0315`)}&gt;</p>` : `<p>${Array.from({ length: er.int(1, 4) }, (_, p) => `${CIRCLED(p + 1)} ${prose(er, er.logn(110, 0.5))}`).join("</p><p>")}</p>`,
        });
      }
      const data = { status: "SUCCESS", data: { ASISTD001MR02: { bscExrDVOList: list, bscExrDVOArList: [{ ntstTextNm: "부칙", ntstTextCntn: `<p>이 통칙은 ${year}년 3월 15일부터 시행한다.</p>` }] } } };
      bytes += writeGz(path.join(dir, id, `${year}.json.gz`), data);
      editions++;
    });
  });
  writeFileSync(path.join(dir, "laws.json"), JSON.stringify({ fetchedAt: `${SNAPSHOT.slice(0, 4)}-${SNAPSHOT.slice(4, 6)}-${SNAPSHOT.slice(6)}T21:00:00.000Z`, laws }, null, 2) + "\n");
  report.bsc = { laws: laws.length, editions, gzMB: (bytes / MB).toFixed(1) };
}

// ── 세법집행기준(taxlaw/exe) ──────────────────────────────────────

/** 책별 항목 수(비율 — 합계를 3,529에 맞춘다) */
const EXE_WEIGHTS: Record<string, number> = {
  "국세기본법 집행기준": 250,
  "국세징수법 집행기준": 150,
  "법인세 집행기준": 600,
  "국제조세 집행기준": 240,
  "종합소득세 집행기준": 550,
  "양도소득세 집행기준": 300,
  "종합부동산세 집행기준": 60,
  "상속증여세 집행기준": 400,
  "개별소비세 집행기준": 80,
  "인지세 집행기준": 30,
  "주세 집행기준": 60,
  "주류면허법 집행기준": 47,
  "증권거래세 집행기준": 30,
  "부가가치세 집행기준": 500,
  "조세특례제한법 집행기준": 230,
};

function genExe(): void {
  const root = path.join(OUT, "taxlaw", "exe");
  rmSync(root, { recursive: true, force: true });
  ensureDir(root);
  const weightSum = EXE_BOOKS.reduce((s, b) => s + (EXE_WEIGHTS[b.name] ?? 50), 0);
  const meanChars = REAL.exeChars / REAL.exeItems;
  const books: unknown[] = [];
  let items = 0;
  let chars = 0;
  let sn = 1_000_000;
  for (const b of EXE_BOOKS) {
    const r = rng("exe", b.ntstBscId);
    const count = Math.max(1, Math.round(((EXE_WEIGHTS[b.name] ?? 50) / weightSum) * REAL.exeItems * SCALE));
    const out = new Jsonl(path.join(root, `${b.ntstBscId}_${b.ntstPlcnBkId}`, "2024.items.jsonl"));
    let article = 1;
    for (let k = 0; k < count; k++) {
      if (r.chance(0.5)) article += r.int(0, 2);
      const decree = r.chance(0.6) ? `${article + r.int(10, 120)}${r.chance(0.1) ? `의${r.int(2, 4)}` : ""}` : "0";
      const text = prose(r, r.logn(meanChars, 0.6));
      chars += text.length;
      out.write({ sn: String((sn += r.int(1, 9))), no: `${article}-${decree}-${r.int(1, 9)}`, title: phrase(r, 2, 5), text, page: 10 + k * 2, law: b.law, bookTitle: b.name, rgtYr: "2024" });
    }
    out.close();
    items += count;
    books.push({
      ...b,
      editions: ["2024", "2022", "2020", "2018", "2016"].map((y) => ({ rgtYr: y, plcnDt: `${y}1031`, title: `${y} ${b.name}`, fleId: String(hash(b.ntstBscId, y) % 1_000_000), fleSn: "1" })),
      latest: "2024",
      downloaded: [{ rgtYr: "2024", fleId: String(hash(b.ntstBscId, "2024") % 1_000_000), fleSn: "1", bytes: r.int(1, 9) * 1_000_000, items: count, at: "2026-09-30T12:00:00.000Z" }],
    });
  }
  writeFileSync(path.join(root, "books.json"), JSON.stringify({ books }, null, 2) + "\n");
  report.exe = { books: books.length, items, chars };
}

// ── 실행 ─────────────────────────────────────────────────────────

function dirSize(p: string): number {
  if (!existsSync(p)) return 0;
  const st = statSync(p);
  if (!st.isDirectory()) return st.size;
  let s = 0;
  for (const f of readdirSync(p)) s += dirSize(path.join(p, f));
  return s;
}

const laws = planLaws();

if (PLAN_ONLY) {
  const rows = laws.map((L) => ({ name: L.name, lawId: L.lawId, articles: L.articles, heapMb: L.heapMb, annexes: L.annexes, forms: L.forms, versions: L.versions.length }));
  console.table(rows);
  const byId = [...laws].sort((a, b) => a.lawId.localeCompare(b.lawId));
  const cached = byId.slice(-80).reduce((s, L) => s + L.heapMb, 0);
  console.log(`조문 ${laws.reduce((s, L) => s + L.articles, 0)} · 현행본 힙 합계 ${laws.reduce((s, L) => s + L.heapMb, 0).toFixed(0)}MB · 법령ID 순 마지막 80개(시행본 캐시에 남는 것) ${cached.toFixed(0)}MB`);
  process.exit(0);
}

// 실제 자료를 덮어쓰지 않게: 비었거나 이 스크립트가 만든 폴더만
const MARK = path.join(OUT, "SYNTHETIC.txt");
if (existsSync(OUT) && readdirSync(OUT).length > 0 && !existsSync(MARK)) {
  console.error(`${OUT}는 비어 있지 않고 합성 자료 폴더 표시(SYNTHETIC.txt)도 없습니다 — 실제 자료일 수 있어 멈춥니다.`);
  process.exit(1);
}
ensureDir(OUT);
writeFileSync(MARK, `scripts/gen-synthetic-data.ts가 만든 합성 자료입니다(뜻 없는 문장 · 지어낸 번호). 실제 자료가 아닙니다.\nseed=${SEED} scale=${SCALE}\n`);
ensureDir(path.join(OUT, "logs"));

const started = Date.now();
const step = (name: Dataset, run: () => void) => {
  if (!ONLY.has(name)) return;
  const t = Date.now();
  run();
  console.log(`[${name}] ${((Date.now() - t) / 1000).toFixed(1)}초 ${JSON.stringify(report[name === "cases" ? "ttSpecialDecc" : name === "nts" ? "ntsCgmExpc" : name] ?? {})}`);
};
console.log(`합성 자료 → ${OUT} (scale ${SCALE}, seed ${SEED})`);
step("eflaw", () => genEflaw(laws));
step("cases", () => genCases(laws));
step("nts", genNts);
step("taxlaw", genTaxlaw);
step("index", () => genIndex(laws));
step("admrul", genAdmrul);
step("bsc", genBsc);
step("exe", genExe);

const sizes: Record<string, string> = {};
for (const d of ["eflaw", "ttSpecialDecc", "prec", "detc", "expc", "ntsCgmExpc", "taxlaw", "index", "admrul"]) sizes[d] = `${(dirSize(path.join(OUT, d)) / MB).toFixed(1)}MB`;
// --only로 일부만 다시 만들면 이전 보고와 합친다
const INFO = path.join(OUT, "synthetic-info.json");
const before = ONLY.size < DATASETS.length && existsSync(INFO) ? JSON.parse(readFileSync(INFO, "utf8")).report ?? {} : {};
const info = { generatedBy: "scripts/gen-synthetic-data.ts", seed: SEED, scale: SCALE, ntsGists: NTS_GISTS_WANTED, snapshot: SNAPSHOT, report: { ...before, ...report }, sizes };
writeFileSync(INFO, JSON.stringify(info, null, 2) + "\n");
console.log(JSON.stringify(sizes));
console.log(`끝 — ${((Date.now() - started) / 1000).toFixed(0)}초. 측정: LAW_DATA_DIR=${OUT} SEMANTIC=off node --expose-gc --max-old-space-size=1536 scripts/measure-memory.ts`);
