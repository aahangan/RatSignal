import { z } from "zod";
import { db } from "./db";
import { BOROS, type Boro } from "./nyc";

// Pest control companies that buy restaurant quote requests, one per borough. The delivery agent
// routes each request to the partner covering its borough; the postcard agent only mails where one exists.

export const PartnerInput = z.object({
  id: z.string().regex(/^[a-z0-9-]{2,40}$/),
  company: z.string().trim().min(2).max(120),
  contact: z.string().trim().max(80).default(""),
  email: z.email(),
  /** E.164, e.g. +17185550123. Restaurants who ask to talk now are connected here. */
  phone: z.string().regex(/^\+1\d{10}$/).optional(),
  boros: z.array(z.enum(BOROS)).min(1),
  /** Requests still free under the intro offer. */
  freeLeft: z.number().int().min(0).default(2),
  /** Paid-for requests not yet delivered. */
  credits: z.number().int().min(0).default(0),
  price: z.number().int().min(0).default(50),
  active: z.boolean().default(true),
});
export type Partner = z.infer<typeof PartnerInput> & { createdAt: number; delivered: number };

export async function listPartners(): Promise<Partner[]> {
  const ids = await db.smembers("partners");
  return (await db.mget<Partner>(ids.map((id) => `partner:${id}`))).filter((p): p is Partner => !!p);
}

export async function savePartner(input: z.input<typeof PartnerInput>): Promise<Partner> {
  const parsed = PartnerInput.parse(input);
  const existing = await db.get<Partner>(`partner:${parsed.id}`);
  const partner: Partner = { createdAt: Date.now(), delivered: 0, ...existing, ...parsed };
  await db.set(`partner:${partner.id}`, partner);
  await db.sadd("partners", partner.id);
  return partner;
}

export const getPartner = (id: string) => db.get<Partner>(`partner:${id}`);

export const updatePartner =(p: Partner) => db.set(`partner:${p.id}`, p);

export async function partnerFor(boro: Boro | null) {
  if (!boro) return null;
  return (await listPartners()).find((p) => p.active && p.boros.includes(boro)) ?? null;
}

export async function coveredBoros(): Promise<Boro[]> {
  return [...new Set((await listPartners()).filter((p) => p.active).flatMap((p) => p.boros))];
}

export type RouteDecision = "free" | "credit" | "hold" | "none";

/** What to do with a new request for this partner: send it free, against credit, hold it for payment, or nobody covers it. */
export function decideRoute(p: Pick<Partner, "freeLeft" | "credits"> | null): RouteDecision {
  if (!p) return "none";
  if (p.freeLeft > 0) return "free";
  if (p.credits > 0) return "credit";
  return "hold";
}
