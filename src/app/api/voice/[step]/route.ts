import { emailAdmins, escapeHtml, layout } from "@/lib/email";
import { getPartner } from "@/lib/partners";
import { attr, ownerPhone, prettyPhone, say, twilioFrom, twiml, validTwilioRequest, voiceUrl, wantsHuman } from "@/lib/phone";
import { getQuote, updateQuote } from "@/lib/quotes";

// Twilio webhooks for the phone agent. Steps:
//   lead     outbound call to a restaurant that just asked for a quote
//   connect  their answer: connect them to the partner (or OWNER_PHONE), or say goodbye
//   inbound  someone calls the number on the postcard
//   choice   their answer to the inbound menu
//   missed   the person we dialed didn't pick up: take a voicemail
//   voicemail  Twilio's transcription of that voicemail, emailed to the admins

const BYE = say("No problem. A licensed exterminator will call you within one business day. Goodbye.");

function dial(number: string, q?: string) {
  const action = attr(voiceUrl("missed", q ? { q } : {}));
  return `${say("Connecting you now. One moment.")}<Dial callerId="${attr(twilioFrom())}" timeout="20" action="${action}" method="POST">${attr(number)}</Dial>`;
}

const voicemail = (q?: string) =>
  `${say("Sorry, nobody could pick up. Please leave your name, your restaurant, and the best number to reach you after the tone, and we'll call you back today.")}` +
  `<Record maxLength="90" playBeep="true" transcribe="true" transcribeCallback="${attr(voiceUrl("voicemail", q ? { q } : {}))}"/>`;

export async function POST(req: Request, { params }: RouteContext<"/api/voice/[step]">) {
  const { step } = await params;
  const url = new URL(req.url);
  const form = Object.fromEntries([...(await req.formData()).entries()].map(([k, v]) => [k, String(v)]));
  const publicUrl = voiceUrl(step, Object.fromEntries(url.searchParams));
  if (!validTwilioRequest(publicUrl, form, req.headers.get("x-twilio-signature"))) return new Response("Forbidden", { status: 403 });

  const qid = url.searchParams.get("q") ?? undefined;
  const quote = qid ? await getQuote(qid) : null;
  const partner = quote?.partner ? await getPartner(quote.partner) : null;

  switch (step) {
    case "lead": {
      if (!quote) return twiml("<Hangup/>");
      const who = partner ? `${partner.company}, a licensed exterminator,` : "A licensed exterminator";
      return twiml(
        `<Gather input="speech dtmf" numDigits="1" timeout="6" speechTimeout="auto" hints="yes, connect, now, no, later" action="${attr(voiceUrl("connect", { q: quote.id }))}" method="POST">` +
          say(`Hi, this is an automated assistant calling for Rat Signal about the free pest control quote you just asked for, for ${quote.restaurant}. ` +
            `${who} will call you within one business day. If you'd like to talk to someone right now, press 1 or say "connect". Otherwise, you can hang up.`) +
          `</Gather>${BYE}`,
      );
    }
    case "connect": {
      if (!wantsHuman(form.Digits, form.SpeechResult)) return twiml(`${BYE}<Hangup/>`);
      const number = partner?.phone ?? ownerPhone();
      if (!number) return twiml(voicemail(qid));
      if (quote) await updateQuote({ ...quote, connectedTo: partner?.phone ? partner.id : "owner" });
      return twiml(dial(number, qid));
    }
    case "inbound":
      return twiml(
        `<Gather input="speech dtmf" numDigits="1" timeout="6" speechTimeout="auto" hints="yes, connect, message" action="${attr(voiceUrl("choice"))}" method="POST">` +
          say("Thanks for calling Rat Signal. We connect New York restaurants with licensed exterminators for a free quote before a health inspection. " +
            "To talk to someone now, press 1 or say \"connect\". To leave a message, press 2.") +
          `</Gather>${voicemail()}`,
      );
    case "choice":
      return twiml(wantsHuman(form.Digits, form.SpeechResult) && ownerPhone() ? dial(ownerPhone()) : voicemail());
    case "missed":
      return twiml(form.DialCallStatus === "completed" ? "<Hangup/>" : voicemail(qid));
    case "voicemail": {
      const from = form.From ? prettyPhone(form.From) : "unknown number";
      await emailAdmins(`Voicemail from ${from}${quote ? ` (${quote.restaurant})` : ""}`, layout(`
        <p><b>Voicemail from ${escapeHtml(from)}</b>${quote ? ` about the quote request from ${escapeHtml(quote.restaurant)}` : ""}.</p>
        <p>${escapeHtml(form.TranscriptionText || "(no transcription)")}</p>
        ${form.RecordingUrl ? `<p><a href="${escapeHtml(form.RecordingUrl)}">Listen to the recording</a></p>` : ""}`));
      return new Response(null, { status: 204 });
    }
    default:
      return new Response("Not found", { status: 404 });
  }
}
