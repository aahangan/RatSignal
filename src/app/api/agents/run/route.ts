import { hasAdminSecret, notFound } from "@/lib/adminAuth";
import { runAgents } from "@/lib/agents";

export const maxDuration = 300;

// Daily run of the postcard and outreach agents (GitHub Actions calls this on weekday mornings).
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
