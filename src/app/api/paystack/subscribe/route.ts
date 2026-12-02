import { NextResponse } from "next/server";
import {
  getPlanByTierAndInterval,
  type BillingInterval,
  type PlanTier,
} from "@/lib/paystack-plans";

export const dynamic = "force-dynamic";

interface SubscribeRequestBody {
  email?: string;
  organizationId?: string;
  tier?: PlanTier;
  interval?: BillingInterval;
}

export async function POST(req: Request) {
  try {
    const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
    if (!secretKey || secretKey.includes("your_paystack_secret_key")) {
      return NextResponse.json(
        { error: "PAYSTACK_SECRET_KEY is not configured." },
        { status: 500 }
      );
    }

    const body = (await req.json()) as SubscribeRequestBody;
    const email = body.email?.trim().toLowerCase();
    const organizationId = body.organizationId?.trim();
    const tier = body.tier;
    const interval = body.interval;

    if (!email || !organizationId || !tier || !interval) {
      return NextResponse.json(
        { error: "Invalid subscription selection." },
        { status: 400 }
      );
    }

    const selected = getPlanByTierAndInterval(tier, interval);
    if (!selected) {
      return NextResponse.json(
        { error: "Unknown plan tier or interval." },
        { status: 400 }
      );
    }

    const planCode = selected.planCode?.trim();
    if (!planCode) {
      return NextResponse.json(
        { error: `Plan code not configured for ${tier} (${interval}).` },
        { status: 500 }
      );
    }

    const appUrl = (
      process.env.NEXT_PUBLIC_APP_URL || "https://invoiceflow.wisorainnovations.com"
    ).replace(/\/+$/, "");

    const res = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email,
        amount: Math.round(selected.priceZar * 100), // Paystack expects ZAR in minor units (cents)
        currency: "ZAR",
        plan: planCode,
        callback_url: `${appUrl}/dashboard?tab=billing&status=verifying`,
        metadata: {
          organization_id: organizationId,
          tier,
          interval,
        },
      }),
    });

    const data = await res.json();
    if (!res.ok || !data?.status || !data?.data?.authorization_url) {
      console.error("[paystack/subscribe] Paystack initialize failed:", {
        status: res.status,
        message: data?.message,
        organizationId,
        tier,
        interval,
        planCode,
      });
      return NextResponse.json(
        { error: data?.message || "Failed to initialize Paystack checkout." },
        { status: 502 }
      );
    }

    return NextResponse.json({
      authorization_url: data.data.authorization_url,
      reference: data.data.reference,
    });
  } catch (err) {
    console.error("[paystack/subscribe] Unexpected error:", err);
    return NextResponse.json({ error: "Unexpected server error." }, { status: 500 });
  }
}