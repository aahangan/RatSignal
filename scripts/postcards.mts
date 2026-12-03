// Preview the postcard agent's picks locally (it never mails from here; production mails via /api/agents/run).
//
//   npx tsx scripts/postcards.mts [--days 7] [--max 20] [--boro Brooklyn]
import { candidates, render } from "../src/lib/postcards";
import { BOROS, type Boro } from "../src/lib/nyc";

const args = process.argv.slice(2);
const arg = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
const boro = BOROS.find((b) => b.toLowerCase() === arg("--boro")?.toLowerCase()) as Boro | undefined;
const cards = await candidates({ days: Number(arg("--days") ?? 7), boros: boro ? [boro] : null });
const max = Number(arg("--max") ?? 20);

console.log(`${cards.length} restaurants to mail${boro ? ` in ${boro}` : ""}; showing ${Math.min(max, cards.length)}`);
for (const c of cards.slice(0, max)) {
  console.log(`- ${c.name} | ${c.street}, ${c.city} ${c.zip} | cited ${c.date} for ${c.pests.join(" and ")}${c.closed ? " | CLOSED" : ""} | heat ${c.heat} | ${render(c).url}`);
}
