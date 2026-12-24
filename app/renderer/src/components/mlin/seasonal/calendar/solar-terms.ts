/**
 * 离线二十四节气计算模块（北京时间 UTC+8）。
 *
 * 算法：Jean Meeus《Astronomical Algorithms》第 25 章太阳视黄经近似 + 牛顿迭代求解
 * 15° 整数倍黄经交节时刻（误差量级在 1 分钟内），无需联网或外部依赖。
 * 声明支持范围：2000–2050 年；超出范围返回 null，由解析器回退四季底景。
 */

export const SOLAR_TERM_START_YEAR = 2000;
export const SOLAR_TERM_END_YEAR = 2050;

export interface SolarTermDef {
  readonly id: string;
  /** 太阳视黄经（度，0 = 春分） */
  readonly longitude: number;
  /** 是否在公历当年 1–3 月（相对于春分 3 月 20 日向前偏移一年） */
  readonly beforeEquinox: boolean;
}

/** 按公历年内先后顺序排列的二十四节气 */
export const SOLAR_TERMS: readonly SolarTermDef[] = [
  { id: "term-xiaohan", longitude: 285, beforeEquinox: true },
  { id: "term-dahan", longitude: 300, beforeEquinox: true },
  { id: "term-lichun", longitude: 315, beforeEquinox: true },
  { id: "term-yushui", longitude: 330, beforeEquinox: true },
  { id: "term-jingzhe", longitude: 345, beforeEquinox: true },
  { id: "term-chunfen", longitude: 0, beforeEquinox: false },
  { id: "term-qingming", longitude: 15, beforeEquinox: false },
  { id: "term-guyu", longitude: 30, beforeEquinox: false },
  { id: "term-lixia", longitude: 45, beforeEquinox: false },
  { id: "term-xiaoman", longitude: 60, beforeEquinox: false },
  { id: "term-mangzhong", longitude: 75, beforeEquinox: false },
  { id: "term-xiazhi", longitude: 90, beforeEquinox: false },
  { id: "term-xiaoshu", longitude: 105, beforeEquinox: false },
  { id: "term-dashu", longitude: 120, beforeEquinox: false },
  { id: "term-liqiu", longitude: 135, beforeEquinox: false },
  { id: "term-chushu", longitude: 150, beforeEquinox: false },
  { id: "term-bailu", longitude: 165, beforeEquinox: false },
  { id: "term-qiufen", longitude: 180, beforeEquinox: false },
  { id: "term-hanlu", longitude: 195, beforeEquinox: false },
  { id: "term-shuangjiang", longitude: 210, beforeEquinox: false },
  { id: "term-lidong", longitude: 225, beforeEquinox: false },
  { id: "term-xiaoxue", longitude: 240, beforeEquinox: false },
  { id: "term-daxue", longitude: 255, beforeEquinox: false },
  { id: "term-dongzhi", longitude: 270, beforeEquinox: false },
] as const;

const DEG2RAD = Math.PI / 180;
const MS_PER_DAY = 86_400_000;

function apparentSunLongitude(jde: number): number {
  const T = (jde - 2451545.0) / 36525.0;
  const L0 = (280.46646 + 36000.76983 * T + 0.0003032 * T * T) % 360;
  const M = 357.52911 + 35999.05029 * T - 0.0001537 * T * T;
  const C =
    (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(M * DEG2RAD) +
    (0.019993 - 0.000101 * T) * Math.sin(2 * M * DEG2RAD) +
    0.000289 * Math.sin(3 * M * DEG2RAD);
  const trueLon = L0 + C;
  const omega = 125.04 - 1934.136 * T;
  const appLon = trueLon - 0.00569 - 0.00478 * Math.sin(omega * DEG2RAD);
  return ((appLon % 360) + 360) % 360;
}

function deltaTSeconds(year: number): number {
  const t = year - 2000;
  return 62.92 + 0.32217 * t + 0.005589 * t * t;
}

function jdFromUtcMs(utcMs: number): number {
  return utcMs / MS_PER_DAY + 2440587.5;
}

function utcMsFromJd(jd: number): number {
  return (jd - 2440587.5) * MS_PER_DAY;
}

function formatUtcDateKey(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const yearCache = new Map<number, ReadonlyArray<{ id: string; dateKey: string }>>();

/** 计算指定公历年份（北京时间）的全部二十四节气日期，超出支持范围返回 null。 */
export function getSolarTermsForYear(
  year: number,
): ReadonlyArray<{ id: string; dateKey: string }> | null {
  if (!Number.isInteger(year) || year < SOLAR_TERM_START_YEAR || year > SOLAR_TERM_END_YEAR) {
    return null;
  }
  const cached = yearCache.get(year);
  if (cached) return cached;

  const list = SOLAR_TERMS.map((term) => {
    const daysFromEquinox = (term.longitude / 360) * 365.2422;
    let jde = jdFromUtcMs(Date.UTC(year, 2, 20, 12) + daysFromEquinox * MS_PER_DAY);
    if (term.beforeEquinox) jde -= 365.2422;
    for (let i = 0; i < 6; i++) {
      let diff = term.longitude - apparentSunLongitude(jde);
      if (diff > 180) diff -= 360;
      if (diff < -180) diff += 360;
      jde += diff / 0.9856;
    }
    const utcMs = utcMsFromJd(jde) - deltaTSeconds(year) * 1000;
    const cstDate = new Date(utcMs + 8 * 3_600_000);
    return { id: term.id, dateKey: formatUtcDateKey(cstDate) };
  });

  yearCache.set(year, list);
  return list;
}

/** 根据 ID 查询指定年份的节气日期（YYYY-MM-DD） */
export function getSolarTermDate(year: number, id: string): string | null {
  const terms = getSolarTermsForYear(year);
  if (!terms) return null;
  return terms.find((item) => item.id === id)?.dateKey ?? null;
}
