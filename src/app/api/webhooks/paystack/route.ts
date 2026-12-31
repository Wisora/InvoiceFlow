import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { Resend } from 'resend';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { formatCurrency } from '@/lib/formatters';
import { getPlanByCode, type BillingInterval, type PlanTier } from '@/lib/paystack-plans';

export const dynamic = 'force-dynamic';

interface PaystackCustomField {
  variable_name?: string;
  value?: string;
}

interface PaystackPlanObject {
  plan_code?: string;
  name?: string;
  interval?: string;
}

interface PaystackCustomerObject {
  email?: string;
  customer_code?: string;
}

interface PaystackWebhookPayload {
  event?: string;
  id?: string | number;
  data?: {
    id?: string | number;
    reference?: string;
    paid_at?: string;
    amount?: number;
    currency?: string;
    subscription_code?: string;
    plan?: PaystackPlanObject;
    plan_object?: PaystackPlanObject;
    customer?: PaystackCustomerObject;
    metadata?: {
      invoice_id?: string;
      invoice_number?: string;
      organization_id?: string;
      connection_id?: string;
      tier?: PlanTier;
      interval?: BillingInterval;
      custom_fields?: PaystackCustomField[];
    };
  };
}

const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA',
  'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
]);

function normalizeCurrencyCode(raw?: string | null): string {
  const cleaned = (raw ?? 'ZAR').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(cleaned) ? cleaned : 'ZAR';
}

function toMinorUnits(amountMajor: number, currencyCode: string): number {
  const multiplier = ZERO_DECIMAL_CURRENCIES.has(currencyCode) ? 1 : 100;
  return Math.round(amountMajor * multiplier);
}

function buildProviderEventId(rawBody: string, payload: PaystackWebhookPayload): string {
  const explicitId =
    payload.id ??
    payload.data?.id ??
    payload.data?.reference ??
    payload.data?.subscription_code;

  if (explicitId !== undefined && explicitId !== null && String(explicitId).trim() !== '') {
    return `${payload.event ?? 'event'}:${String(explicitId).trim()}`;
  }

  // Fallback digest when Paystack omits an event ID so retries still deduplicate
  const digest = crypto.createHash('sha256').update(rawBody).digest('hex');
  return `${payload.event ?? 'event'}:sha256:${digest}`;
}

function extractInvoiceId(payload: PaystackWebhookPayload): string | undefined {
  const direct = payload.data?.metadata?.invoice_id?.trim();
  if (direct) return direct;

  const customFields = payload.data?.metadata?.custom_fields;
  if (Array.isArray(customFields)) {
    const match = customFields.find(
      (field) => field.variable_name === 'invoice_id' && field.value?.trim()
    );
    if (match?.value) return match.value.trim();
  }

  return undefined;
}

function extractPlanCode(payload: PaystackWebhookPayload): string | undefined {
  return (
    payload.data?.plan?.plan_code?.trim() ||
    payload.data?.plan_object?.plan_code?.trim() ||
    undefined
  );
}

