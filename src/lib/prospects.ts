import { promises as dns } from "dns";
import { z } from "zod";
import { fetchLeads } from "@/engine/leads";
import { getVertical } from "@/verticals";
import { db } from "./db";
import { deliveryEvent, sendPersonal } from "./email";
import { addBusinessDays, boroFromAddress, BOROS, isBusinessDay, nyParts, type Boro } from "./nyc";
import { coveredBoros } from "./partners";
import { postcardLog } from "./postcards";
import { seal } from "./seal";

// Outreach agent. Two campaigns:
//   partner  three emails to new pest control companies, offering each borough's restaurant quote
//            requests to one company; never emails anyone on the suppression list (earlier campaigns).
//   advice   one email, no follow-ups, to companies from the earlier campaigns, asking what would make
//            the product worth paying for; skips only people who opted out or bounced.
// Both stop on a reply (the inbox agent marks it), an unsubscribe, or a bounce.

export const ProspectInput = z.object({
  email: z.email().transform((e) => e.toLowerCase()),
  company: z.string().trim().min(2).max(120),
  contact: z.string().trim().max(80).optional().default(""),
  boro: z.enum(BOROS).optional(),
  source: z.string().trim().max(300).optional().default(""),
  campaign: z.enum(["partner", "advice"]).optional().default("partner"),
});
export type Campaign = "partner" | "advice";

export type ProspectStatus = "active" | "replied" | "unsubscribed" | "bounced" | "done";
export type Prospect = z.infer<typeof ProspectInput> & {
  status: ProspectStatus;
  step: number;
  nextAt: number;
  sent: { step: number; at: number; id?: string }[];
  createdAt: number;
  note?: string;
};

