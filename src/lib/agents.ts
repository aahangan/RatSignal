import { emailAdmins, escapeHtml, layout } from "./email";
import { nyParts } from "./nyc";
import { listPartners } from "./partners";
import { phoneConfigured, ownerPhone } from "./phone";
import { COST_PER_CARD, lobMode, postcardLog, runPostcards } from "./postcards";
import { listProspects, runOutreach } from "./prospects";
import { listQuotes } from "./quotes";

// Runs the daily agents (postcards to restaurants, outreach to pest companies) and emails the admins
// one report: what each agent did, what's stuck, and what needs a human. The report is the sensor.

export const POSTCARDS_PER_DAY = () => Number(process.env.POSTCARDS_PER_DAY ?? 10);
export const OUTREACH_PER_DAY = () => Number(process.env.OUTREACH_PER_DAY ?? 15);

export async function runAgents(opts: { only?: "postcards" | "outreach"; dryRun?: boolean } = {}) {
  const postcards = opts.only === "outreach" ? null : await runPostcards({ max: POSTCARDS_PER_DAY(), dryRun: opts.dryRun }).catch((e: Error) => ({ error: e.message }));
  const outreach = opts.only === "postcards" ? null : await runOutreach({ max: OUTREACH_PER_DAY(), dryRun: opts.dryRun }).catch((e: Error) => ({ error: e.message }));
  const status = await snapshot();
  const report = renderReport({ postcards, outreach, status, dryRun: !!opts.dryRun });
  if (!opts.dryRun) await emailAdmins(report.subject, report.html);
  return { postcards, outreach, status, subject: report.subject };
}

