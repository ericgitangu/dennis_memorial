import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { sessionStore } from "@/lib/auth-store";
import { consume, originAllowed, readSmallJson } from "@/lib/guards";
import { initiateStkPush } from "@/lib/mpesa";
import { createServerClient } from "@/lib/supabase";

export async function POST(request: Request) {
  try {
    // The only caller is the committee contributions page. An STK push prompts
    // an arbitrary phone, so it needs a signed-in member.
    const token = (await cookies()).get("committee_session")?.value;
    const session = token ? sessionStore.get(token) : undefined;
    if (!session || session.expiresAt < Date.now()) {
      return NextResponse.json({ error: "Please sign in again." }, { status: 401 });
    }
    if (!originAllowed(request.headers)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const body = await readSmallJson(request);
    const phone = body?.phone;
    const amount = body?.amount;
    const name = typeof body?.name === "string" ? body.name.slice(0, 100) : null;

    if (typeof phone !== "string" || !phone || typeof amount !== "number" || !(amount >= 1 && amount <= 150_000)) {
      return NextResponse.json({ error: "Invalid phone or amount" }, { status: 400 });
    }

    const allowed = consume([
      { key: `stk:member:${session.phone}`, max: 5, windowMs: 10 * 60 * 1000 },
      { key: "stk:global", max: 30, windowMs: 60 * 60 * 1000 },
    ]);
    if (!allowed) {
      return NextResponse.json({ error: "Too many payment requests. Please wait." }, { status: 429 });
    }

    const supabase = createServerClient();

    // Initiate STK Push via Daraja API
    const result = await initiateStkPush(phone, amount);

    if (result.ResponseCode !== "0") {
      return NextResponse.json(
        { error: result.ResponseDescription || "STK Push failed" },
        { status: 502 },
      );
    }

    // Store pending contribution in Supabase
    await supabase.from("contributions").insert({
      phone,
      amount,
      checkout_request_id: result.CheckoutRequestID,
      contributor_name: name || null,
      status: "pending",
    });

    // Log to audit
    await supabase.from("audit_log").insert({
      user_identifier: phone,
      action: "stk_push_initiated",
      section: "contributions",
      details: {
        amount,
        checkoutRequestId: result.CheckoutRequestID,
        merchantRequestId: result.MerchantRequestID,
      },
    });

    return NextResponse.json({
      success: true,
      message: result.CustomerMessage || "Check your phone for the M-Pesa prompt",
      checkoutRequestId: result.CheckoutRequestID,
    });
  } catch (err) {
    console.error("[M-Pesa] STK Push error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Internal server error" },
      { status: 500 },
    );
  }
}
