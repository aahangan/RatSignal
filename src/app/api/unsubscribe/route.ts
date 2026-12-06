import { db } from "@/lib/db";
import { setProspectStatus, suppress } from "@/lib/prospects";
import { unseal } from "@/lib/seal";

// One-click unsubscribe for outreach emails: GET from the link in the footer, POST from mail clients
// that honor List-Unsubscribe-Post (RFC 8058).
async function unsubscribe(req: Request) {
  const token = new URL(req.url).searchParams.get("t");
  const email = unseal<{ e: string }>(token)?.e;
  if (!email) return new Response("This unsubscribe link isn't valid.", { status: 400 });
  await suppress([email]);
  await db.sadd("optout", email.toLowerCase());
  await setProspectStatus(email, "unsubscribed");
  return new Response(
    `<!doctype html><meta name="viewport" content="width=device-width"><title>Unsubscribed</title>
     <body style="font-family:system-ui;max-width:480px;margin:15vh auto;padding:0 16px;color:#18181b">
     <h1 style="font-size:22px">You're unsubscribed.</h1><p>RatSignal won't email ${email.replace(/[<>&"]/g, "")} again. Sorry for the bother.</p></body>`,
    { headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

export const GET = unsubscribe;
export const POST = unsubscribe;
