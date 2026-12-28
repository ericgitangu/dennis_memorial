import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as sendOtp } from "@/app/api/auth/send-otp/route";
import { POST as verifyOtp } from "@/app/api/auth/verify-otp/route";
import { otpStore } from "@/lib/auth-store";
import { POST as stkPush } from "@/app/api/mpesa/stk-push/route";
import { resetLimits } from "@/lib/guards";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

// A number on the route's committee list.
const phone = "+254710526821";
const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("http://app.test/api", {
    method: "POST",
    headers: { host: "app.test", ...headers },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  resetLimits();
  otpStore.clear();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubEnv("AFRICAS_TALKING_API_KEY", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("send-otp", () => {
  it("never returns the code in production without an SMS key", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const res = await sendOtp(post({ phone }));
    expect(res.status).toBe(503);
    expect(await res.json()).not.toHaveProperty("otp");
  });

  it("stops sending at the limit but still lets a pending code be entered", async () => {
    for (let i = 0; i < 3; i++) expect((await sendOtp(post({ phone }))).status).toBe(200);
    const capped = await sendOtp(post({ phone }));
    expect(capped.status).toBe(200);
    expect(await capped.json()).not.toHaveProperty("otp");
    otpStore.clear();
    expect((await sendOtp(post({ phone }))).status).toBe(429);
  });

  it("refuses a foreign origin", async () => {
    const res = await sendOtp(post({ phone }, { origin: "https://evil.example" }));
    expect(res.status).toBe(403);
  });
});

describe("stk-push", () => {
  it("requires a committee session", async () => {
    expect((await stkPush(post({ phone, amount: 10 }))).status).toBe(401);
  });
});

describe("verify-otp", () => {
  const guess = (otp: string) => verifyOtp(post({ phone, otp }));

  it("does not count attempts when no code is pending", async () => {
    for (let i = 0; i < 20; i++) expect((await guess("000000")).status).toBe(401);
    const { otp } = await (await sendOtp(post({ phone }))).json();
    expect((await guess(otp)).status).toBe(200);
  });

  it("limits one source without discarding the member's code", async () => {
    await sendOtp(post({ phone }));
    for (let i = 0; i < 5; i++) expect((await guess("000000")).status).toBe(401);
    expect((await guess("000000")).status).toBe(429);
    expect(otpStore.has(phone)).toBe(true);
  });

  it("discards the code after ten wrong guesses", async () => {
    await sendOtp(post({ phone }));
    for (let i = 0; i < 10; i++) {
      if (i === 5) resetLimits(); // a second source
      await guess("000000");
    }
    expect(otpStore.has(phone)).toBe(false);
  });
});
