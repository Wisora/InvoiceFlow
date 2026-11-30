"use client";

import React, { useState } from "react";
import { Check, Loader2, Globe, Sparkles } from "lucide-react";

export type PlanTier = "starter" | "growth" | "scale";
export type BillingInterval = "monthly" | "annual";
export type DisplayCurrency = "ZAR" | "USD";

interface PricingSectionProps {
  userEmail: string;
  organizationId: string;
  currentTier?: PlanTier | null;
}

interface TierCardData {
  tier: PlanTier;
  name: string;
  tagline: string;
  popular?: boolean;
  pricing: {
    monthly: {
      zarMonthly: number;
      zarBilled: number;
      usdMonthly: number;
      usdBilled: number;
    };
    annual: {
      zarMonthly: number;
      zarBilled: number;
      usdMonthly: number;
      usdBilled: number;
    };
  };
  features: string[];
}

const PRICING_TIERS: TierCardData[] = [
  {
    tier: "starter",
    name: "Starter",
    tagline: "Essential invoice follow-ups for freelancers and solo operators.",
    pricing: {
      monthly: { zarMonthly: 299, zarBilled: 299, usdMonthly: 17, usdBilled: 17 },
      annual: { zarMonthly: 249, zarBilled: 2988, usdMonthly: 14, usdBilled: 168 },
    },
    features: [
      "Automated & manual invoice reminders",
      "Hosted Paystack payment links",
      "Complete reminder audit log",
      "Up to 50 active invoices / month",
    ],
  },
  {
    tier: "growth",
    name: "Growth",
    tagline: "Automated multi-channel recovery for growing B2B teams.",
    popular: true,
    pricing: {
      monthly: { zarMonthly: 799, zarBilled: 799, usdMonthly: 44, usdBilled: 44 },
      annual: { zarMonthly: 649, zarBilled: 7788, usdMonthly: 36, usdBilled: 432 },
    },
    features: [
      "Everything in Starter",
      "Multi-stage escalation sequences",
      "Bulk CSV invoice imports",
      "One-click WhatsApp chase links",
      "30/60/90-day cash flow forecasting",
    ],
  },
  {
    tier: "scale",
    name: "Scale",
    tagline: "High-volume collections across multiple entities or branches.",
    pricing: {
      monthly: { zarMonthly: 1799, zarBilled: 1799, usdMonthly: 99, usdBilled: 99 },
      annual: { zarMonthly: 1449, zarBilled: 17388, usdMonthly: 80, usdBilled: 960 },
    },
    features: [
      "Everything in Growth",
      "Unlimited active invoices & clients",
      "Multiple workspaces & team roles",
      "Custom sender domains & branding",
      "Priority onboarding & support",
    ],
  },
];

function formatZar(amount: number) {
  return `R ${amount.toLocaleString("en-ZA")}`;
}

function formatUsd(amount: number) {
  return `~$${amount.toLocaleString("en-US")}`;
}