async function syncOrganizationSubscription(params: {
  supabaseAdmin: ReturnType<typeof getSupabaseAdmin>;
  organizationId?: string;
  customerEmail?: string;
  customerCode?: string;
  subscriptionCode?: string;
  planCode?: string;
  metadataTier?: PlanTier;
  metadataInterval?: BillingInterval;
  status: 'active' | 'past_due' | 'cancelled';
}) {
  const {
    supabaseAdmin,
    organizationId,
    customerEmail,
    customerCode,
    subscriptionCode,
    planCode,
    metadataTier,
    metadataInterval,
    status,
  } = params;

  const matchedPlan = getPlanByCode(planCode);
  const resolvedTier: PlanTier | undefined = matchedPlan?.tier ?? metadataTier;
  const resolvedInterval: BillingInterval | undefined =
    matchedPlan?.interval ?? metadataInterval;

  const updateFields: Record<string, unknown> = {
    subscription_status: status,
  };

  if (resolvedTier && status === 'active') {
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

  const trimmedOrgId = organizationId?.trim();
  const trimmedCustomerCode = customerCode?.trim();
  const normalizedEmail = customerEmail?.trim().toLowerCase();

  if (trimmedOrgId) {
    const { data, error } = await supabaseAdmin
      .from('organizations')
      .update(updateFields)
      .eq('id', trimmedOrgId)
      .select('id, plan_tier, subscription_status')
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (data) return data;
  }

  if (trimmedCustomerCode) {
    const { data, error } = await supabaseAdmin
      .from('organizations')
      .update(updateFields)
      .eq('paystack_customer_code', trimmedCustomerCode)
      .select('id, plan_tier, subscription_status')
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (data) return data;
  }

  if (normalizedEmail) {
    const { data, error } = await supabaseAdmin
      .from('organizations')
      .update(updateFields)
      .ilike('contact_email', normalizedEmail)
      .select('id, plan_tier, subscription_status')
      .maybeSingle();

    if (error) throw new Error(error.message);
    if (data) return data;
  }

  return null;
}

export async function POST(request: NextRequest) {
  let webhookEventId: string | null = null;
  const supabaseAdmin = getSupabaseAdmin();

  try {
    const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
    if (!secretKey || secretKey.includes('your_paystack_secret_key')) {
      return NextResponse.json(
        { error: 'PAYSTACK_SECRET_KEY is not configured.' },
        { status: 500 }
      );
    }

    const signature = request.headers.get('x-paystack-signature');
    if (!signature) {
      return NextResponse.json({ error: 'Missing Paystack signature.' }, { status: 401 });
    }

    const rawBody = await request.text();
    const expectedHash = crypto
      .createHmac('sha512', secretKey)
      .update(rawBody)
      .digest('hex');

    const signatureBuffer = Buffer.from(signature, 'utf8');
    const expectedBuffer = Buffer.from(expectedHash, 'utf8');

    if (
      signatureBuffer.length !== expectedBuffer.length ||
      !crypto.timingSafeEqual(signatureBuffer, expectedBuffer)
    ) {
      return NextResponse.json({ error: 'Invalid Paystack signature.' }, { status: 401 });
    }

    let payload: PaystackWebhookPayload;
    try {
      payload = JSON.parse(rawBody) as PaystackWebhookPayload;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON webhook payload.' }, { status: 400 });
    }

    const event = payload.event ?? 'unknown';
    const providerEventId = buildProviderEventId(rawBody, payload);
    const mode = payload.data?.reference?.startsWith('test_') ? 'test' : 'live';
    const orgIdFromMeta = payload.data?.metadata?.organization_id?.trim() || null;
    const connectionIdFromMeta = payload.data?.metadata?.connection_id?.trim() || null;

    // 1. Idempotency gate on (provider, provider_event_id)
    const { data: insertedEvent, error: insertEventErr } = await supabaseAdmin
      .from('webhook_events')
      .upsert(
        {
          provider: 'paystack',
          provider_event_id: providerEventId,
          mode,
          organization_id: orgIdFromMeta,
          connection_id: connectionIdFromMeta,
          event_type: event,
          signature_verified: true,
          process_status: 'received',
          payload: payload as unknown as Record<string, unknown>,
        },
        { onConflict: 'provider,provider_event_id', ignoreDuplicates: true }
      )
      .select('id, process_status')
      .maybeSingle();

    if (insertEventErr) {
      return NextResponse.json({ error: insertEventErr.message }, { status: 500 });
    }

    if (!insertedEvent) {
      const { data: existingEvent } = await supabaseAdmin
        .from('webhook_events')
        .select('id, process_status, attempt_count')
        .eq('provider', 'paystack')
        .eq('provider_event_id', providerEventId)
        .maybeSingle();

      if (existingEvent?.process_status === 'processed') {
        return NextResponse.json({
          received: true,
          duplicate: true,
          event,
        });
      }

      if (existingEvent) {
        webhookEventId = existingEvent.id;
        await supabaseAdmin
          .from('webhook_events')
          .update({ attempt_count: (existingEvent.attempt_count ?? 1) + 1 })
          .eq('id', existingEvent.id);
      }
    } else {
      webhookEventId = insertedEvent.id;
    }

    // 2. Subscription lifecycle events
    if (event === 'subscription.create') {
      const updatedOrg = await syncOrganizationSubscription({
        supabaseAdmin,
        organizationId: payload.data?.metadata?.organization_id,
        customerEmail: payload.data?.customer?.email,
        customerCode: payload.data?.customer?.customer_code,
        subscriptionCode: payload.data?.subscription_code,
        planCode: extractPlanCode(payload),
        metadataTier: payload.data?.metadata?.tier,
        metadataInterval: payload.data?.metadata?.interval,
        status: 'active',
      });

      if (webhookEventId) {
        await supabaseAdmin
          .from('webhook_events')
          .update({
            organization_id: updatedOrg?.id ?? orgIdFromMeta,
            process_status: 'processed',
            processed_at: new Date().toISOString(),
          })
          .eq('id', webhookEventId);
      }

      return NextResponse.json({ received: true, event, organization: updatedOrg });
    }

    if (event === 'invoice.payment_failed') {
      const updatedOrg = await syncOrganizationSubscription({
        supabaseAdmin,
        organizationId: payload.data?.metadata?.organization_id,
        customerEmail: payload.data?.customer?.email,
        customerCode: payload.data?.customer?.customer_code,
        subscriptionCode: payload.data?.subscription_code,
        planCode: extractPlanCode(payload),
        status: 'past_due',
      });

      if (webhookEventId) {
        await supabaseAdmin
          .from('webhook_events')
          .update({
            organization_id: updatedOrg?.id ?? orgIdFromMeta,
            process_status: 'processed',
            processed_at: new Date().toISOString(),
          })
          .eq('id', webhookEventId);
      }

      return NextResponse.json({ received: true, event, organization: updatedOrg });
    }

    if (event === 'subscription.disable') {
      const updatedOrg = await syncOrganizationSubscription({
        supabaseAdmin,
        organizationId: payload.data?.metadata?.organization_id,
        customerEmail: payload.data?.customer?.email,
        customerCode: payload.data?.customer?.customer_code,
        subscriptionCode: payload.data?.subscription_code,
        planCode: extractPlanCode(payload),
        status: 'cancelled',
      });

      if (webhookEventId) {
        await supabaseAdmin
          .from('webhook_events')
          .update({
            organization_id: updatedOrg?.id ?? orgIdFromMeta,
            process_status: 'processed',
            processed_at: new Date().toISOString(),
          })
          .eq('id', webhookEventId);
      }

      return NextResponse.json({ received: true, event, organization: updatedOrg });
    }

    if (event !== 'charge.success') {
      if (webhookEventId) {
        await supabaseAdmin
          .from('webhook_events')
          .update({
            process_status: 'ignored',
            processed_at: new Date().toISOString(),
          })
          .eq('id', webhookEventId);
      }
      return NextResponse.json({ received: true, ignored: event });
    }

    // 3. Optional SaaS subscription sync on charge.success
    const planCode = extractPlanCode(payload);
    let updatedSubscriptionOrg = null;

    if (planCode || orgIdFromMeta || payload.data?.metadata?.tier) {
      updatedSubscriptionOrg = await syncOrganizationSubscription({
        supabaseAdmin,
        organizationId: orgIdFromMeta ?? undefined,
        customerEmail: payload.data?.customer?.email,
        customerCode: payload.data?.customer?.customer_code,
        subscriptionCode: payload.data?.subscription_code,
        planCode,
        metadataTier: payload.data?.metadata?.tier,
        metadataInterval: payload.data?.metadata?.interval,
        status: 'active',
      });
    }

    // 4. Client invoice settlement
    const reference = payload.data?.reference?.trim();
    const invoiceId = extractInvoiceId(payload);
    const paidAt = payload.data?.paid_at || new Date().toISOString();

    if (!invoiceId && !reference) {
      if (webhookEventId) {
        await supabaseAdmin
          .from('webhook_events')
          .update({
            organization_id: updatedSubscriptionOrg?.id ?? orgIdFromMeta,
            process_status: updatedSubscriptionOrg ? 'processed' : 'ignored',
            processed_at: new Date().toISOString(),
          })
          .eq('id', webhookEventId);
      }
      return NextResponse.json({
        received: true,
        matched: false,
        organization: updatedSubscriptionOrg,
      });
    }

    const { data: existingInvoice, error: lookupError } = invoiceId
      ? await supabaseAdmin
          .from('invoices')
          .select(
            `
            id,
            organization_id,
            invoice_number,
            amount,
            currency,
            status,
            paid_at,
            paystack_reference,
            client:clients(name, email),
            organization:organizations(name)
          `
          )
          .eq('id', invoiceId)
          .maybeSingle()
      : await supabaseAdmin
          .from('invoices')
          .select(
            `
            id,
            organization_id,
            invoice_number,
            amount,
            currency,
            status,
            paid_at,
            paystack_reference,
            client:clients(name, email),
            organization:organizations(name)
          `
          )
          .eq('paystack_reference', reference!)
          .maybeSingle();

    if (lookupError) {
      throw new Error(lookupError.message);
    }

    if (!existingInvoice) {
      if (webhookEventId) {
        await supabaseAdmin
          .from('webhook_events')
          .update({
            organization_id: updatedSubscriptionOrg?.id ?? orgIdFromMeta,
            process_status: 'ignored',
            processed_at: new Date().toISOString(),
          })
          .eq('id', webhookEventId);
      }
      return NextResponse.json({
        received: true,
        matched: false,
        organization: updatedSubscriptionOrg,
      });
    }

    const expectedCurrency = normalizeCurrencyCode(existingInvoice.currency);
    if (payload.data?.currency) {
      const paidCurrency = normalizeCurrencyCode(payload.data.currency);
      if (paidCurrency !== expectedCurrency) {
        throw new Error(
          `Payment currency mismatch: expected ${expectedCurrency}, received ${paidCurrency}.`
        );
      }
    }

    if (typeof payload.data?.amount === 'number') {
      const expectedMinorUnits = toMinorUnits(
        Number(existingInvoice.amount),
        expectedCurrency
      );
      if (payload.data.amount < expectedMinorUnits) {
        throw new Error('Paid amount is less than the invoice total.');
      }
    }

    if (reference) {
      await supabaseAdmin
        .from('invoice_payment_attempts')
        .upsert(
          {
            invoice_id: existingInvoice.id,
            organization_id: existingInvoice.organization_id,
            connection_id: connectionIdFromMeta,
            provider: 'paystack',
            provider_reference: reference,
            amount_minor:
              typeof payload.data?.amount === 'number'
                ? payload.data.amount
                : toMinorUnits(Number(existingInvoice.amount), expectedCurrency),
            currency: expectedCurrency,
            status: 'succeeded',
            last_webhook_event_id: webhookEventId,
          },
          { onConflict: 'provider,provider_reference' }
        );
    }

    if (existingInvoice.status === 'paid') {
      if (webhookEventId) {
        await supabaseAdmin
          .from('webhook_events')
          .update({
            organization_id: existingInvoice.organization_id,
            process_status: 'processed',
            processed_at: new Date().toISOString(),
          })
          .eq('id', webhookEventId);
      }
      return NextResponse.json({
        received: true,
        event: 'charge.success',
        alreadyPaid: true,
        invoice: {
          id: existingInvoice.id,
          invoice_number: existingInvoice.invoice_number,
          status: existingInvoice.status,
          paid_at: existingInvoice.paid_at,
        },
        organization: updatedSubscriptionOrg,
      });
    }

    const { data: updatedInvoice, error: updateError } = await supabaseAdmin
      .from('invoices')
      .update({
        status: 'paid',
        paid_at: paidAt,
        paystack_reference: reference ?? existingInvoice.paystack_reference ?? null,
        promised_pay_date: null,
        dispute_note: null,
      })
      .eq('id', existingInvoice.id)
      .select('id, invoice_number, status, paid_at')
      .maybeSingle();

    if (updateError) {
      throw new Error(updateError.message);
    }

    if (webhookEventId) {
      await supabaseAdmin
        .from('webhook_events')
        .update({
          organization_id: existingInvoice.organization_id,
          process_status: 'processed',
          processed_at: new Date().toISOString(),
        })
        .eq('id', webhookEventId);
    }

    const clientRecord = Array.isArray(existingInvoice.client)
      ? existingInvoice.client[0]
      : existingInvoice.client;
    const orgRecord = Array.isArray(existingInvoice.organization)
      ? existingInvoice.organization[0]
      : existingInvoice.organization;

    if (
      clientRecord?.email &&
      process.env.RESEND_API_KEY &&
      !process.env.RESEND_API_KEY.includes('your_resend_api_key')
    ) {
      try {
        const resend = new Resend(process.env.RESEND_API_KEY);
        const fromEmail =
          process.env.RESEND_FROM_EMAIL || 'InvoiceFlow <onboarding@resend.dev>';
        const orgName = orgRecord?.name || 'InvoiceFlow Vendor';
        const formattedTotal = formatCurrency(
          Number(existingInvoice.amount),
          expectedCurrency
        );

        await resend.emails.send({
          from: fromEmail,
          to: [clientRecord.email],
          subject: `Payment Received — Invoice ${existingInvoice.invoice_number}`,
          text: `Hi ${clientRecord.name || 'Valued Client'},\n\nThank you! We have received your payment of ${formattedTotal} for invoice ${existingInvoice.invoice_number} from ${orgName}.\n\nReference: ${reference || 'N/A'}\n\nBest regards,\n${orgName}`,
          html: `<p>Hi ${clientRecord.name || 'Valued Client'},</p><p>Thank you! We have received your payment of <strong>${formattedTotal}</strong> for invoice <strong>${existingInvoice.invoice_number}</strong> from <strong>${orgName}</strong>.</p><p style="color:#64748b;font-size:13px;">Reference: ${reference || 'N/A'}</p><p>Best regards,<br/>${orgName}</p>`,
        });
      } catch {
        // Non-blocking: webhook already updated the invoice status
      }
    }

    return NextResponse.json({
      received: true,
      event: 'charge.success',
      invoice: updatedInvoice,
      organization: updatedSubscriptionOrg,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Webhook processing failed.';
    if (webhookEventId) {
      await supabaseAdmin
        .from('webhook_events')
        .update({
          process_status: 'failed',
          error_message: message,
        })
        .eq('id', webhookEventId);
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}