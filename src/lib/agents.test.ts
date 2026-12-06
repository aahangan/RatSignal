import { describe, expect, it } from "vitest";
import { addBusinessDays, boroFromAddress, boroFromZip, nyParts } from "./nyc";
import { decideRoute } from "./partners";
import { toE164, twilioSignature, wantsHuman } from "./phone";
import { renderEmail, type Context } from "./prospects";
import { isChain, titleCase, unescapeHtml } from "./postcards";

describe("nyc", () => {
  it("maps zips to boroughs", () => {
    expect(boroFromZip("618 St Johns Place, 11238")).toBe("Brooklyn");
    expect(boroFromZip("10036")).toBe("Manhattan");
    expect(boroFromZip("11355")).toBe("Queens");
    expect(boroFromZip("10467")).toBe("Bronx");
    expect(boroFromZip("10314")).toBe("Staten Island");
    expect(boroFromZip("60614")).toBeNull();
    expect(boroFromAddress("286 UTICA AVENUE Brooklyn")).toBe("Brooklyn");
  });
  it("skips weekends when adding business days", () => {
    const friday = Date.parse("2026-12-04T15:00:00Z");
    expect(nyParts(friday).weekday).toBe(5);
    expect(nyParts(addBusinessDays(friday, 1)).date).toBe("2026-12-07");
    expect(nyParts(addBusinessDays(friday, 3)).date).toBe("2026-12-09");
    expect(addBusinessDays(friday, 0)).toBe(friday);
  });
});

describe("delivery", () => {
  it("sends free first, then credit, then holds", () => {
    expect(decideRoute(null)).toBe("none");
    expect(decideRoute({ freeLeft: 1, credits: 0 })).toBe("free");
    expect(decideRoute({ freeLeft: 0, credits: 3 })).toBe("credit");
    expect(decideRoute({ freeLeft: 0, credits: 0 })).toBe("hold");
  });
});

describe("phone", () => {
  it("normalizes US numbers", () => {
    expect(toE164("(718) 555-0123")).toBe("+17185550123");
    expect(toE164("1-718-555-0123")).toBe("+17185550123");
    expect(toE164("555-0123")).toBeNull();
  });
  it("computes Twilio's documented example signature", () => {
    // https://www.twilio.com/docs/usage/security#validating-requests
    const sig = twilioSignature("12345", "https://mycompany.com/myapp.php?foo=1&bar=2", {
      CallSid: "CA1234567890ABCDE", Caller: "+12349013030", Digits: "1234", From: "+12349013030", To: "+18005551212",
    });
    expect(sig).toBe("0/KCTR6DLpKmkAf8muzZqo1nDgQ=");
  });
  it("understands yes / connect / 1", () => {
    expect(wantsHuman("1")).toBe(true);
    expect(wantsHuman(undefined, "Yes please")).toBe(true);
    expect(wantsHuman(undefined, "no thanks")).toBe(false);
    expect(wantsHuman("2")).toBe(false);
  });
});

describe("outreach email", () => {
  const ctx: Context = { counts: { Queens: 41, Brooklyn: 30 }, cityCount: 150, postcardsLive: false, taken: ["Brooklyn"] };
  it("uses the borough's own verified count and an unsubscribe footer", () => {
    const e = renderEmail({ email: "a@b.com", contact: "Maria Lopez", boro: "Queens", step: 0 }, ctx);
    expect(e.subject).toBe("Queens restaurants asking for an exterminator");
    expect(e.text).toContain("Hi Maria,");
    expect(e.text).toContain("41 restaurants in Queens");
    expect(e.text).toContain("We're starting to mail");
    expect(e.text).toMatch(/Unsubscribe: https?:\/\/.+\/api\/unsubscribe\?t=/);
    expect(e.text).toContain("330 De Neve Drive");
  });
  it("doesn't offer a borough a partner already has", () => {
    const e = renderEmail({ email: "a@b.com", contact: "", boro: "Brooklyn", step: 0 }, ctx);
    expect(e.text).toContain("150 New York City restaurants");
    expect(e.text).not.toContain("for Brooklyn");
  });
  it("says postcards are going out only once they are", () => {
    expect(renderEmail({ email: "a@b.com", contact: "", step: 0 }, { ...ctx, postcardsLive: true }).text).toContain("We mail each newly cited restaurant");
  });
  it("threads follow-ups", () => {
    expect(renderEmail({ email: "a@b.com", contact: "", boro: "Queens", step: 2 }, ctx).subject).toBe("Re: Queens restaurants asking for an exterminator");
  });
});

describe("postcards", () => {
  it("cleans names and skips chains", () => {
    expect(titleCase(unescapeHtml("KENNEDY CHICKEN &amp; BURGER"))).toBe("Kennedy Chicken & Burger");
    expect(isChain("CARROT EXPRESS")).toBe(true);
    expect(isChain("DOSA HUTT")).toBe(false);
  });
});

describe("mail check", () => {
  it("rejects domains that can't receive mail", async () => {
    const { acceptsMail } = await import("./prospects");
    expect(await acceptsMail("nobody@this-domain-does-not-exist-ratsignal-test.com")).toBe(false);
    expect(await acceptsMail("someone@gmail.com")).toBe(true);
  });
});

describe("advice email", () => {
  it("asks two questions, promises no follow-ups, and carries an unsubscribe link", () => {
    const ctx: Context = { counts: {}, cityCount: 0, postcardsLive: false, taken: [] };
    const e = renderEmail({ email: "a@b.com", contact: "", company: "Ecowise Pest Control", boro: undefined, step: 0, campaign: "advice" }, ctx);
    expect(e.subject).toBe("Quick question about restaurant pest jobs");
    expect(e.text).toContain("Hi Ecowise Pest Control team,");
    expect(e.text).toContain("no follow-ups");
    expect(e.text).toContain("1. When a restaurant is cited");
    expect(e.text).toContain("2. If the owner");
    expect(e.text).toMatch(/Unsubscribe: https?:\/\//);
  });
});
