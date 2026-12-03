import { fetchLeads } from "@/engine/leads";
import type { Lead } from "@/engine/schema";
import { getVertical } from "@/verticals";
import { db } from "./db";
import { boroFromAddress, nyParts, type Boro } from "./nyc";
import { coveredBoros } from "./partners";
import { prettyPhone, twilioFrom } from "./phone";
import { encodeCode } from "./quotes";

// Marketing agent: mails a postcard (Lob) to each restaurant newly cited for pests in a borough a
// partner covers. The card's QR code opens that restaurant's pre-filled quote page.

const SITE = () => process.env.NEXT_PUBLIC_SITE_URL ?? "https://getratsignal.com";
const FROM = { name: "RatSignal", address_line1: "330 De Neve Drive", address_city: "Los Angeles", address_state: "CA", address_zip: "90024" };
export const COST_PER_CARD = 0.91;

// Chains have corporate pest contracts; a local owner is who reads the mail and decides.
const CHAINS = /\b(mcdonald|subway|dunkin|starbucks|burger king|wendy|popeyes|kfc|taco bell|chipotle|domino|papa john|pizza hut|panera|chick-fil-a|shake shack|sweetgreen|le pain quotidien|chuck e\. cheese|ihop|potbelly|paris baguette|insomnia cookies|checkers|white castle|applebee|crumbl|playa bowls|just salad|dig inn|pret a manger|five guys|baskin|krispy|wingstop|jamba|tim hortons|7-eleven|carrot express|joe & the juice|bareburger|chopt|cava|dos toros|pinkberry|auntie anne)\b/i;
const PESTS = ["rats", "mice", "roaches", "flies"];

// Lead text arrives HTML-escaped ("Chicken &amp; Burger"); decode before re-escaping for the card.
export const unescapeHtml = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e]!);
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
export const titleCase = (s: string) => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s/&(-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()) : s);
const fmtDate = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "long", day: "numeric" });

export type Card = { id: string; camis: string; code: string; name: string; street: string; city: string; zip: string; boro: Boro; date: string; pests: string[]; closed: boolean; heat: number };

export const isChain = (name: string) => CHAINS.test(unescapeHtml(name));

export function toCard(l: Lead): Card | null {
  const boro = boroFromAddress(unescapeHtml(l.address));
  const camis = l.id.replace("nyc:", "");
  const code = encodeCode(camis);
  if (!boro || !code || !l.zip) return null;
  return {
    id: l.id, camis, code, boro, zip: l.zip, date: l.date, closed: l.closed, heat: l.heat,
    name: titleCase(unescapeHtml(l.name)),
    street: titleCase(unescapeHtml(l.address).replace(/\s+(Manhattan|Brooklyn|Queens|Bronx|Staten Island)$/i, "")),
    city: boro === "Manhattan" ? "New York" : boro,
    pests: l.categories.filter((c) => PESTS.includes(c)),
  };
}

/** Restaurants worth a card: newly cited for pests, not chains, not already mailed, hottest first. */
export async function candidates(opts: { days: number; boros: Boro[] | null }): Promise<Card[]> {
  const { leads } = await fetchLeads(getVertical("vermin"), "nyc", { days: opts.days, zips: [], fresh: true });
  const cards = leads.filter((l) => !isChain(l.name)).map(toCard).filter((c): c is Card => !!c && c.pests.length > 0);
  const mailed = new Set(await db.smembers("postcards:mailed"));
  return cards.filter((c) => !mailed.has(c.id) && (!opts.boros || opts.boros.includes(c.boro))).sort((a, b) => b.heat - a.heat);
}

