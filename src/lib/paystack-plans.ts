// src/lib/paystack-plans.ts

export type PlanTier = "starter" | "growth" | "scale";
export type BillingInterval = "monthly" | "annual";
export type DisplayCurrency = "ZAR" | "USD";
export type CheckoutRegion = "za" | "international";

export interface PlanLimits {
  maxActiveInvoices: number | null; // null = unlimited
  csvImport: boolean;
  whatsappChase: boolean;
  multiStageEscalation: boolean;
  cashFlowForecasting: boolean;
  multiWorkspace: boolean;
}

export interface PlanDefinition {
  id: `${PlanTier}_${BillingInterval}`;
  tier: PlanTier;
  interval: BillingInterval;
  name: string;
  tagline: string;
  popular?: boolean;
  /** Exact ZAR amount billed per interval on Paystack */
  priceZar: number;
  /** Effective monthly ZAR amount for display */
  displayMonthlyZar: number;
  /** Approximate USD total per interval for international reference */
  approxUsdTotal: number;
  /** Effective monthly approximate USD amount for display */
  approxUsdMonthly: number;
  /** Paystack ZAR plan code (PLN_...) from server environment variables */
  planCode: string;
  /** Optional Paystack USD plan code (PLN_...) if USD settlement is enabled */
  usdPlanCode: string;
  limits: PlanLimits;
  features: string[];
}

export interface ResolvedCheckoutPlan {
  plan: PlanDefinition;
  planCode: string;
  chargeCurrency: DisplayCurrency;
  chargeAmountMajor: number;
  isPlanCodeConfigured: boolean;
}

const PLAN_BASE: Record<
  PlanTier,
  {
    name: string;
    tagline: string;
    popular?: boolean;
    limits: PlanLimits;
    features: string[];
    monthly: { zar: number; usd: number; envKey: string };
    annual: { zarTotal: number; zarMonthly: number; usdTotal: number; usdMonthly: number; envKey: string };
  }
> = {
  starter: {
    name: "Starter",
    tagline: "Essential invoice follow-ups for freelancers and solo operators.",
    limits: {
      maxActiveInvoices: 50,
      csvImport: false,
      whatsappChase: false,
      multiStageEscalation: false,
      cashFlowForecasting: false,
      multiWorkspace: false,
    },
    features: [
      "Automated & manual invoice reminders",
      "Hosted Paystack payment links",
      "Complete reminder audit log",
      "Up to 50 active invoices / month",
    ],
    monthly: { zar: 299, usd: 17, envKey: "PAYSTACK_PLAN_STARTER_MONTHLY" },
    annual: {
      zarTotal: 2988,
      zarMonthly: 249,
      usdTotal: 168,
      usdMonthly: 14,
      envKey: "PAYSTACK_PLAN_STARTER_ANNUAL",
    },
  },
  growth: {
    name: "Growth",
    tagline: "Automated multi-channel recovery for growing B2B teams.",
    popular: true,
    limits: {
      maxActiveInvoices: 500,
      csvImport: true,
      whatsappChase: true,
      multiStageEscalation: true,
      cashFlowForecasting: true,
      multiWorkspace: false,
    },
    features: [
      "Everything in Starter",
      "Multi-stage escalation sequences",
      "Bulk CSV invoice imports",
      "One-click WhatsApp chase links",
      "30/60/90-day cash flow forecasting",
    ],
    monthly: { zar: 799, usd: 44, envKey: "PAYSTACK_PLAN_GROWTH_MONTHLY" },
    annual: {
      zarTotal: 7788,
      zarMonthly: 649,
      usdTotal: 432,
      usdMonthly: 36,
      envKey: "PAYSTACK_PLAN_GROWTH_ANNUAL",
    },
  },
  scale: {
    name: "Scale",
    tagline: "High-volume collections across multiple entities or branches.",
    limits: {
      maxActiveInvoices: null,
      csvImport: true,
      whatsappChase: true,
      multiStageEscalation: true,
      cashFlowForecasting: true,
      multiWorkspace: true,
    },
    features: [
      "Everything in Growth",
      "Unlimited active invoices & clients",
      "Multiple workspaces & team roles",
      "Custom sender domains & branding",
      "Priority onboarding & support",
    ],
    monthly: { zar: 1799, usd: 99, envKey: "PAYSTACK_PLAN_SCALE_MONTHLY" },
    annual: {
      zarTotal: 17388,
      zarMonthly: 1449,
      usdTotal: 960,
      usdMonthly: 80,
      envKey: "PAYSTACK_PLAN_SCALE_ANNUAL",
    },
  },
};

