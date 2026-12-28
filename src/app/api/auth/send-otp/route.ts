import { NextResponse } from "next/server";
import crypto from "crypto";
import { otpStore, type CommitteeMember } from "@/lib/auth-store";
import { clientIp, consume, originAllowed, readSmallJson } from "@/lib/guards";

// Hardcoded committee whitelist
const COMMITTEE_WHITELIST: CommitteeMember[] = [
  { phone: "+254710526821", name: "Gideon Tipaya", role: "organizer" },
  { phone: "+254737492018", name: "Gideon Tipaya", role: "organizer" }, // alt number
  { phone: "+254716114924", name: "Mugo Cuzo", role: "family" },
  { phone: "+254796113193", name: "Mugo Cuzo", role: "family" }, // alt number
  { phone: "+254721355854", name: "Lelit Kiok", role: "family" },
  { phone: "+254717114868", name: "Serea Sekento", role: "family" },
  { phone: "+254727443333", name: "Jacqueline Monana", role: "organizer" },
  { phone: "+254708078997", name: "Eric Gitangu", role: "organizer" }, // also Edward Gitangu
  { phone: "+254728298076", name: "Kenneth Sekento", role: "family" },
  { phone: "+254720554505", name: "Eric Sekento", role: "organizer" },
];

function normalizePhone(phone: string): string {
  let p = phone.replace(/[\s\-()]/g, "");
  if (p.startsWith("07")) p = "+254" + p.slice(1);
  if (p.startsWith("254")) p = "+" + p;
  return p;
}

function generateOtp(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

function hashOtp(otp: string): string {
  return crypto.createHash("sha256").update(otp).digest("hex");
}

async function sendSms(phone: string, message: string): Promise<boolean> {
  const apiKey = process.env.AFRICAS_TALKING_API_KEY;
  const username = process.env.AFRICAS_TALKING_USERNAME || "sandbox";

  if (!apiKey) {
    console.log(`[OTP] SMS to ${phone}: ${message}`);
    return true;
  }

  const baseUrl =
    username === "sandbox"
      ? "https://api.sandbox.africastalking.com/version1/messaging"
      : "https://api.africastalking.com/version1/messaging";

  const res = await fetch(baseUrl, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      apiKey,
    },
    body: new URLSearchParams({
      username,
      to: phone,
      message,
      from: "",
    }),
  });

  return res.ok;
}

export function findMember(phone: string): CommitteeMember | undefined {
  const normalized = normalizePhone(phone);
  return COMMITTEE_WHITELIST.find((m) => m.phone === normalized);
}

export async function POST(request: Request) {
  try {
    if (!originAllowed(request.headers)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const phone = (await readSmallJson(request))?.phone;

    if (typeof phone !== "string" || !phone) {
      return NextResponse.json({ error: "Phone number is required" }, { status: 400 });
    }

    const normalized = normalizePhone(phone);

    if (!normalized.startsWith("+254") || normalized.length !== 13) {
      return NextResponse.json(
        { error: "Invalid phone number. Must be a valid Kenyan number." },
        { status: 400 },
      );
    }

    // Check against whitelist
    const member = findMember(normalized);

    if (!member) {
      return NextResponse.json(
        {
          error: "ACCESS_DENIED",
          message: "This phone number is not authorized for committee access.",
        },
        { status: 403 },
      );
    }

    // Without an SMS key the code is echoed to the caller. That is for local
    // development only: in production it would hand anyone a committee login.
    const smsConfigured = !!process.env.AFRICAS_TALKING_API_KEY;
    if (!smsConfigured && process.env.NODE_ENV === "production") {
      return NextResponse.json(
        { error: "SMS sign-in is not available. Please contact an organizer." },
        { status: 503 },
      );
    }

    // Counted only for listed numbers: rejected requests send nothing.
    const HOUR = 60 * 60 * 1000;
    const ip = clientIp(request.headers);
    const allowed = consume([
      { key: `otp:ip:${ip}`, max: 6, windowMs: HOUR / 4 },
      // Tight per source; looser per phone so one stranger cannot use it all up.
      { key: `otp:phone:${normalized}:${ip}`, max: 3, windowMs: HOUR / 4 },
      { key: `otp:phone:${normalized}`, max: 10, windowMs: HOUR },
      { key: "otp:global:hour", max: 30, windowMs: HOUR },
      { key: "otp:global:day", max: 100, windowMs: 24 * HOUR },
    ]);
    if (!allowed) {
      // A live code was already texted: let the member go on and enter it.
      const pending = otpStore.get(normalized);
      if (pending && pending.expiresAt > Date.now()) {
        return NextResponse.json({
          success: true,
          message: "A code was already sent. Enter the latest SMS.",
          memberName: member.name,
        });
      }
      return NextResponse.json(
        { error: "Too many code requests. Please wait and try again." },
        { status: 429 },
      );
    }

    // Generate OTP and store
    const otp = generateOtp();
    const otpHash = hashOtp(otp);
    const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes

    otpStore.set(normalized, { otpHash, expiresAt, verified: false });

    // Send SMS
    const sent = await sendSms(
      normalized,
      `Your Denis Sekento Memorial verification code is: ${otp}. Valid for 10 minutes.`,
    );

    if (!sent) {
      otpStore.delete(normalized);
      return NextResponse.json({ error: "Failed to send SMS. Please try again." }, { status: 500 });
    }

    console.log(`[OTP] Sent to ${member.name} (${normalized})`);

    return NextResponse.json({
      success: true,
      message: smsConfigured ? "Verification code sent via SMS" : "Verification code generated",
      memberName: member.name,
      // When no SMS provider is configured, return OTP directly so members can still authenticate
      ...(!smsConfigured && { otp }),
    });
  } catch (err) {
    console.error("[OTP] Error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
