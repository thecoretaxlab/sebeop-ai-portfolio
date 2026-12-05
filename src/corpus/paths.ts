import path from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * 원본 보관 루트. 수집 원본은 파일 수십만 개 · 수 GB라 OneDrive 밖(.env의 LAW_DATA_DIR, 기본 C:\sebeop-data)에 둔다.
 * 아래에 eflaw/(법령) · ttSpecialDecc/(재결례) · prec/(판례) · ntsCgmExpc/(예규 목록)가 있다.
 */
export const DATA_DIR = process.env.LAW_DATA_DIR
  ? path.resolve(process.env.LAW_DATA_DIR)
  : path.join(PROJECT_ROOT, "data", "raw");

/** 법령 원본. manifest의 file 경로는 이 디렉터리 기준 상대경로다. */
export const RAW_DIR = path.join(DATA_DIR, "eflaw");
export const MANIFEST = path.join(RAW_DIR, "manifest.json");
/** 마지막으로 법령 개정을 확인한 시각. 새 버전이 없던 날도 기록한다(fetch-laws가 성공하면 쓴다). */
export const CHECKED = path.join(RAW_DIR, "checked.json");
