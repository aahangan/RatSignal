import { after } from "next/server";
import { allow, clientIp } from "@/lib/db";
import { routeQuote } from "@/lib/delivery";
import { QuoteInput, saveQuote } from "@/lib/quotes";

export const maxDuration = 60;

// A restaurant asks for a pest control quote. Saved at once; the delivery agent routes it after the response.
export async function POST(req: Request) {
  if (!(await allow(`quote:${clientIp(req)}`, 5, 3600))) {
    return Response.json({ error: "Too many requests. Please try again later." }, { status: 429 });
  }
  const parsed = QuoteInput.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: parsed.error.issues[0]?.message ?? "Please check the form" }, { status: 400 });
  }
  if (parsed.data.website) return Response.json({ ok: true }); // bot filled the honeypot

  const q = await saveQuote(parsed.data);
  after(() => routeQuote(q).catch((e) => console.error("routeQuote failed", q.id, e)));
  return Response.json({ ok: true });
}
