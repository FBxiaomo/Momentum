/**
 * 公历 / 浮动节日日期纯函数规则。
 * 所有日期键均以 YYYY-MM-DD 表示，避免时区漂移。
 */

export function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function parseYmd(dateKey: string): { year: number; month: number; day: number } {
  const [y, m, d] = dateKey.split("-").map(Number);
  return { year: y!, month: m!, day: d! };
}

/** 计算两个 YYYY-MM-DD 之间的自然日差 (a - b) */
export function diffDaysYmd(a: string, b: string): number {
  const pa = parseYmd(a);
  const pb = parseYmd(b);
  const ta = Date.UTC(pa.year, pa.month - 1, pa.day);
  const tb = Date.UTC(pb.year, pb.month - 1, pb.day);
  return Math.round((ta - tb) / 86_400_000);
}

/** 对 YYYY-MM-DD 增减自然日 */
export function addDaysYmd(dateKey: string, delta: number): string {
  const p = parseYmd(dateKey);
  const dt = new Date(Date.UTC(p.year, p.month - 1, p.day + delta));
  return formatYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/** 是否为公历闰年 */
export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * 求某年某月的第 N 个星期几（weekday: 0=周日, 1=周一, ..., 6=周六）。
 */
export function nthWeekdayOfMonth(year: number, month: number, weekday: number, n: number): string {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const offset = (weekday - firstDow + 7) % 7;
  const day = 1 + offset + (n - 1) * 7;
  return formatYmd(year, month, day);
}

/**
 * 格里高利历复活节主日（Meeus / Jones / Butcher 匿名算法）。
 */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return formatYmd(year, month, day);
}

/** 年度第 N 天（1-indexed），例如程序员日为第 256 天（平年 9/13，闰年 9/12） */
export function dayOfYearDate(year: number, dayNum: number): string {
  const dt = new Date(Date.UTC(year, 0, dayNum));
  return formatYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/** 美国感恩节：11 月第 4 个星期四 */
export function usThanksgiving(year: number): string {
  return nthWeekdayOfMonth(year, 11, 4, 4);
}

/** 加拿大感恩节：10 月第 2 个星期一 */
export function caThanksgiving(year: number): string {
  return nthWeekdayOfMonth(year, 10, 1, 2);
}

/** 母亲节：5 月第 2 个星期日 */
export function mothersDay(year: number): string {
  return nthWeekdayOfMonth(year, 5, 0, 2);
}

/** 父亲节：6 月第 3 个星期日 */
export function fathersDay(year: number): string {
  return nthWeekdayOfMonth(year, 6, 0, 3);
}

/** 世界微笑日：10 月第 1 个星期五（World Smile Foundation） */
export function worldSmileDay(year: number): string {
  return nthWeekdayOfMonth(year, 10, 5, 1);
}