const FREEMAIL = new Set(["gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "aol.com", "icloud.com", "msn.com", "live.com", "verizon.net", "optonline.net"]);
/** False when the email's domain can't receive mail (no MX records), which would bounce. */
export async function acceptsMail(email: string) {
  try {
    return (await dns.resolveMx(email.split("@")[1] ?? "")).length > 0;
  } catch (e) {
    const code = (e as { code?: string }).code;
    return !(code === "ENOTFOUND" || code === "ENODATA" || code === "ESERVFAIL"); // unsure (timeout): don't block
  }
}

const domainOf = (email: string) => email.split("@")[1] ?? "";
const key = (email: string) => `prospect:${email.toLowerCase()}`;

/** Business days to wait before each email of a campaign. */
export const WAITS: Record<Campaign, number[]> = { partner: [0, 3, 5], advice: [0] };
const campaignOf = (p: { campaign?: Campaign }) => p.campaign ?? "partner";

/** People who unsubscribed or bounced: no campaign ever emails them. */
const optedOut = async () => new Set(await db.smembers("optout"));

export async function listProspects(): Promise<Prospect[]> {
  const emails = await db.smembers("prospects");
  return (await db.mget<Prospect>(emails.map(key))).filter((p): p is Prospect => !!p);
}

/** Emails and @domains never to contact (everyone from the earlier campaigns, unsubscribes, bounces). */
export async function suppress(entries: string[]) {
  for (const e of entries.map((x) => x.trim().toLowerCase()).filter(Boolean)) await db.sadd("suppress", e);
}

export async function isSuppressed(email: string, suppressed?: Set<string>) {
  const s = suppressed ?? new Set(await db.smembers("suppress"));
  const d = domainOf(email);
  return s.has(email) || (!FREEMAIL.has(d) && s.has(`@${d}`));
}

/** Adds new prospects, skipping duplicates by email and company domain, and anyone suppressed. */
export async function importProspects(rows: unknown[], now = Date.now()) {
  const existing = await listProspects();
  const suppressed = new Set(await db.smembers("suppress"));
  const optout = await optedOut();
  const emails = new Set(existing.map((p) => p.email));
  const domains = new Set(existing.map((p) => domainOf(p.email)).filter((d) => !FREEMAIL.has(d)));
  const companies = new Set(existing.map((p) => p.company.toLowerCase()));
  const added: string[] = [];
  const skipped: { row: unknown; reason: string }[] = [];
  for (const row of rows) {
    const parsed = ProspectInput.safeParse(row);
    if (!parsed.success) { skipped.push({ row, reason: parsed.error.issues[0]?.message ?? "invalid" }); continue; }
    const p = parsed.data;
    const d = domainOf(p.email);
    const reason = emails.has(p.email) ? "already a prospect"
      : !FREEMAIL.has(d) && domains.has(d) ? "same company domain already a prospect"
      : companies.has(p.company.toLowerCase()) ? "same company already a prospect"
      : optout.has(p.email) ? "opted out or bounced"
      : p.campaign === "partner" && (await isSuppressed(p.email, suppressed)) ? "suppressed (contacted before or unsubscribed)"
      : !(await acceptsMail(p.email)) ? "email domain can't receive mail (no MX records)" : null;
    if (reason) { skipped.push({ row: p.email, reason }); continue; }
    const prospect: Prospect = { ...p, status: "active", step: 0, nextAt: now, sent: [], createdAt: now };
    await db.set(key(p.email), prospect);
    await db.sadd("prospects", p.email);
    emails.add(p.email); domains.add(d); companies.add(p.company.toLowerCase());
    added.push(p.email);
  }
  return { added, skipped };
}

export async function setProspectStatus(email: string, status: ProspectStatus, note?: string) {
  const p = await db.get<Prospect>(key(email));
  if (!p) return null;
  const next = { ...p, status, note: note ?? p.note };
  await db.set(key(email), next);
  if (status === "unsubscribed" || status === "bounced") {
    await suppress([p.email]);
    await db.sadd("optout", p.email);
  }
  return next;
}

export const unsubscribeUrl = (email: string) =>
  `${process.env.NEXT_PUBLIC_SITE_URL ?? "https://getratsignal.com"}/api/unsubscribe?t=${encodeURIComponent(seal({ e: email }))}`;

export type Context = { counts: Partial<Record<Boro, number>>; cityCount: number; postcardsLive: boolean; taken: Boro[] };

/** Live, verifiable numbers for the emails: restaurants cited for pests in the last 30 days, by borough. */
export async function outreachContext(): Promise<Context> {
  const { leads } = await fetchLeads(getVertical("vermin"), "nyc", { days: 30, zips: [], revalidate: 3600 });
  const counts: Partial<Record<Boro, number>> = {};
  let cityCount = 0;
  for (const l of leads) {
    if (!l.categories.some((c) => ["rats", "mice", "roaches", "flies"].includes(c))) continue;
    cityCount++;
    const b = boroFromAddress(l.address);
    if (b) counts[b] = (counts[b] ?? 0) + 1;
  }
  const recent = (await postcardLog()).filter((r) => r.at > Date.now() - 14 * 86400_000);
  return { counts, cityCount, postcardsLive: recent.length > 0, taken: await coveredBoros() };
}

const FOOTER = (url: string) => `\n\n--\nRatSignal, 330 De Neve Drive, Los Angeles, CA 90024. Not interested? Unsubscribe: ${url}`;
const SIGNATURE = "Aahan Gandhi\nUCLA student, RatSignal\ngetratsignal.com";

export function renderEmail(p: Pick<Prospect, "email" | "contact" | "boro" | "step"> & { company?: string; campaign?: Campaign }, ctx: Context) {
  if (campaignOf(p) === "advice") return renderAdvice(p);
  const hi = `Hi ${p.contact?.split(" ")[0] || "there"},`;
  // Offer the prospect's own borough unless a partner already has it; otherwise talk about the city.
  const boro = p.boro && !ctx.taken.includes(p.boro) ? p.boro : null;
  const where = boro ?? "your part of the city";
  const n = boro ? ctx.counts[boro] ?? 0 : ctx.cityCount;
  const scope = boro ? `restaurants in ${boro}` : "New York City restaurants";
  const subject = boro ? `${boro} restaurants asking for an exterminator` : "NYC restaurants asking for an exterminator";
  const mailing = ctx.postcardsLive
    ? "We mail each newly cited restaurant a postcard offering a free quote from a licensed exterminator before its re-inspection."
    : "We're starting to mail newly cited restaurants a postcard offering a free quote from a licensed exterminator before their re-inspection.";
  const bodies = [
    `${hi}

I'm Aahan, a UCLA student who runs RatSignal. In the last 30 days, ${n} ${scope} were cited by the Health Department for rats, mice, roaches or flies.

${mailing} When an owner asks for one, we send the request to one pest control company in that borough.

I'm looking for that company for ${where}. You'd get the owner's name, phone number, address and what the inspector cited: someone who already asked for help, not a cold list. The first 2 requests are free, then $50 each, only for the ones you want. No contract.

Want them? Just reply "yes".

${SIGNATURE}`,
    `${hi}

Following up on my note from a few days ago. I'm still looking for one pest control company for ${where} to take restaurant quote requests. The first 2 are free.

Want them? A one-word reply is enough.

Aahan`,
    `${hi}

Last note from me. If restaurant work isn't a fit right now, no problem, and I won't email again. If you'd like the first 2 requests free when they come in, just reply "yes".

Aahan`,
  ];
  return { subject: p.step === 0 ? subject : `Re: ${subject}`, text: bodies[p.step] + FOOTER(unsubscribeUrl(p.email)) };
}

/** One email to a company from the earlier campaigns: ask for advice, not for the sale. */
function renderAdvice(p: { email: string; contact?: string; company?: string }) {
  const hi = p.contact ? `Hi ${p.contact.split(" ")[0]},` : p.company ? `Hi ${p.company} team,` : "Hi there,";
  const text = `${hi}

I emailed you this fall about RatSignal, restaurant inspection leads for pest control companies. I know I've emailed before, so this is one note with no follow-ups, and it isn't a pitch. Nobody bought it, and I'd like to understand why from people who actually do the work.

Two quick questions, if you have a minute:

1. When a restaurant is cited for pests, how does that job usually reach you, if at all? Or do you stay away from restaurant work?

2. If the owner of a cited restaurant asked for a quote, and we sent that request only to you, would it be worth paying for? If so, roughly how much per request?

Even a one-line answer helps a lot. And if you'd rather talk, I'm happy to call for 10 minutes.

Thanks,
${SIGNATURE}`;
  return { subject: "Quick question about restaurant pest jobs", text: text + FOOTER(unsubscribeUrl(p.email)) };
}

/** Sends the emails that are due, up to `max` per New York day, on business days between 9am and 5pm. */
export async function runOutreach(opts: { max: number; dryRun?: boolean; now?: number }) {
  const now = opts.now ?? Date.now();
  const { hour, date } = nyParts(now);
  const all = await listProspects();
  const summary = { sent: [] as { email: string; step: number }[], bounced: [] as string[], errors: [] as string[], note: "" };
  if (!isBusinessDay(now) || hour < 9 || hour >= 17) return { ...summary, note: "Outside New York business hours; nothing sent." };

  const counter = `outreach:sent:${date}`;
  let left = opts.max - ((await db.get<number>(counter)) ?? 0);
  const due = all.filter((p) => p.status === "active" && p.nextAt <= now).sort((a, b) => a.createdAt - b.createdAt);
  if (!due.length) return { ...summary, note: "No emails due." };
  const ctx = await outreachContext();
  const optout = await optedOut();

  for (const p of due) {
    if (left <= 0) break;
    const last = p.sent.at(-1);
    if (last?.id) {
      const event = await deliveryEvent(last.id);
      if (event === "bounced" || event === "complained") {
        summary.bounced.push(p.email);
        if (!opts.dryRun) await setProspectStatus(p.email, "bounced", event);
        continue;
      }
    }
    const blocked = optout.has(p.email) || (campaignOf(p) === "partner" && (await isSuppressed(p.email)));
    if (blocked) { if (!opts.dryRun) await setProspectStatus(p.email, "unsubscribed"); continue; }
    if (p.step === 0 && !(await acceptsMail(p.email))) {
      summary.bounced.push(p.email);
      if (!opts.dryRun) await setProspectStatus(p.email, "bounced", "no MX records");
      continue;
    }
    const { subject, text } = renderEmail(p, ctx);
    summary.sent.push({ email: p.email, step: p.step });
    left--;
    if (opts.dryRun) continue;
    try {
      const id = await sendPersonal({ to: p.email, subject, text, unsubscribeUrl: unsubscribeUrl(p.email) });
      const step = p.step + 1;
      const waits = WAITS[campaignOf(p)];
      const done = step >= waits.length;
      await db.set(key(p.email), {
        ...p, step, sent: [...p.sent, { step: p.step, at: now, id }],
        status: done ? "done" : "active", nextAt: done ? 0 : addBusinessDays(now, waits[step]),
      } satisfies Prospect);
      await db.set(counter, opts.max - left);
    } catch (e) {
      summary.sent.pop();
      summary.errors.push(`${p.email}: ${(e as Error).message}`);
    }
  }
  return summary;
}
