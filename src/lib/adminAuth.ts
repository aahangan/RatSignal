import { timingSafeEqual } from "crypto";
import { currentAccount, isAdmin } from "./accounts";

/** True if the request carries `Authorization: Bearer <ADMIN_SECRET>`. */
export function hasAdminSecret(req: Request) {
  const secret = process.env.ADMIN_SECRET;
  const given = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  return !!secret && given.length === secret.length && timingSafeEqual(Buffer.from(given), Buffer.from(secret));
}

/** The admin secret, or a signed-in admin's session. */
export async function adminRequest(req: Request) {
  return hasAdminSecret(req) || isAdmin(await currentAccount());
}

export const notFound = () => Response.json({ error: "Not found" }, { status: 404 });
