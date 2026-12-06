import { timingSafeEqual } from "crypto";
import { hasAdminSecret, notFound } from "@/lib/adminAuth";
import { runAgents } from "@/lib/agents";

export const maxDuration = 300;

// Daily run of the postcard and outreach agents. Vercel Cron calls GET on weekday mornings (vercel.json);
// admins and the manual GitHub workflow call POST.
//   ?only=postcards|outreach   run one agent
//   ?dryRun=1                  report what would happen; sends and mails nothing
export async function POST(req: Request) {
  if (!hasAdminSecret(req)) return notFound();
  const params = new URL(req.url).searchParams;
  const only = params.get("only");
  const result = await runAgents({
    only: only === "postcards" || only === "outreach" ? only : undefined,
    dryRun: params.get("dryRun") === "1",
  });
  return Response.json(result);
}

// Vercel Cron: GET with `Authorization: Bearer <CRON_SECRET>`.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  if (!secret || given.length !== secret.length || !timingSafeEqual(Buffer.from(given), Buffer.from(secret))) return notFound();
  return Response.json(await runAgents());
}
