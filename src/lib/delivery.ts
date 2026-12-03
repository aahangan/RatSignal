import { formatPhone } from "./cities";
import { emailAdmins, escapeHtml, layout, sendEmail } from "./email";
import { boroFromZip } from "./nyc";
import { decideRoute, partnerFor, updatePartner, type Partner } from "./partners";
import { callingHours, phoneConfigured, placeCall, toE164, voiceUrl } from "./phone";
import { lookupRestaurant, updateQuote, type Quote } from "./quotes";

// Delivery agent: the moment a restaurant asks for a quote, route it to the partner covering its
// borough, confirm with the restaurant, call them if the phone agent is on, and tell the admins.

const table = (rows: [string, string][]) =>
  `<table cellpadding="4">${rows.map(([k, v]) => `<tr><td style="color:#71717a">${k}</td><td>${escapeHtml(v)}</td></tr>`).join("")}</table>`;

function details(q: Quote): [string, string][] {
  const phone = formatPhone(q.phone.replace(/\D/g, "").slice(-10)) ?? q.phone;
  return [
    ["Restaurant", q.restaurant], ["Address", q.address || "–"], ["Contact", q.contactName], ["Phone", phone],
    ["Email", q.email || "–"], ["Pests", q.pests.join(", ") || "not specified"],
    ["Re-inspection", { "this-week": "within a week", later: "later", unknown: "not sure" }[q.timing]],
    ["City record", q.camis ? `https://data.cityofnewyork.us/resource/43nn-pn8j.json?camis=${q.camis}` : "–"],
  ];
}

export async function routeQuote(q: Quote): Promise<Quote> {
  const boro = boroFromZip(q.address) ?? (q.camis ? boroFromZip((await lookupRestaurant(q.camis).catch(() => null))?.zip) : null);
  const partner = await partnerFor(boro);
  const decision = decideRoute(partner);
  const routed: Quote = { ...q, boro: boro ?? undefined, partner: partner?.id, routedAt: Date.now() };

  if (partner && (decision === "free" || decision === "credit")) {
    if (decision === "free") partner.freeLeft -= 1;
    else partner.credits -= 1;
    partner.delivered += 1;
    await updatePartner(partner);
    Object.assign(routed, { status: "sent", billing: decision });
    await sendEmail(partner.email, `New quote request: ${q.restaurant} (${boro})`, layout(`
      <p>A ${escapeHtml(boro ?? "")} restaurant just asked for a pest control quote. Please call them within one business day: that's what they were promised.</p>
      ${table(details(q))}
      <p>${decision === "free" ? `This one is free (${partner.freeLeft} free left).` : `Covered by your prepaid requests (${partner.credits} left).`}
      If it's a bad request (wrong number, not a restaurant, outside your area), reply and you won't be charged.</p>`),
      { replyTo: process.env.ADMIN_REPLY_TO });
  } else if (partner) {
    routed.status = "held";
    await sendEmail(partner.email, `New ${boro} restaurant request waiting`, layout(`
      <p>A ${escapeHtml(boro ?? "")} restaurant cited for ${escapeHtml(q.pests.join(", ") || "pests")} just asked for a quote.
      Your free requests are used up, so reply "buy" and I'll send the owner's details as soon as the $${partner.price} is paid.</p>`),
      { replyTo: process.env.ADMIN_REPLY_TO });
  } else {
    routed.status = "unrouted";
  }
  await updateQuote(routed);

  if (q.email) await sendEmail(q.email, "Your free pest control quote", layout(confirmation(q, routed.status === "sent" ? partner : null))).catch(() => {});
  if (phoneConfigured() && callingHours()) {
    const to = toE164(q.phone);
    if (to) routed.callSid = await placeCall(to, voiceUrl("lead", { q: q.id })).catch((e) => (console.error(e), undefined));
    if (routed.callSid) await updateQuote(routed);
  }

  const headline = {
    sent: `Sent to ${partner?.company} (${routed.billing === "free" ? `free, ${partner?.freeLeft} left` : `credit, ${partner?.credits} left`}).`,
    held: `<b>Held</b>: ${partner?.company} has no free requests or credit left. Collect $${partner?.price} or call the restaurant yourself.`,
    unrouted: `<b>No partner covers ${escapeHtml(boro ?? "this area")}.</b> Call the restaurant or find a partner today.`,
  }[routed.status as "sent" | "held" | "unrouted"];
  await emailAdmins(`Quote request: ${q.restaurant}${boro ? ` (${boro})` : ""}`, layout(`<p>${headline}${routed.callSid ? " The phone agent is calling them now." : ""}</p>${table(details(q))}`));
  return routed;
}

function confirmation(q: Quote, partner: Partner | null) {
  const who = partner ? `${escapeHtml(partner.company)}, a licensed NYC pest control company,` : "A licensed NYC pest control company";
  return `<p>Hi ${escapeHtml(q.contactName.split(" ")[0])},</p>
    <p>Thanks for asking for a quote for ${escapeHtml(q.restaurant)}. ${who} will call you at ${escapeHtml(q.phone)} within one business day.</p>
    <p>If anything changes, just reply to this email.</p><p>RatSignal</p>
    <p style="color:#71717a;font-size:12px">RatSignal is independent and not affiliated with the NYC Department of Health.</p>`;
}
