// 평가 자료 익명화 검사(CLAUDE.md 개인정보: "평가 문항은 익명화해서 넣는다"). 자료 · API 없이 돈다.
// eval/ 아래 글 파일(.md · .csv · .json · .html — 답 원문은 .md와 results.json에 같이, 검증 메모는 result.json에 있다)에
// 실제 시 · 군 · 구 이름이나 세무서 이름이 없어야 한다. 질문은 "D시" · "A구" · "B구청장" · "C세무서"처럼 가린다.
// 시 · 도 단위(서울 · 경기 …)는 질문에도 쓰고("서울 A구") 법령 문언(수도권 · 광역시)에도 나와 대상에서 뺀다 —
// 아래에 시 · 군 · 구가 없는 특별자치시는 그 이름이 곧 기초 단위라 넣는다.
// 예시(첫 테스트)에는 평가 자료에서 지운 이름을 쓰지 않는다 — 예시가 가린 이름을 다시 알려 준다.
// 공개된 선례(예규 · 심판례)의 사실관계를 옮긴 구절은 고객 정보가 아니다 → ALLOW에 파일 · 구절 · 이유를 적어 뺀다.
// 못 잡는 것: 접미어 없는 이름("강남 아파트"), 동 · 읍 · 면 · 도로명. 넣을 때 가린다.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

const EVAL_DIR = path.join(import.meta.dirname, "..", "eval");

/** 시 · 군 · 구(자치구 · 일반구 · 행정시), 2026-10 기준. 옛 이름도 남긴다(인천 중구 · 동구 → 제물포구 · 영종구, 서구 → 검단구 분리 2026.7.1.) */
const SIGUNGU = `
종로구 중구 용산구 성동구 광진구 동대문구 중랑구 성북구 강북구 도봉구 노원구 은평구 서대문구 마포구 양천구 강서구 구로구 금천구 영등포구 동작구 관악구 서초구 강남구 송파구 강동구
중구 서구 동구 영도구 부산진구 동래구 남구 북구 해운대구 사하구 금정구 강서구 연제구 수영구 사상구 기장군
중구 동구 서구 남구 북구 수성구 달서구 달성군 군위군
중구 동구 미추홀구 연수구 남동구 부평구 계양구 서구 강화군 옹진군 제물포구 영종구 검단구
동구 서구 남구 북구 광산구
동구 중구 서구 유성구 대덕구
중구 남구 동구 북구 울주군
세종시 세종특별자치시
수원시 장안구 권선구 팔달구 영통구 성남시 수정구 중원구 분당구 의정부시 안양시 만안구 동안구 부천시 원미구 소사구 오정구 광명시 평택시 동두천시
안산시 상록구 단원구 고양시 덕양구 일산동구 일산서구 과천시 구리시 남양주시 오산시 시흥시 군포시 의왕시 하남시 용인시 처인구 기흥구 수지구
파주시 이천시 안성시 김포시 화성시 만세구 효행구 병점구 동탄구 광주시 양주시 포천시 여주시 연천군 가평군 양평군
춘천시 원주시 강릉시 동해시 태백시 속초시 삼척시 홍천군 횡성군 영월군 평창군 정선군 철원군 화천군 양구군 인제군 고성군 양양군
청주시 상당구 서원구 흥덕구 청원구 충주시 제천시 보은군 옥천군 영동군 증평군 진천군 괴산군 음성군 단양군
천안시 동남구 서북구 공주시 보령시 아산시 서산시 논산시 계룡시 당진시 금산군 부여군 서천군 청양군 홍성군 예산군 태안군
전주시 완산구 덕진구 군산시 익산시 정읍시 남원시 김제시 완주군 진안군 무주군 장수군 임실군 순창군 고창군 부안군
목포시 여수시 순천시 나주시 광양시 담양군 곡성군 구례군 고흥군 보성군 화순군 장흥군 강진군 해남군 영암군 무안군 함평군 영광군 장성군 완도군 진도군 신안군
포항시 남구 북구 경주시 김천시 안동시 구미시 영주시 영천시 상주시 문경시 경산시 의성군 청송군 영양군 영덕군 청도군 고령군 성주군 칠곡군 예천군 봉화군 울진군 울릉군
창원시 의창구 성산구 마산합포구 마산회원구 진해구 진주시 통영시 사천시 김해시 밀양시 거제시 양산시 의령군 함안군 창녕군 고성군 남해군 하동군 산청군 함양군 거창군 합천군
제주시 서귀포시
`;
const NAMES = [...new Set(SIGUNGU.split(/\s+/).filter(Boolean))].sort((a, b) => b.length - a.length);

/** 붙여 쓴 시 · 도("서울강남구", "경기도화성시")를 넘기고 본다. 이것만으로는 걸지 않는다 */
const SIDO = `서울특별시 서울시 서울 부산광역시 부산시 부산 대구광역시 대구시 대구 인천광역시 인천시 인천 광주광역시 광주 대전광역시 대전시 대전 울산광역시 울산시 울산
경기도 경기 강원특별자치도 강원도 강원 충청북도 충북 충청남도 충남 전북특별자치도 전라북도 전북 전라남도 전남 경상북도 경북 경상남도 경남 제주특별자치도 제주도 제주`
  .split(/\s+/);

/** 이름 뒤에 올 수 있는 것 — 끝, 조사, 청 · 장 · 민 · 내 · 소(재). "서구식" · "공동구매" · "고양시키다"는 지명이 아니다 */
const NEXT_OK = /^(?:$|[에의은는이가을를와과도로만청장민내소까부보])/;