function getPlanEnvCode(envVarName: string): string {
  return (process.env[envVarName] ?? "").trim();
}

export function buildPaystackPlans(): PlanDefinition[] {
  const tiers: PlanTier[] = ["starter", "growth", "scale"];
  const intervals: BillingInterval[] = ["monthly", "annual"];
  const plans: PlanDefinition[] = [];

  for (const tier of tiers) {
    const base = PLAN_BASE[tier];
    for (const interval of intervals) {
      const isAnnual = interval === "annual";
      const envKey = isAnnual ? base.annual.envKey : base.monthly.envKey;

      plans.push({
        id: `${tier}_${interval}`,
        tier,
        interval,
        name: base.name,
        tagline: base.tagline,
        popular: base.popular,
        priceZar: isAnnual ? base.annual.zarTotal : base.monthly.zar,
        displayMonthlyZar: isAnnual ? base.annual.zarMonthly : base.monthly.zar,
        approxUsdTotal: isAnnual ? base.annual.usdTotal : base.monthly.usd,
        approxUsdMonthly: isAnnual ? base.annual.usdMonthly : base.monthly.usd,
        planCode: getPlanEnvCode(envKey),
        usdPlanCode: getPlanEnvCode(`${envKey}_USD`),
        limits: { ...base.limits },
        features: [...base.features],
      });
    }
  }

  return plans;
}

export const PAYSTACK_PLANS: PlanDefinition[] = buildPaystackPlans();

export function getPlanByTierAndInterval(
  tier: PlanTier,
  interval: BillingInterval
): PlanDefinition | undefined {
  return buildPaystackPlans().find(
    (p) => p.tier === tier && p.interval === interval
  );
}

export function resolveCheckoutPlan(
  tier: PlanTier,
  interval: BillingInterval,
  region: CheckoutRegion = "za"
): ResolvedCheckoutPlan | null {
  const plan = getPlanByTierAndInterval(tier, interval);
  if (!plan) return null;

  // Use dedicated USD plan if configured; otherwise fall back to ZAR plan so Paystack never rejects currency mismatch
  if (region === "international" && plan.usdPlanCode.length > 0) {
    return {
      plan,
      planCode: plan.usdPlanCode,
      chargeCurrency: "USD",
      chargeAmountMajor: plan.approxUsdTotal,
      isPlanCodeConfigured: true,
    };
  }

  return {
    plan,
    planCode: plan.planCode,
    chargeCurrency: "ZAR",
    chargeAmountMajor: plan.priceZar,
    isPlanCodeConfigured: plan.planCode.length > 0,
  };
}

export function getPlanByCode(planCode?: string | null): PlanDefinition | null {
  const normalized = planCode?.trim();
  if (!normalized) return null;
  return (
    buildPaystackPlans().find(
      (p) =>
        (p.planCode.length > 0 && p.planCode === normalized) ||
        (p.usdPlanCode.length > 0 && p.usdPlanCode === normalized)
    ) ?? null
  );
}

export function formatZar(amount: number): string {
  return `R ${amount.toLocaleString("en-ZA")}`;
}

export function formatApproxUsd(amount: number): string {
  return `~$${amount.toLocaleString("en-US")}`;
}