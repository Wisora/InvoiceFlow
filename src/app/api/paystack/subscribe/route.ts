import { NextResponse } from "next/server";
import {
  resolveCheckoutPlan,
  type BillingInterval,
  type CheckoutRegion,
  type DisplayCurrency,
  type PlanTier,
} from "@/lib/paystack-plans";

export const dynamic = "force-dynamic";

interface SubscribeRequestBody {
  email?: string;
  organizationId?: string;
  tier?: PlanTier;
  interval?: BillingInterval;
  currency?: DisplayCurrency;
  checkoutRegion?: CheckoutRegion;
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
    const region: CheckoutRegion =
      body.checkoutRegion === "international" || body.currency === "USD"
        ? "international"
        : "za";

    if (!email || !organizationId || !tier || !interval) {
      return NextResponse.json(
        { error: "Invalid subscription selection." },
        { status: 400 }
      );
    }

    const resolved = resolveCheckoutPlan(tier, interval, region);
    if (!resolved) {
      return NextResponse.json(
        { error: "Unknown plan tier or interval." },
        { status: 400 }
      );
    }

    if (!resolved.planCode) {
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
        amount: Math.round(resolved.chargeAmountMajor * 100),
        currency: resolved.chargeCurrency,
        plan: resolved.planCode,
        callback_url: `${appUrl}/dashboard?tab=billing&status=verifying`,
        metadata: {
          organization_id: organizationId,
          tier,
          interval,
          checkout_region: region,
          display_currency:
            body.currency ?? (region === "international" ? "USD" : "ZAR"),
          charged_currency: resolved.chargeCurrency,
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
        region,
        planCode: resolved.planCode,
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