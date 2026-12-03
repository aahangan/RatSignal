import { Resend } from "resend";

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
const FROM = process.env.EMAIL_FROM ?? "RatSignal <alerts@getratsignal.com>";

export function emailConfigured() {
  return resend !== null;
}

export async function sendEmail(to: string, subject: string, html: string, opts: { replyTo?: string; text?: string } = {}) {
  if (!resend) {
    console.log(`[email disabled] to=${to} subject=${subject}`);
    return;
  }
  const { error } = await resend.emails.send({ from: FROM, to, subject, html, replyTo: opts.replyTo, text: opts.text });
  if (error) throw new Error(error.message);
}

export const adminEmails = () => (process.env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim()).filter(Boolean);

export async function emailAdmins(subject: string, html: string) {
  await Promise.all(adminEmails().map((to) => sendEmail(to, subject, html).catch((e) => console.error("admin email failed", e))));
}

/** A plain-text email from a person (outreach), with an unsubscribe header. Returns Resend's id. */
export async function sendPersonal(m: { to: string; subject: string; text: string; unsubscribeUrl: string }) {
  const from = process.env.OUTREACH_FROM ?? "Aahan Gandhi <aahan@getratsignal.com>";
  const replyTo = process.env.OUTREACH_REPLY_TO ?? process.env.ADMIN_REPLY_TO ?? "aahan@getratsignal.com";
  if (!resend) {
    console.log(`[email disabled] to=${m.to} subject=${m.subject}`);
    return undefined;
  }
  const { data, error } = await resend.emails.send({
    from, to: m.to, subject: m.subject, text: m.text, replyTo,
    headers: { "List-Unsubscribe": `<${m.unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  });
  if (error) throw new Error(error.message);
  return data?.id;
}

/** Resend's latest delivery event for an email ("delivered", "bounced", "complained", …). */
export async function deliveryEvent(id: string) {
  if (!resend) return undefined;
  const { data, error } = await resend.emails.get(id).catch((e: Error) => ({ data: null, error: { message: e.message } }));
  if (error) return `error: ${error.message}`;
  return (data as { last_event?: string } | null)?.last_event;
}

export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function layout(body: string) {
  return `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:600px;margin:auto;padding:24px;color:#18181b">
  <div style="font-weight:800;font-size:18px;margin-bottom:16px">Rat<span style="color:#e11d48">Signal</span></div>
  ${body}
  <p style="color:#71717a;font-size:12px;margin-top:32px">Source: public city health inspection records.</p>
</div>`;
}
