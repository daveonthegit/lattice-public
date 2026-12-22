const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** "20m", "3h", "2d" */
export function age(from: number, now: number): string {
  const d = Math.max(0, now - from);
  if (d < MIN) return "now";
  if (d < HOUR) return `${Math.floor(d / MIN)}m`;
  if (d < 2 * DAY) return `${Math.floor(d / HOUR)}h`;
  return `${Math.floor(d / DAY)}d`;
}

export function agoLong(from: number, now: number): string {
  const a = age(from, now);
  return a === "now" ? "just now" : `${a} ago`;
}

export function clock(ts: number): string {
  return new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Time today, weekday within the last week, else "7 Dec". */
export function when(ts: number, now: number): string {
  const d = new Date(ts);
  const n = new Date(now);
  const startToday = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  if (ts >= startToday) return clock(ts);
  if (ts >= startToday - 6 * DAY) return WD[d.getDay()]!;
  return `${d.getDate()} ${MO[d.getMonth()]}`;
}

export function dayHeading(now: number): string {
  const d = new Date(now);
  return `${WD[d.getDay()]} ${d.getDate()} ${MO[d.getMonth()]}, ${clock(now)}`;
}

export function initial(s: string): string {
  return (s.trim()[0] ?? "?").toUpperCase();
}

const AV = ["av-d", "av-i", "av-x"];
export function avClass(login: string): string {
  let h = 0;
  for (const c of login) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AV[h % AV.length]!;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Hours until quiet/expiry copy for a quiet intent. */
export function quietCopy(touchedAt: number, expiresAt: number, now: number): string {
  const q = Math.floor((now - touchedAt) / HOUR);
  const left = expiresAt - now;
  const exp = left <= 0 ? "expiring" : left < DAY ? "expires today" : "expires tomorrow";
  return `quiet ${q}h · ${exp}`;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
