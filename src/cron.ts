// 5-field cron: minute hour day-of-month month day-of-week. Evaluated at a fixed UTC offset.
export type Cron = { min: Set<number>; hour: Set<number>; dom: Set<number>; mon: Set<number>; dow: Set<number>; domAny: boolean; dowAny: boolean };

function field(src: string, lo: number, hi: number): Set<number> {
  const out = new Set<number>();
  for (const part of src.split(",")) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (!m) throw new Error(`Bad cron field: ${src}`);
    const step = m[4] ? Number(m[4]) : 1;
    const from = m[1] === "*" ? lo : Number(m[2]);
    const to = m[1] === "*" ? hi : m[3] ? Number(m[3]) : m[4] ? hi : from;
    if (step < 1 || from < lo || to > hi || from > to) throw new Error(`Cron value out of range: ${src}`);
    for (let v = from; v <= to; v += step) out.add(v);
  }
  return out;
}

export function parseCron(expr: string): Cron {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) throw new Error("Cron needs 5 fields: minute hour day month weekday");
  const dow = field(f[4], 0, 7);
  if (dow.delete(7)) dow.add(0);
  return {
    min: field(f[0], 0, 59), hour: field(f[1], 0, 23), dom: field(f[2], 1, 31), mon: field(f[3], 1, 12), dow,
    domAny: f[2].startsWith("*"), dowAny: f[4].startsWith("*"),
  };
}

/** Next matching time strictly after `after` (epoch ms), or null if none within 5 years. */
export function nextRun(expr: string, after: number, offsetMin: number): number | null {
  const c = parseCron(expr);
  const off = offsetMin * 60_000;
  let t = Math.floor((after + off) / 60_000) * 60_000 + 60_000; // "local" time held in UTC fields
  const end = t + 5 * 366 * 86_400_000;
  while (t < end) {
    const d = new Date(t);
    const dom = c.dom.has(d.getUTCDate());
    const dow = c.dow.has(d.getUTCDay());
    // Standard cron: if both day fields are restricted, either may match.
    const day = c.domAny || c.dowAny ? dom && dow : dom || dow;
    if (!c.mon.has(d.getUTCMonth() + 1) || !day) t = (Math.floor(t / 86_400_000) + 1) * 86_400_000;
    else if (!c.hour.has(d.getUTCHours())) t = (Math.floor(t / 3_600_000) + 1) * 3_600_000;
    else if (!c.min.has(d.getUTCMinutes())) t += 60_000;
    else return t - off;
  }
  return null;
}
