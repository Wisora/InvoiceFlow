import type { SupabaseClient } from '@supabase/supabase-js';
import {
  PAYSTACK_PLANS,
  type PlanDefinition,
  type PlanTier,
} from '@/lib/paystack-plans';

export interface OrganizationPlanRow {
  id: string;
  plan_tier?: PlanTier | null;
  subscription_status?: string | null;
}

export type ReminderMode = 'manual' | 'automated';

export type EnforcementErrorCode =
  | 'PLAN_REQUIRED'
  | 'SUBSCRIPTION_INACTIVE'
  | 'ACTIVE_INVOICE_LIMIT_REACHED'
  | 'CSV_IMPORT_NOT_ALLOWED'
  | 'AUTOMATED_CHASER_LOCKED';

export interface InvoiceQuotaResult {
  allowed: boolean;
  code?: EnforcementErrorCode;
  message?: string;
  plan: PlanDefinition | null;
  currentActiveCount: number;
  maxActiveInvoices: number | null;
}

export interface ReminderAccessResult {
  allowed: boolean;
  code?: EnforcementErrorCode;
  message?: string;
  plan: PlanDefinition | null;
}

export function resolveOrganizationPlan(
  org: OrganizationPlanRow
): PlanDefinition | null {
  if (!org.plan_tier) return null;
  return PAYSTACK_PLANS.find((p) => p.tier === org.plan_tier) ?? null;
}

export function isSubscriptionBillableOrGrace(
  status?: string | null
): boolean {
  if (!status) return false;
  return status === 'active' || status === 'past_due';
}

export async function countActiveInvoicesForOrg(
  supabaseAdmin: SupabaseClient,
  organizationId: string
): Promise<number> {
  const { count, error } = await supabaseAdmin
    .from('invoices')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', organizationId)
    .in('status', ['draft', 'sent', 'overdue']);

  if (error) {
    throw new Error(`Failed to count active invoices: ${error.message}`);
  }

  return count ?? 0;
}

export function evaluateInvoiceQuota(params: {
  org: OrganizationPlanRow;
  currentActiveCount: number;
  incomingCount: number;
  requireCsvImport?: boolean;
}): InvoiceQuotaResult {
  const {
    org,
    currentActiveCount,
    incomingCount,
    requireCsvImport = false,
  } = params;

  const plan = resolveOrganizationPlan(org);

  if (!plan) {
    return {
      allowed: false,
      code: 'PLAN_REQUIRED',
      message:
        'Select a subscription plan in Billing & Plans before creating or importing invoices.',
      plan: null,
      currentActiveCount,
      maxActiveInvoices: null,
    };
  }

  if (!isSubscriptionBillableOrGrace(org.subscription_status)) {
    return {
      allowed: false,
      code: 'SUBSCRIPTION_INACTIVE',
      message: `Your ${plan.name} subscription is ${
        org.subscription_status || 'inactive'
      }. Update your subscription in Billing & Plans to continue.`,
      plan,
      currentActiveCount,
      maxActiveInvoices: plan.limits.maxActiveInvoices,
    };
  }

  if (requireCsvImport && !plan.limits.csvImport) {
    return {
      allowed: false,
      code: 'CSV_IMPORT_NOT_ALLOWED',
      message: `Bulk CSV imports are included on Growth and Scale plans. Upgrade from ${plan.name} in Billing & Plans.`,
      plan,
      currentActiveCount,
      maxActiveInvoices: plan.limits.maxActiveInvoices,
    };
  }

  const maxActive = plan.limits.maxActiveInvoices;
  if (maxActive !== null && currentActiveCount + incomingCount > maxActive) {
    const remaining = Math.max(0, maxActive - currentActiveCount);
    return {
      allowed: false,
      code: 'ACTIVE_INVOICE_LIMIT_REACHED',
      message: `Your ${plan.name} plan supports up to ${maxActive} active invoices (${currentActiveCount} active, ${remaining} slot${
        remaining === 1 ? '' : 's'
      } remaining; attempted +${incomingCount}). Upgrade in Billing & Plans for higher capacity.`,
      plan,
      currentActiveCount,
      maxActiveInvoices: maxActive,
    };
  }

  return {
    allowed: true,
    plan,
    currentActiveCount,
    maxActiveInvoices: maxActive,
  };
}

export function evaluateReminderAccess(params: {
  org: OrganizationPlanRow;
  mode: ReminderMode;
}): ReminderAccessResult {
  const { org, mode } = params;
  const plan = resolveOrganizationPlan(org);

  if (!plan) {
    return {
      allowed: false,
      code: 'PLAN_REQUIRED',
      message:
        'Select a subscription plan in Billing & Plans before sending invoice reminders.',
      plan: null,
    };
  }

  if (!isSubscriptionBillableOrGrace(org.subscription_status)) {
    return {
      allowed: false,
      code: 'SUBSCRIPTION_INACTIVE',
      message: `Your ${plan.name} subscription is ${
        org.subscription_status || 'inactive'
      }. Reactivate billing to send invoice reminders.`,
      plan,
    };
  }

  // Growth and Scale include automated chaser sweeps; Starter supports manual reminders
  const automatedChasingEnabled = plan.tier !== 'starter';

  if (mode === 'automated' && !automatedChasingEnabled) {
    return {
      allowed: false,
      code: 'AUTOMATED_CHASER_LOCKED',
      message: `Automated chaser sweeps are available on Growth and Scale plans. Upgrade from ${plan.name} or trigger manual reminders.`,
      plan,
    };
  }

  return {
    allowed: true,
    plan,
  };
}