import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import {
  getPlanByCode,
  type BillingInterval,
  type PlanTier,
} from '@/lib/paystack-plans';

export const dynamic = 'force-dynamic';

interface VerifyRequestBody {
  reference?: string;
  organizationId?: string;
}

interface PaystackVerifyResponse {
  status?: boolean;
  message?: string;
  data?: {
    status?: string;
    reference?: string;
    currency?: string;
    amount?: number;
    subscription_code?: string;
    plan?: {
      plan_code?: string;
      interval?: string;
    };
    plan_object?: {
      plan_code?: string;
      interval?: string;
    };
    customer?: {
      email?: string;
      customer_code?: string;
    };
    metadata?: {
      organization_id?: string;
      tier?: PlanTier;
      interval?: BillingInterval;
      charged_currency?: string;
      display_currency?: string;
    };
  };
}

const VALID_TIERS = new Set<PlanTier>(['starter', 'growth', 'scale']);
const VALID_INTERVALS = new Set<BillingInterval>(['monthly', 'annual']);

export async function POST(req: NextRequest) {
  try {
    const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
    if (!secretKey || secretKey.includes('your_paystack_secret_key')) {
      return NextResponse.json(
        { error: 'PAYSTACK_SECRET_KEY is not configured.' },
        { status: 500 }
      );
    }

    let body: VerifyRequestBody;
    try {
      body = (await req.json()) as VerifyRequestBody;
    } catch {
      return NextResponse.json(
        { error: 'Invalid JSON request body.' },
        { status: 400 }
      );
    }

    const reference = body.reference?.trim();
    const explicitOrgId = body.organizationId?.trim();

    if (!reference) {
      return NextResponse.json(
        { error: 'Missing transaction reference.' },
        { status: 400 }
      );
    }

    const verifyRes = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${secretKey}`,
          'Content-Type': 'application/json',
        },
        cache: 'no-store',
      }
    );

    let verifyData: PaystackVerifyResponse = {};
    try {
      verifyData = (await verifyRes.json()) as PaystackVerifyResponse;
    } catch {
      verifyData = {};
    }

    if (!verifyRes.ok || !verifyData.status || !verifyData.data) {
      return NextResponse.json(
        {
          verified: false,
          active: false,
          error: verifyData.message || 'Failed to verify Paystack transaction.',
        },
        { status: 502 }
      );
    }

    const tx = verifyData.data;
    const isSuccess = tx.status === 'success';
    if (!isSuccess) {
      return NextResponse.json({
        verified: true,
        active: false,
        txStatus: tx.status ?? 'unknown',
      });
    }

    const planCode =
      tx.plan?.plan_code?.trim() || tx.plan_object?.plan_code?.trim() || undefined;
    const matchedPlan = getPlanByCode(planCode);

    const metaTier = tx.metadata?.tier;
    const metaInterval = tx.metadata?.interval;

    const resolvedTier: PlanTier | undefined =
      matchedPlan?.tier ?? (metaTier && VALID_TIERS.has(metaTier) ? metaTier : undefined);
    const resolvedInterval: BillingInterval | undefined =
      matchedPlan?.interval ??
      (metaInterval && VALID_INTERVALS.has(metaInterval) ? metaInterval : undefined);

    const customerCode = tx.customer?.customer_code?.trim() || undefined;
    const subscriptionCode = tx.subscription_code?.trim() || undefined;
    const customerEmail = tx.customer?.email?.trim().toLowerCase() || undefined;
    const orgId = tx.metadata?.organization_id?.trim() || explicitOrgId || undefined;

    const updateFields: Record<string, unknown> = {
      subscription_status: 'active',
    };

    if (resolvedTier) {
      updateFields.plan_tier = resolvedTier;
    }
    if (resolvedInterval) {
      updateFields.billing_interval = resolvedInterval;
    }
    if (customerCode) {
      updateFields.paystack_customer_code = customerCode;
    }
    if (subscriptionCode) {
      updateFields.paystack_subscription_code = subscriptionCode;
    }

    const supabaseAdmin = getSupabaseAdmin();
    let updatedOrg = null;

    if (orgId) {
      const { data, error } = await supabaseAdmin
        .from('organizations')
        .update(updateFields)
        .eq('id', orgId)
        .select('id, plan_tier, billing_interval, subscription_status')
        .maybeSingle();

      if (error) {
        console.error('[paystack/verify] Failed updating org by id:', error.message);
        throw new Error(error.message);
      }
      updatedOrg = data;
    }

    if (!updatedOrg && customerCode) {
      const { data, error } = await supabaseAdmin
        .from('organizations')
        .update(updateFields)
        .eq('paystack_customer_code', customerCode)
        .select('id, plan_tier, billing_interval, subscription_status')
        .maybeSingle();

      if (error) {
        console.error(
          '[paystack/verify] Failed updating org by customer_code:',
          error.message
        );
        throw new Error(error.message);
      }
      updatedOrg = data;
    }

    if (!updatedOrg && customerEmail) {
      const { data, error } = await supabaseAdmin
        .from('organizations')
        .update(updateFields)
        .ilike('contact_email', customerEmail)
        .select('id, plan_tier, billing_interval, subscription_status')
        .maybeSingle();

      if (error) {
        console.error(
          '[paystack/verify] Failed updating org by contact_email:',
          error.message
        );
        throw new Error(error.message);
      }
      updatedOrg = data;
    }

    return NextResponse.json({
      verified: true,
      active: Boolean(updatedOrg?.subscription_status === 'active'),
      currency: tx.currency?.trim().toUpperCase() || null,
      organization: updatedOrg,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Transaction verification failed.';
    console.error('[paystack/verify] Error:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}