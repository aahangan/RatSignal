import QRCode from "qrcode";
import { decodeCode } from "@/lib/quotes";

// QR code image printed on each postcard, pointing at that restaurant's pre-filled quote page.
export async function GET(_req: Request, { params }: RouteContext<"/api/qr/[code]">) {
  const { code } = await params;
  if (!decodeCode(code)) return new Response("Not found", { status: 404 });
  const site = process.env.NEXT_PUBLIC_SITE_URL ?? "https://getratsignal.com";
  const png = await QRCode.toBuffer(`${site}/q/${code}`, { margin: 1, width: 600 });
  return new Response(new Uint8Array(png), { headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=31536000, immutable" } });
}