/** "X세무서"의 X가 이런 말로 끝나면 일반 명사다(관할세무서 · 주소지관할세무서장 · 타세무서) */
const GENERIC_OFFICE = /(?:관할|해당|담당|소관|일선|처분|관내|인근|다른|동일|같은|전국|각|타)$/;

/** 글에서 실제 지명 · 세무서 이름을 찾는다(한글 덩어리 단위) */
function placeLeaks(text: string): string[] {
  const found: string[] = [];
  for (const tok of text.match(/[가-힣]+/g) ?? []) {
    const at = tok.indexOf("세무서");
    if (at > 0 && !GENERIC_OFFICE.test(tok.slice(0, at))) found.push(tok.slice(0, at + 3));
    for (const start of [0, ...SIDO.filter((s) => tok.startsWith(s)).map((s) => s.length)]) {
      const name = NAMES.find((n) => tok.startsWith(n, start) && NEXT_OK.test(tok.slice(start + n.length)));
      if (name) { found.push(name); break; }
    }
  }
  return found;
}

/** 공개 선례의 사실관계를 옮긴 구절(고객 정보 아님). 파일은 eval/ 기준 */
const ALLOW: { file: string; phrase: string; why: string }[] = [
  { file: "compare15/result.json", phrase: "화성시 거주자가 거주지 관할 수원세무서", why: "공개 예규 소득세과-3054(2008.9.2.)의 질의 사실관계를 검증자가 옮김" },
  { file: "compare15/result.json", phrase: "질의자는 거주지(수원세무서)", why: "같은 예규" },
];

const TEXT_EXT = /\.(?:md|csv|json|html)$/i;
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => {
  const p = path.join(d, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const SKIP: { skip?: string } = existsSync(EVAL_DIR) ? {} : { skip: "평가셋(eval/)은 공개본에 넣지 않았다 — 공개하면 모델 학습 자료로 흘러 평가가 무의미해진다" };
const FILES = SKIP.skip ? [] : walk(EVAL_DIR).filter((f) => TEXT_EXT.test(f)).map((f) => path.relative(EVAL_DIR, f).split(path.sep).join("/"));

/** JSON은 \uXXXX로 적혀 있어도 읽히게 한 번 풀어 쓴다 */
function readText(rel: string): string {
  const raw = readFileSync(path.join(EVAL_DIR, rel), "utf8");
  if (!rel.endsWith(".json")) return raw;
  try { return JSON.stringify(JSON.parse(raw)); } catch { return raw; }
}

test("지명 찾기: 실제 시 · 군 · 구 · 세무서 이름은 잡고, 가린 표기 · 법원 · 사건번호 · 일반 명사는 넘긴다", () => {
  const hit: [string, string[]][] = [
    ["D시가 아닌 춘천시 아파트", ["춘천시"]],
    ["제주특별자치도 서귀포시 소재", ["서귀포시"]],
    ["김해시에서 임대", ["김해시"]],
    ["강남구청장에게 등록", ["강남구"]],
    ["서울강남구에 있는", ["강남구"]],
    ["경기도 화성시 거주자", ["화성시"]],
    ["부산 해운대구의 상가", ["해운대구"]],
    ["양평군 소재 토지", ["양평군"]],
    ["수원세무서장에게 신청", ["수원세무서"]],
    ["동수원세무서", ["동수원세무서"]],
    ["서울 중구, 대구 북구", ["중구", "북구"]],
  ];
  for (const [s, want] of hit) assert.deepEqual(placeLeaks(s), want, s);
  const miss = [
    "서울 A구 소재 다세대주택", "D시 소재 아파트", "B구청장으로부터", "C세무서로부터", "관할 세무서", "관할세무서장", "주소지관할세무서에",
    "수원지방법원 평택지원-2025-가단-53159", "부산고등법원(창원)", "전주지법 · 광주고법(전주)", "조심 2021서7000", "부산청이의2007-0209", "서울행정법원",
    "서구식 세제", "공동구매", "고양시키다", "수도권 밖", "광역시", "서울특별시", "기간 동안구분",
  ];
  for (const s of miss) assert.deepEqual(placeLeaks(s), [], s);
});

test("평가 자료(eval/ 아래 글 파일 전부)에 실제 시 · 군 · 구 이름 · 세무서 이름이 없다", SKIP, () => {
  assert.ok(FILES.includes("비교문항.csv") && FILES.includes("평가문항.csv"), "eval/ 파일 목록을 읽지 못함");
  const leaks: string[] = [];
  for (const rel of FILES) {
    let text = readText(rel);
    for (const a of ALLOW) if (a.file === rel) text = text.split(a.phrase).join(" ");
    for (const w of placeLeaks(text)) leaks.push(`${rel}: ${w}`);
  }
  assert.deepEqual(leaks, []);
});

test("허용 목록의 구절은 그 파일에 실제로 있다(쓰이지 않는 예외를 남기지 않는다)", SKIP, () => {
  for (const a of ALLOW) {
    assert.ok(FILES.includes(a.file), `${a.file} 없음`);
    assert.ok(readText(a.file).includes(a.phrase), `${a.file}에 "${a.phrase}" 없음 — 허용 목록에서 지운다`);
    assert.ok(placeLeaks(a.phrase).length > 0, `"${a.phrase}"에는 걸리는 이름이 없다 — 허용 목록이 필요 없다`);
  }
});
