/** Minimal 5-field cron (minute hour day-of-month month day-of-week) with *, lists, ranges and steps. */
type Field = { any: boolean; set: Set<number> };

function field(src: string, min: number, max: number, dow = false): Field {
  const set = new Set<number>();
  for (const part of src.split(",")) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) throw new Error(`Bad cron field "${src}"`);
    const step = m[2] ? Number(m[2]) : 1;
    if (step < 1) throw new Error("Step must be at least 1");
    let lo = min, hi = max;
    if (m[1] !== "*") {
      const [a, b] = m[1].split("-").map(Number);
      lo = a; hi = b ?? (m[2] ? max : a);
    }
    if (dow) { if (lo === 7) lo = 0; if (hi === 7 && lo !== 0) hi = 6, set.add(0); }
    if (lo < min || hi > max || lo > hi) throw new Error(`"${src}" is out of range`);
    for (let v = lo; v <= hi; v += step) set.add(v);
  }
  return { any: src === "*", set };
}

export function parseCron(expr: string) {
  const p = expr.trim().split(/\s+/);
  if (p.length !== 5) throw new Error("Use 5 fields: minute hour day month weekday");
  return { min: field(p[0], 0, 59), hour: field(p[1], 0, 23), dom: field(p[2], 1, 31), mon: field(p[3], 1, 12), dow: field(p[4], 0, 7, true) };
}

/** Next fire time strictly after `after` (UTC ms). The expression is read in a zone `tzMin` minutes ahead of UTC. */
export function nextRun(expr: string, after: number, tzMin: number): number {
  const c = parseCron(expr), off = tzMin * 60000;
  const start = new Date(Math.floor((after + off) / 60000) * 60000 + 60000); // local wall clock as UTC fields
  const dayOk = (d: Date) => {
    if (!c.mon.set.has(d.getUTCMonth() + 1)) return false;
    const a = c.dom.set.has(d.getUTCDate()), b = c.dow.set.has(d.getUTCDay());
    return c.dom.any || c.dow.any ? a && b : a || b;
  };
  for (let i = 0; i < 800; i++) {
    const day = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + i));
    if (!dayOk(day)) continue;
    for (let h = 0; h < 24; h++) {
      if (!c.hour.set.has(h)) continue;
      for (let mi = 0; mi < 60; mi++) {
        if (!c.min.set.has(mi)) continue;
        const t = day.getTime() + h * 3600000 + mi * 60000;
        if (t >= start.getTime()) return t - off;
      }
    }
  }
  throw new Error("That schedule never fires");
}
