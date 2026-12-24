/**
 * 离线中国传统农历节日公历对照表（2020–2035）。
 * 来源：基于 ICU / CLDR zh-CN-u-ca-chinese（GB/T 33661 农历编算规则，Asia/Shanghai）预生成，
 * 运行时完全离线、零依赖。已剔除闰月（isLeap）避免重复触发；除夕统一取春节前一日以兼容腊月小月（廿九）。
 * 超出支持年份范围时解析器自动回退四季底景。
 */

export const LUNAR_TABLE_START_YEAR = 2020;
export const LUNAR_TABLE_END_YEAR = 2035;

export interface LunarYearEntry {
  readonly laba: readonly string[];
  readonly little23: readonly string[];
  readonly little24: readonly string[];
  readonly eve: string;
  readonly spring: string;
  readonly lantern: string;
  readonly longtaitou: string;
  readonly dragonBoat: string;
  readonly qixi: string;
  readonly midAutumn: string;
  readonly doubleNinth: string;
}

export const LUNAR_YEAR_TABLE: Readonly<Record<number, LunarYearEntry>> = {
  2020: {"laba":["2020-01-02"],"little23":["2020-01-17"],"little24":["2020-01-18"],"eve":"2020-01-24","spring":"2020-01-25","lantern":"2020-02-08","longtaitou":"2020-02-24","dragonBoat":"2020-06-25","qixi":"2020-08-25","midAutumn":"2020-10-01","doubleNinth":"2020-10-25"},
  2021: {"laba":["2021-01-20"],"little23":["2021-02-04"],"little24":["2021-02-05"],"eve":"2021-02-11","spring":"2021-02-12","lantern":"2021-02-26","longtaitou":"2021-03-14","dragonBoat":"2021-06-14","qixi":"2021-08-14","midAutumn":"2021-09-21","doubleNinth":"2021-10-14"},
  2022: {"laba":["2022-01-10","2022-12-30"],"little23":["2022-01-25"],"little24":["2022-01-26"],"eve":"2022-01-31","spring":"2022-02-01","lantern":"2022-02-15","longtaitou":"2022-03-04","dragonBoat":"2022-06-03","qixi":"2022-08-04","midAutumn":"2022-09-10","doubleNinth":"2022-10-04"},
  2023: {"laba":[],"little23":["2023-01-14"],"little24":["2023-01-15"],"eve":"2023-01-21","spring":"2023-01-22","lantern":"2023-02-05","longtaitou":"2023-02-21","dragonBoat":"2023-06-22","qixi":"2023-08-22","midAutumn":"2023-09-29","doubleNinth":"2023-10-23"},
  2024: {"laba":["2024-01-18"],"little23":["2024-02-02"],"little24":["2024-02-03"],"eve":"2024-02-09","spring":"2024-02-10","lantern":"2024-02-24","longtaitou":"2024-03-11","dragonBoat":"2024-06-10","qixi":"2024-08-10","midAutumn":"2024-09-17","doubleNinth":"2024-10-11"},
  2025: {"laba":["2025-01-07"],"little23":["2025-01-22"],"little24":["2025-01-23"],"eve":"2025-01-28","spring":"2025-01-29","lantern":"2025-02-12","longtaitou":"2025-03-01","dragonBoat":"2025-05-31","qixi":"2025-08-29","midAutumn":"2025-10-06","doubleNinth":"2025-10-29"},
  2026: {"laba":["2026-01-26"],"little23":["2026-02-10"],"little24":["2026-02-11"],"eve":"2026-02-16","spring":"2026-02-17","lantern":"2026-03-03","longtaitou":"2026-03-20","dragonBoat":"2026-06-19","qixi":"2026-08-19","midAutumn":"2026-09-25","doubleNinth":"2026-10-18"},
  2027: {"laba":["2027-01-15"],"little23":["2027-01-30"],"little24":["2027-01-31"],"eve":"2027-02-06","spring":"2027-02-07","lantern":"2027-02-21","longtaitou":"2027-03-09","dragonBoat":"2027-06-09","qixi":"2027-08-08","midAutumn":"2027-09-15","doubleNinth":"2027-10-08"},
  2028: {"laba":["2028-01-04"],"little23":["2028-01-19"],"little24":["2028-01-20"],"eve":"2028-01-25","spring":"2028-01-26","lantern":"2028-02-09","longtaitou":"2028-02-26","dragonBoat":"2028-05-28","qixi":"2028-08-26","midAutumn":"2028-10-03","doubleNinth":"2028-10-26"},
  2029: {"laba":["2029-01-22"],"little23":["2029-02-06"],"little24":["2029-02-07"],"eve":"2029-02-12","spring":"2029-02-13","lantern":"2029-02-27","longtaitou":"2029-03-16","dragonBoat":"2029-06-16","qixi":"2029-08-16","midAutumn":"2029-09-22","doubleNinth":"2029-10-16"},
  2030: {"laba":["2030-01-11"],"little23":["2030-01-26"],"little24":["2030-01-27"],"eve":"2030-02-01","spring":"2030-02-02","lantern":"2030-02-16","longtaitou":"2030-03-05","dragonBoat":"2030-06-05","qixi":"2030-08-05","midAutumn":"2030-09-12","doubleNinth":"2030-10-05"},
  2031: {"laba":["2031-01-01"],"little23":["2031-01-16"],"little24":["2031-01-17"],"eve":"2031-01-22","spring":"2031-01-23","lantern":"2031-02-06","longtaitou":"2031-02-22","dragonBoat":"2031-06-24","qixi":"2031-08-24","midAutumn":"2031-10-01","doubleNinth":"2031-10-24"},
  2032: {"laba":["2032-01-20"],"little23":["2032-02-04"],"little24":["2032-02-05"],"eve":"2032-02-10","spring":"2032-02-11","lantern":"2032-02-25","longtaitou":"2032-03-13","dragonBoat":"2032-06-12","qixi":"2032-08-12","midAutumn":"2032-09-19","doubleNinth":"2032-10-12"},
  2033: {"laba":["2033-01-08"],"little23":["2033-01-23"],"little24":["2033-01-24"],"eve":"2033-01-30","spring":"2033-01-31","lantern":"2033-02-14","longtaitou":"2033-03-02","dragonBoat":"2033-06-01","qixi":"2033-08-01","midAutumn":"2033-09-08","doubleNinth":"2033-10-01"},
  2034: {"laba":["2034-01-27"],"little23":["2034-02-11"],"little24":["2034-02-12"],"eve":"2034-02-18","spring":"2034-02-19","lantern":"2034-03-05","longtaitou":"2034-03-21","dragonBoat":"2034-06-20","qixi":"2034-08-20","midAutumn":"2034-09-27","doubleNinth":"2034-10-20"},
  2035: {"laba":["2035-01-16"],"little23":["2035-01-31"],"little24":["2035-02-01"],"eve":"2035-02-07","spring":"2035-02-08","lantern":"2035-02-22","longtaitou":"2035-03-11","dragonBoat":"2035-06-10","qixi":"2035-08-10","midAutumn":"2035-09-16","doubleNinth":"2035-10-09"},
};