export async function snapshot() {
  const [partners, prospects, quotes, log] = await Promise.all([listPartners(), listProspects(), listQuotes(200), postcardLog()]);
  const by = <T extends string>(xs: T[]) => xs.reduce<Record<string, number>>((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {});
  const day = 86400_000;
  const blockers: string[] = [];
  const mode = lobMode();
  if (mode === "off") blockers.push("Postcards are paused: LOB_API_KEY isn't set in Vercel. Create a free Lob account (lob.com) and add the key.");
  if (mode === "test") blockers.push("Postcards are in Lob test mode: proofs only, nothing is mailed. Switch LOB_API_KEY to the live key to mail.");
  if (!partners.some((p) => p.active)) blockers.push("No active partner, so no postcards are mailed and requests can't be delivered.");
  if (!phoneConfigured()) blockers.push("Phone agent is off: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM aren't all set.");
  if (phoneConfigured() && !ownerPhone()) blockers.push("OWNER_PHONE isn't set, so callers who want a person get voicemail.");
  const active = prospects.filter((p) => p.status === "active").length;
  if (active < 10) blockers.push(`Only ${active} pest companies left in the outreach queue. The prospector should add more.`);
  const stuck = quotes.filter((q) => (q.status === "held" || q.status === "unrouted") && q.createdAt > Date.now() - 7 * day);
  for (const q of stuck) blockers.push(`Request from ${q.restaurant} is ${q.status}: someone has to act today.`);
  for (const p of partners.filter((x) => x.active && x.freeLeft === 0 && x.credits === 0)) blockers.push(`${p.company} has no free requests or credit left; their next request will be held until they pay.`);
  return {
    blockers,
    partners: partners.map((p) => ({ id: p.id, company: p.company, boros: p.boros, freeLeft: p.freeLeft, credits: p.credits, delivered: p.delivered, active: p.active })),
    prospects: { total: prospects.length, ...by(prospects.map((p) => p.status)) },
    replied: prospects.filter((p) => p.status === "replied").map((p) => ({ company: p.company, email: p.email, note: p.note })),
    quotes: { last7: quotes.filter((q) => q.createdAt > Date.now() - 7 * day).length, total: quotes.length, ...by(quotes.map((q) => q.status)) },
    recentQuotes: quotes.slice(0, 10).map((q) => ({ restaurant: q.restaurant, boro: q.boro, status: q.status, partner: q.partner, at: q.createdAt })),
    postcards: { mode, total: log.length, last7: log.filter((r) => r.at > Date.now() - 7 * day).length, spend: Math.round(log.length * COST_PER_CARD * 100) / 100 },
  };
}

type Run = Awaited<ReturnType<typeof runPostcards>> | Awaited<ReturnType<typeof runOutreach>> | { error: string } | null;

function renderReport(r: { postcards: Run; outreach: Run; status: Awaited<ReturnType<typeof snapshot>>; dryRun: boolean }) {
  const s = r.status;
  const pc = r.postcards && "picked" in r.postcards ? r.postcards : null;
  const or = r.outreach && "sent" in r.outreach ? r.outreach : null;
  const li = (xs: string[]) => (xs.length ? `<ul>${xs.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>` : "<p>None.</p>");
  const err = (x: Run) => (x && "error" in x ? `<p style="color:#e11d48">Error: ${escapeHtml(x.error)}</p>` : "");
  const subject = `RatSignal agents ${nyParts(Date.now()).date}: ${pc?.mailed.length ?? 0} postcards, ${s.quotes.last7} requests this week, ${or?.sent.length ?? 0} emails${s.blockers.length ? `, ${s.blockers.length} need you` : ""}${r.dryRun ? " (dry run)" : ""}`;
  const html = layout(`
    <h2 style="font-size:16px">Needs you</h2>${li(s.blockers)}
    <h2 style="font-size:16px">Quote requests</h2>
    <p>${s.quotes.last7} in the last 7 days, ${s.quotes.total} in total.</p>
    ${li(s.recentQuotes.slice(0, 5).map((q) => `${q.restaurant} (${q.boro ?? "?"}): ${q.status}${q.partner ? ` → ${q.partner}` : ""}`))}
    <h2 style="font-size:16px">Postcards (${s.postcards.mode})</h2>${err(r.postcards)}
    <p>${pc ? `${pc.mailed.length} mailed today${pc.note ? `. ${escapeHtml(pc.note)}` : ""} Covering: ${escapeHtml(pc.boros.join(", ") || "nobody")}.` : "Not run."}
    ${s.postcards.total} mailed in total (${s.postcards.last7} this week), about $${s.postcards.spend}.</p>
    ${pc && !pc.mailed.length && pc.picked.length ? `<p>Would mail:</p>${li(pc.picked.slice(0, 10).map((c) => `${c.name}, ${c.boro} (${c.pests.join(", ")})`))}` : ""}
    ${pc?.errors.length ? `<p>Errors:</p>${li(pc.errors)}` : ""}
    <h2 style="font-size:16px">Partner outreach</h2>${err(r.outreach)}
    <p>${or ? `${or.sent.length} emails ${r.dryRun ? "would be sent" : "sent"} today${or.note ? `. ${escapeHtml(or.note)}` : ""}` : "Not run."}</p>
    ${or?.sent.length ? li(or.sent.map((x) => `${x.email} (email ${x.step + 1} of 3)`)) : ""}
    ${or?.bounced.length ? `<p>Bounced:</p>${li(or.bounced)}` : ""}${or?.errors.length ? `<p>Errors:</p>${li(or.errors)}` : ""}
    <p>Queue: ${Object.entries(s.prospects).map(([k, v]) => `${k} ${v}`).join(", ")}.</p>
    ${s.replied.length ? `<p>Replied (handle in Gmail):</p>${li(s.replied.map((p) => `${p.company} <${p.email}>${p.note ? `: ${p.note}` : ""}`))}` : ""}
    <h2 style="font-size:16px">Partners</h2>
    ${li(s.partners.map((p) => `${p.company}: ${p.boros.join(", ")}; ${p.freeLeft} free, ${p.credits} credits, ${p.delivered} delivered${p.active ? "" : " (inactive)"}`))}`);
  return { subject, html };
}
