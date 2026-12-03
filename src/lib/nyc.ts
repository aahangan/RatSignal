// New York City geography and New York business-hours helpers shared by the agents.

export const BOROS = ["Manhattan", "Brooklyn", "Queens", "Bronx", "Staten Island"] as const;
export type Boro = (typeof BOROS)[number];

/** Borough for a NYC zip code found anywhere in the text, or null outside NYC. */
export function boroFromZip(text?: string): Boro | null {
  const zip = (text ?? "").match(/\b(1[01]\d{3})\b/)?.[1];
  if (!zip) return null;
  const p = zip.slice(0, 3);
  if (p === "100" || p === "101" || p === "102") return "Manhattan";
  if (p === "103") return "Staten Island";
  if (p === "104") return "Bronx";
  if (p === "112") return "Brooklyn";
  if (p === "110" || p === "111" || p === "113" || p === "114" || p === "116") return "Queens";
  return null;
}

/** Borough named at the end of an inspection-record address ("… 286 UTICA AVENUE Brooklyn"). */
export function boroFromAddress(address: string): Boro | null {
  const m = address.match(/(Manhattan|Brooklyn|Queens|Bronx|Staten Island)\s*$/i)?.[1];
  return m ? (BOROS.find((b) => b.toLowerCase() === m.toLowerCase()) ?? null) : null;
}

const fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", weekday: "short", hour: "numeric", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
});

/** Weekday (0 = Sunday), hour and YYYY-MM-DD date in New York for a timestamp. */
export function nyParts(ms: number) {
  const parts = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday);
  return { weekday, hour: Number(parts.hour), date: `${parts.year}-${parts.month}-${parts.day}` };
}

export const isBusinessDay = (ms: number) => { const d = nyParts(ms).weekday; return d >= 1 && d <= 5; };

/** The same time of day `n` New York business days later (n = 0 returns `ms`). */
export function addBusinessDays(ms: number, n: number) {
  let t = ms;
  for (let left = n; left > 0;) {
    t += 24 * 3600 * 1000;
    if (isBusinessDay(t)) left--;
  }
  return t;
}
