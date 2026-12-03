import { createHmac, timingSafeEqual } from "crypto";
import { nyParts } from "./nyc";

// Phone agent on Twilio (plain REST + TwiML, no SDK). It calls restaurants who just asked for a quote
// and answers calls to the number on the postcards, connecting people who want a human to a partner
// or to OWNER_PHONE. Nothing happens until TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM are set.

const sid = () => process.env.TWILIO_ACCOUNT_SID ?? "";
const token = () => process.env.TWILIO_AUTH_TOKEN ?? "";
export const twilioFrom = () => process.env.TWILIO_FROM ?? "";
export const ownerPhone = () => process.env.OWNER_PHONE ?? "";
export const phoneConfigured = () => !!(sid() && token() && twilioFrom());

export function toE164(raw?: string) {
  const d = (raw ?? "").replace(/\D/g, "");
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith("1")) return `+${d}`;
  return null;
}

export const prettyPhone = (e164: string) => {
  const d = e164.replace(/\D/g, "").slice(-10);
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
};

/** Automated calls only between 10am and 8pm New York time (well inside the legal 8am-9pm window). */
export const callingHours = (now = Date.now()) => { const h = nyParts(now).hour; return h >= 10 && h < 20; };

/** Public URL Twilio calls back on. The same string is used to verify Twilio's signature. */
export const voiceUrl = (step: string, params: Record<string, string> = {}) => {
  const qs = new URLSearchParams(params).toString();
  return `${process.env.NEXT_PUBLIC_SITE_URL ?? "https://getratsignal.com"}/api/voice/${step}${qs ? `?${qs}` : ""}`;
};

export async function placeCall(to: string, url: string) {
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid()}/Calls.json`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${sid()}:${token()}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ To: to, From: twilioFrom(), Url: url, Method: "POST" }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Twilio ${res.status}: ${body?.message ?? "call failed"}`);
  return body.sid as string;
}

/** Twilio's X-Twilio-Signature: base64 HMAC-SHA1 of the URL plus the POST params sorted by name. */
export function twilioSignature(authToken: string, url: string, params: Record<string, string>) {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  return createHmac("sha1", authToken).update(data).digest("base64");
}

export function validTwilioRequest(url: string, params: Record<string, string>, signature: string | null) {
  if (!token() || !signature) return false;
  const expected = Buffer.from(twilioSignature(token(), url, params));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
export const say = (text: string) => `<Say voice="Polly.Joanna">${xml(text)}</Say>`;
export const attr = xml;
export const twiml = (inner: string) =>
  new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`, { headers: { "Content-Type": "text/xml" } });

/** Did the caller ask to talk to someone? (keypad 1, or words like "yes", "connect", "now") */
export const wantsHuman = (digits?: string, speech?: string) =>
  digits === "1" || /\b(yes|yeah|yep|sure|connect|now|talk|person|someone|human|ok(ay)?)\b/i.test(speech ?? "");
