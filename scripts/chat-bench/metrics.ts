export const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
export const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export function summary(times: number[]) {
  times.sort((a, b) => a - b);
  const at = (q: number) => +times[Math.floor((times.length - 1) * q)].toFixed(2);
  return { p50: at(.5), p95: at(.95), max: at(1), over50: times.filter(ms => ms > 50).length };
}
