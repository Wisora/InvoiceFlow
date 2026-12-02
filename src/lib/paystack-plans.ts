// src/lib/paystack-plans.ts

export type PlanTier = "starter" | "growth" | "scale";
export type BillingInterval = "monthly" | "annual";
export type DisplayCurrency = "ZAR" | "USD";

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
  /** Paystack plan code (PLN_...) from server environment variables */
  planCode: string;
  limits: {
    maxActiveInvoices: number | null; // null = unlimited
    csvImport: boolean;
    whatsappChase: boolean;
    multiStageEscalation: boolean;
    cashFlowForecasting: boolean;
    multiWorkspace: boolean;
  };
  features: string[];
}

function getPlanEnvCode(envVarName: string): string {
  return (process.env[envVarName] ?? "").trim();
}

export function buildPaystackPlans(): PlanDefinition[] {
  return [
    {
      id: "starter_monthly",
      tier: "starter",
      interval: "monthly",
      name: "Starter",
      tagline: "Essential invoice follow-ups for freelancers and solo operators.",
      priceZar: 299,
      displayMonthlyZar: 299,
      approxUsdTotal: 17,
      approxUsdMonthly: 17,
      planCode: getPlanEnvCode("PAYSTACK_PLAN_STARTER_MONTHLY"),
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
    },
    {
      id: "starter_annual",
      tier: "starter",
      interval: "annual",
      name: "Starter",
      tagline: "Essential invoice follow-ups for freelancers and solo operators.",
      priceZar: 2988,
      displayMonthlyZar: 249,
      approxUsdTotal: 168,
      approxUsdMonthly: 14,
      planCode: getPlanEnvCode("PAYSTACK_PLAN_STARTER_ANNUAL"),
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
    },
    {
      id: "growth_monthly",
      tier: "growth",
      interval: "monthly",
      name: "Growth",
      tagline: "Automated multi-channel recovery for growing B2B teams.",
      popular: true,
      priceZar: 799,
      displayMonthlyZar: 799,
      approxUsdTotal: 44,
      approxUsdMonthly: 44,
      planCode: getPlanEnvCode("PAYSTACK_PLAN_GROWTH_MONTHLY"),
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
    },
    {
      id: "growth_annual",
      tier: "growth",
      interval: "annual",
      name: "Growth",
      tagline: "Automated multi-channel recovery for growing B2B teams.",
      popular: true,
      priceZar: 7788,
      displayMonthlyZar: 649,
      approxUsdTotal: 432,
      approxUsdMonthly: 36,
      planCode: getPlanEnvCode("PAYSTACK_PLAN_GROWTH_ANNUAL"),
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
    },
    {
      id: "scale_monthly",
      tier: "scale",
      interval: "monthly",
      name: "Scale",
      tagline: "High-volume collections across multiple entities or branches.",
      priceZar: 1799,
      displayMonthlyZar: 1799,
      approxUsdTotal: 99,
      approxUsdMonthly: 99,
      planCode: getPlanEnvCode("PAYSTACK_PLAN_SCALE_MONTHLY"),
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
    },
    {
      id: "scale_annual",
      tier: "scale",
      interval: "annual",
      name: "Scale",
      tagline: "High-volume collections across multiple entities or branches.",
      priceZar: 17388,
      displayMonthlyZar: 1449,
      approxUsdTotal: 960,
      approxUsdMonthly: 80,
      planCode: getPlanEnvCode("PAYSTACK_PLAN_SCALE_ANNUAL"),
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
    },
  ];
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

export function getPlanByCode(planCode?: string | null): PlanDefinition | null {
  const normalized = planCode?.trim();
  if (!normalized) return null;
  return (
    buildPaystackPlans().find(
      (p) => p.planCode.length > 0 && p.planCode === normalized
    ) ?? null
  );
}

export function formatZar(amount: number): string {
  return `R ${amount.toLocaleString("en-ZA")}`;
}

export function formatApproxUsd(amount: number): string {
  return `~$${amount.toLocaleString("en-US")}`;
}