export function render(c: Card) {
  const url = `${SITE()}/q/${c.code}`;
  const phone = twilioFrom() ? prettyPhone(twilioFrom()) : null;
  const front = `<html><body style="margin:0;width:6.25in;height:4.25in;font-family:Helvetica,Arial,sans-serif;background:#18181b;color:#fff">
  <div style="padding:0.45in 0.5in">
    <div style="font-size:16px;font-weight:800;letter-spacing:0.5px">Rat<span style="color:#f43f5e">Signal</span></div>
    <div style="margin-top:0.35in;font-size:34px;font-weight:800;line-height:1.1">Re-inspection coming?<br>Don't fail it twice.</div>
    <div style="margin-top:0.2in;font-size:16px;line-height:1.4;color:#d4d4d8">${esc(c.name)} was cited for ${esc(c.pests.join(" and "))} on ${fmtDate(c.date)}.<br>Get a free quote from a licensed NYC exterminator.</div>
  </div></body></html>`;
  const back = `<html><body style="margin:0;width:6.25in;height:4.25in;font-family:Helvetica,Arial,sans-serif;color:#18181b">
  <div style="position:absolute;left:0.4in;top:0.4in;width:2.9in">
    <div style="font-size:17px;font-weight:800;line-height:1.2">Free pest control quote before your re-inspection</div>
    <div style="margin-top:10px;font-size:11.5px;line-height:1.45">Scan the code or visit the link. It takes 20 seconds, and a licensed, insured NYC pest control company will call you within one business day. No obligation.</div>
    <img src="${SITE()}/api/qr/${c.code}" style="margin-top:12px;width:1.1in;height:1.1in">
    <div style="margin-top:6px;font-size:12px;font-weight:700">${url.replace(/^https?:\/\//, "")}</div>
    ${phone ? `<div style="margin-top:4px;font-size:12px">or call ${phone}</div>` : ""}
    <div style="margin-top:10px;font-size:7.5px;color:#71717a;line-height:1.3">RatSignal is independent and not affiliated with the NYC Department of Health. Citation details come from public city inspection records.</div>
  </div></body></html>`;
  const to = { name: "Owner or Manager", company: c.name.slice(0, 40), address_line1: c.street.slice(0, 64), address_city: c.city, address_state: "NY", address_zip: c.zip };
  return { url, front, back, to };
}

export type MailRecord = { id: string; name: string; boro: Boro; code: string; lobId: string; at: number; date: string };

export const lobMode = () => {
  const k = process.env.LOB_API_KEY ?? "";
  return !k ? "off" : k.startsWith("test_") ? "test" : "live";
};

/** Mails up to `max` cards. Without a Lob key, or with dryRun, only returns what it would mail. */
export async function runPostcards(opts: { max: number; days?: number; dryRun?: boolean }) {
  const boros = await coveredBoros();
  const mode = lobMode();
  if (!boros.length) return { mode, boros, picked: [] as Card[], mailed: [] as MailRecord[], errors: [] as string[], note: "No active partner, so no postcards." };
  const picked = (await candidates({ days: opts.days ?? 7, boros })).slice(0, opts.max);
  const mailed: MailRecord[] = [];
  const errors: string[] = [];
  if (mode === "off" || opts.dryRun) return { mode, boros, picked, mailed, errors, note: mode === "off" ? "LOB_API_KEY is not set." : "Dry run." };

  const key = process.env.LOB_API_KEY!;
  for (const c of picked) {
    if (mode === "live" && !(await db.claim(`postcard:${c.id}`, "1"))) continue; // another run got it
    const { to, front, back } = render(c);
    const res = await fetch("https://api.lob.com/v1/postcards", {
      method: "POST",
      headers: { Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ description: `RatSignal ${c.camis}`, to, from: FROM, front, back, size: "4x6", use_type: "marketing", metadata: { camis: c.camis } }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      errors.push(`${c.name}: ${body?.error?.message ?? res.status}`);
      if (mode === "live") await db.del(`postcard:${c.id}`);
      continue;
    }
    const rec: MailRecord = { id: c.id, name: c.name, boro: c.boro, code: c.code, lobId: body.id, at: Date.now(), date: nyParts(Date.now()).date };
    mailed.push(rec);
    if (mode === "live") {
      await db.sadd("postcards:mailed", c.id);
      const log = (await db.get<MailRecord[]>("postcards:log")) ?? [];
      await db.set("postcards:log", [rec, ...log].slice(0, 2000));
    }
  }
  return { mode, boros, picked, mailed, errors, note: mode === "test" ? "Lob test key: proofs only, nothing mailed." : "" };
}

export const postcardLog = async () => (await db.get<MailRecord[]>("postcards:log")) ?? [];
