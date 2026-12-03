import { z } from "zod";
import { adminRequest, notFound } from "@/lib/adminAuth";
import { snapshot } from "@/lib/agents";
import { PartnerInput, savePartner } from "@/lib/partners";
import { deliveryEvent } from "@/lib/email";
import { importProspects, listProspects, setProspectStatus, suppress } from "@/lib/prospects";

// Control panel for the agents (used by the scheduled inbox and prospector agents and by admins).
//   GET                                   status snapshot (+ ?prospects=1 for the full prospect list, ?delivery=1 for each last email's delivery status)
//   POST {action:"import", rows:[…]}      add pest companies to the outreach queue
//   POST {action:"status", email, status, note?}   e.g. mark a prospect "replied" so the sequence stops
//   POST {action:"suppress", entries:[…]} never email these addresses or @domains
//   POST {action:"partner", partner:{…}}  add or update a partner
export async function GET(req: Request) {
  if (!(await adminRequest(req))) return notFound();
  const params = new URL(req.url).searchParams;
  const list = params.get("prospects") === "1" || params.get("delivery") === "1" ? await listProspects() : null;
  const delivery = params.get("delivery") === "1" && list
    ? await Promise.all(list.filter((p) => p.sent.at(-1)?.id).map(async (p) => ({ email: p.email, step: p.sent.at(-1)!.step + 1, event: await deliveryEvent(p.sent.at(-1)!.id!) ?? "unknown" })))
    : undefined;
  return Response.json({ ...(await snapshot()), ...(params.get("prospects") === "1" ? { prospectList: list } : {}), ...(delivery ? { delivery } : {}) });
}

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("import"), rows: z.array(z.unknown()).max(500) }),
  z.object({ action: z.literal("status"), email: z.email(), status: z.enum(["active", "replied", "unsubscribed", "bounced", "done"]), note: z.string().max(500).optional() }),
  z.object({ action: z.literal("suppress"), entries: z.array(z.string().max(254)).max(2000) }),
  z.object({ action: z.literal("partner"), partner: PartnerInput }),
]);

export async function POST(req: Request) {
  if (!(await adminRequest(req))) return notFound();
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: parsed.error.issues.slice(0, 5) }, { status: 400 });
  const b = parsed.data;
  switch (b.action) {
    case "import": return Response.json(await importProspects(b.rows));
    case "status": {
      const p = await setProspectStatus(b.email.toLowerCase(), b.status, b.note);
      return p ? Response.json({ ok: true, prospect: p }) : notFound();
    }
    case "suppress": await suppress(b.entries); return Response.json({ ok: true, count: b.entries.length });
    case "partner": return Response.json({ ok: true, partner: await savePartner(b.partner) });
  }
}
