// 입력 경계에서만 문자열을 해석한다. 모르는 값은 보존해 계산기의 검증에서 거부한다.
export function booleanInput(value: unknown, fallback?: boolean): boolean | undefined {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (["true", "1", "on"].includes(v)) return true;
    if (["false", "0", "off"].includes(v)) return false;
  }
  return value as boolean;
}

/** 원 단위 금액 · 면적 · 수량의 십진 표기만 숫자로 읽는다. 세 자리 묶음 쉼표("1,234,567" · "1,234.5")는 허용, 16진("0x10") · 지수("1e3") · 2진 · 8진 · ".5" · "1,2,3"은 NaN(→ 각 계산기의 invalid_input). */
const DECIMAL_RE = /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;
export function numberInput(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "number") return value;
  if (typeof value !== "string" || !value.trim()) return NaN;
  const s = value.trim();
  return DECIMAL_RE.test(s) ? Number(s.replace(/,/g, "")) : NaN;
}

export function invalidBooleanFields<T extends object>(input: T, keys: (keyof T)[]): string[] {
  return keys.filter((k) => input[k] !== undefined && typeof input[k] !== "boolean").map(String);
}

export function invertedBoolean(value: boolean | undefined): boolean | undefined {
  return typeof value === "boolean" ? !value : value;
}