export function PricingSection({
  userEmail,
  organizationId,
  currentTier = null,
}: PricingSectionProps) {
  const [interval, setInterval] = useState<BillingInterval>("monthly");
  const [currency, setCurrency] = useState<DisplayCurrency>("ZAR");
  const [loadingTier, setLoadingTier] = useState<PlanTier | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSubscribe(tier: PlanTier) {
    setError(null);
    setLoadingTier(tier);

    try {
      const response = await fetch("/api/paystack/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: userEmail,
          organizationId,
          tier,
          interval,
        }),
      });

      const data = await response.json();

      if (!response.ok || !data.authorization_url) {
        throw new Error(data.error || "Could not start Paystack checkout.");
      }

      window.location.href = data.authorization_url;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unexpected checkout error.");
      setLoadingTier(null);
    }
  }

  return (
    <section className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:px-8">
      {/* Header & Controls */}
      <div className="flex flex-col items-center text-center">
        <h2 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
          Recover overdue invoices faster
        </h2>
        <p className="mt-3 max-w-2xl text-base text-slate-600">
          Choose the plan that fits your receivables volume. Upgrade, downgrade, or cancel anytime.
        </p>

        {/* Controls Row: Billing Interval + Currency Switcher */}
        <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
          {/* Monthly / Annual Toggle */}
          <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setInterval("monthly")}
              className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
                interval === "monthly"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setInterval("annual")}
              className={`flex items-center gap-1.5 rounded-lg px-4 py-2 text-sm font-medium transition ${
                interval === "annual"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Annual
              <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-700">
                Save ~18%
              </span>
            </button>
          </div>

          {/* ZAR / ~USD Switcher */}
          <div
            className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-100 p-1"
            role="group"
            aria-label="Display currency"
          >
            <button
              type="button"
              onClick={() => setCurrency("ZAR")}
              className={`rounded-lg px-3 py-2 text-sm font-medium transition ${
                currency === "ZAR"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              ZAR (R)
            </button>
            <button
              type="button"
              onClick={() => setCurrency("USD")}
              className={`flex items-center gap-1 rounded-lg px-3 py-2 text-sm font-medium transition ${
                currency === "USD"
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Globe className="h-3.5 w-3.5" />
              ~USD ($)
            </button>
          </div>
        </div>

        {/* International Billing Transparency Note */}
        {currency === "USD" && (
          <p className="mt-3 text-xs text-slate-500">
            Approximate USD estimates shown for international convenience. All cards are securely
            billed in <span className="font-medium text-slate-700">ZAR</span> via Paystack.
          </p>
        )}
      </div>

      {/* Error Banner */}
      {error && (
        <div className="mx-auto mt-6 max-w-xl rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-center text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Pricing Cards Grid */}
      <div className="mt-10 grid grid-cols-1 gap-8 lg:grid-cols-3">
        {PRICING_TIERS.map((plan) => {
          const activePrice = plan.pricing[interval];
          const isCurrent = currentTier === plan.tier;
          const isLoading = loadingTier === plan.tier;

          const primaryDisplay =
            currency === "ZAR"
              ? formatZar(activePrice.zarMonthly)
              : formatUsd(activePrice.usdMonthly);

          const secondaryDisplay =
            currency === "ZAR"
              ? `${formatUsd(activePrice.usdMonthly)} USD`
              : `${formatZar(activePrice.zarMonthly)} ZAR`;

          const annualBilledNote =
            interval === "annual"
              ? currency === "ZAR"
                ? `Billed ${formatZar(activePrice.zarBilled)} yearly`
                : `Billed ${formatZar(activePrice.zarBilled)} ZAR/yr (${formatUsd(activePrice.usdBilled)})`
              : "Billed monthly in ZAR";

          return (
            <div
              key={plan.tier}
              className={`relative flex flex-col justify-between rounded-2xl border p-8 transition ${
                plan.popular
                  ? "border-slate-900 bg-white shadow-xl ring-1 ring-slate-900"
                  : "border-slate-200 bg-white shadow-sm"
              }`}
            >
              {plan.popular && (
                <div className="absolute -top-3.5 left-1/2 -translate-x-1/2">
                  <span className="inline-flex items-center gap-1 rounded-full bg-slate-900 px-3 py-1 text-xs font-semibold text-white">
                    <Sparkles className="h-3 w-3" />
                    Most Popular
                  </span>
                </div>
              )}

              <div>
                <h3 className="text-xl font-semibold text-slate-900">{plan.name}</h3>
                <p className="mt-2 min-h-[40px] text-sm text-slate-600">{plan.tagline}</p>

                <div className="mt-6 border-b border-slate-100 pb-6">
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-4xl font-bold tracking-tight text-slate-900">
                      {primaryDisplay}
                    </span>
                    <span className="text-sm font-medium text-slate-500">/ month</span>
                  </div>

                  <p className="mt-1.5 text-xs font-medium text-slate-500">
                    {secondaryDisplay} · {annualBilledNote}
                  </p>
                </div>

                <ul className="mt-6 space-y-3.5">
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex items-start gap-3 text-sm text-slate-700">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <button
                type="button"
                disabled={isCurrent || loadingTier !== null}
                onClick={() => handleSubscribe(plan.tier)}
                className={`mt-8 flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold transition ${
                  isCurrent
                    ? "cursor-default border border-slate-200 bg-slate-100 text-slate-500"
                    : plan.popular
                      ? "bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-60"
                      : "border border-slate-300 bg-white text-slate-900 hover:bg-slate-50 disabled:opacity-60"
                }`}
              >
                {isLoading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Redirecting to Paystack...
                  </>
                ) : isCurrent ? (
                  "Current Plan"
                ) : (
                  `Get Started with ${plan.name}`
                )}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}