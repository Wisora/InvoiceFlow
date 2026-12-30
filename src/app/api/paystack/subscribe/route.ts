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

const VALID_TIERS = new Set<PlanTier>(["starter", "growth", "scale"]);
const VALID_INTERVALS = new Set<BillingInterval>(["monthly", "annual"]);

export async function POST(req: Request) {
  try {
    const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
    if (!secretKey || secretKey.includes("your_paystack_secret_key")) {
      return NextResponse.json(
        { error: "PAYSTACK_SECRET_KEY is not configured." },
        { status: 500 }
      );
    }

    let body: SubscribeRequestBody;
    try {
      body = (await req.json()) as SubscribeRequestBody;
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    const email = body.email?.trim().toLowerCase();
    const organizationId = body.organizationId?.trim();
    const tier = body.tier;
    const interval = body.interval;

    if (!email || !email.includes("@") || !organizationId) {
      return NextResponse.json(
        { error: "Valid email and organizationId are required." },
        { status: 400 }
      );
    }

    if (!tier || !VALID_TIERS.has(tier) || !interval || !VALID_INTERVALS.has(interval)) {
      return NextResponse.json(
        { error: "Invalid subscription plan tier or billing interval." },
        { status: 400 }
      );
    }

    const region: CheckoutRegion =
      body.checkoutRegion === "international" || body.currency === "USD"
        ? "international"
        : "za";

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

    const amountMinor = Math.round(resolved.chargeAmountMajor * 100);
    if (!Number.isFinite(amountMinor) || amountMinor <= 0) {
      return NextResponse.json(
        { error: "Invalid checkout amount." },
        { status: 400 }
      );
    }

    const res = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email,
        amount: amountMinor,
        currency: resolved.chargeCurrency,
        plan: resolved.planCode,
        callback_url: `${appUrl}/dashboard?tab=billing&status=verifying`,
        metadata: {
          organization_id: organizationId,
          tier,
          interval,
          checkout_region: region,
          display_currency:
            body.currency === "USD" || body.currency === "ZAR"
              ? body.currency
              : region === "international"
                ? "USD"
                : "ZAR",
          charged_currency: resolved.chargeCurrency,
        },
      }),
    });

    let data: {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string; reference?: string };
    } = {};
    try {
      data = (await res.json()) as typeof data;
    } catch {
      data = {};
    }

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