import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { Resend } from 'resend';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { formatCurrency } from '@/lib/formatters';

export const dynamic = 'force-dynamic';

interface StripeEventEnvelope {
  id: string;
  type: string;
  livemode: boolean;
  account?: string; // Connected account ID (acct_...) for Stripe Connect events
  created: number;
  data: {
    object: Record<string, unknown>;
  };
}

function parseStripeSignatureHeader(header: string): {
  timestamp: string;
  signatures: string[];
} | null {
  const parts = header.split(',').map((p) => p.trim());
  let timestamp = '';
  const signatures: string[] = [];

  for (const part of parts) {
    const [k, v] = part.split('=');
    if (k === 't' && v) timestamp = v;
    if (k === 'v1' && v) signatures.push(v);
  }

  if (!timestamp || signatures.length === 0) return null;
  return { timestamp, signatures };
}

function verifyStripeSignatureWithSecret(
  rawBody: string,
  header: string,
  secret: string,
  toleranceSeconds = 300
): boolean {
  const parsed = parseStripeSignatureHeader(header);
  if (!parsed) return false;

  const tsNum = Number(parsed.timestamp);
  if (!Number.isFinite(tsNum)) return false;

  const ageSeconds = Math.abs(Math.floor(Date.now() / 1000) - tsNum);
  if (ageSeconds > toleranceSeconds) return false;

  const signedPayload = `${parsed.timestamp}.${rawBody}`;
  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(signedPayload, 'utf8')
    .digest('hex');

  const expectedBuf = Buffer.from(expectedHex, 'hex');

  return parsed.signatures.some((sigHex) => {
    const sigBuf = Buffer.from(sigHex, 'hex');
    if (sigBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(sigBuf, expectedBuf);
  });
}

function verifyStripeSignature(rawBody: string, header: string): {
  valid: boolean;
  error?: string;
} {
  const secrets = [
    process.env.STRIPE_CONNECT_WEBHOOK_SECRET?.trim(),
    process.env.STRIPE_WEBHOOK_SECRET?.trim(),
  ].filter((s): s is string => Boolean(s && !s.includes('whsec_your_')));

  if (secrets.length === 0) {
    return {
      valid: false,
      error: 'Stripe webhook signing secret is not configured.',
    };
  }

  const matched = secrets.some((secret) =>
    verifyStripeSignatureWithSecret(rawBody, header, secret)
  );

  if (!matched) {
    return { valid: false, error: 'Invalid Stripe webhook signature.' };
  }

  return { valid: true };
}

function normalizeCurrencyCode(raw?: unknown): string {
  const cleaned = typeof raw === 'string' ? raw.trim().toUpperCase() : 'USD';
  return /^[A-Z]{3}$/.test(cleaned) ? cleaned : 'USD';
}

function getMetadataString(
  obj: Record<string, unknown>,
  key: string
): string | null {
  const meta = obj.metadata;
  if (!meta || typeof meta !== 'object') return null;
  const val = (meta as Record<string, unknown>)[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

export async function POST(request: NextRequest) {
  const supabaseAdmin = getSupabaseAdmin();
  let webhookEventId: string | null = null;

  try {
    const signatureHeader = request.headers.get('stripe-signature');
    if (!signatureHeader) {
      return NextResponse.json(
        { error: 'Missing stripe-signature header.' },
        { status: 401 }
      );
    }

    const rawBody = await request.text();
    const sigCheck = verifyStripeSignature(rawBody, signatureHeader);
    if (!sigCheck.valid) {
      const status = sigCheck.error?.includes('not configured') ? 500 : 401;
      return NextResponse.json({ error: sigCheck.error }, { status });
    }

    let event: StripeEventEnvelope;
    try {
      event = JSON.parse(rawBody) as StripeEventEnvelope;
    } catch {
      return NextResponse.json(
        { error: 'Invalid JSON webhook payload.' },
        { status: 400 }
      );
    }

    if (!event?.id || !event?.type) {
      return NextResponse.json(
        { error: 'Malformed Stripe event envelope.' },
        { status: 400 }
      );
    }

    const mode = event.livemode ? 'live' : 'test';
    const connectedAccountId = event.account?.trim() || null;
    const obj = event.data?.object ?? {};

    // Resolve connection / org from Stripe Connect account ID if present
    let connectionId: string | null = null;
    let organizationId: string | null = getMetadataString(obj, 'organization_id');

    if (connectedAccountId) {
      const { data: conn } = await supabaseAdmin
        .from('organization_payment_connections')
        .select('id, organization_id')
        .eq('provider', 'stripe_connect')
        .eq('external_account_id', connectedAccountId)
        .eq('mode', mode)
        .maybeSingle();

      if (conn) {
        connectionId = conn.id;
        organizationId = organizationId ?? conn.organization_id;
      }
    }

    // 1. Idempotency gate on (provider, provider_event_id)
    const { data: insertedEvent, error: insertErr } = await supabaseAdmin
      .from('webhook_events')
      .upsert(
        {
          provider: 'stripe_connect',
          provider_event_id: event.id,
          mode,
          organization_id: organizationId,
          connection_id: connectionId,
          event_type: event.type,
          signature_verified: true,
          process_status: 'received',
          payload: event as unknown as Record<string, unknown>,
        },
        { onConflict: 'provider,provider_event_id', ignoreDuplicates: true }
      )
      .select('id, process_status')
      .maybeSingle();

    if (insertErr) {
      return NextResponse.json({ error: insertErr.message }, { status: 500 });
    }

    if (!insertedEvent) {
      const { data: existingEvent } = await supabaseAdmin
        .from('webhook_events')
        .select('id, process_status, attempt_count')
        .eq('provider', 'stripe_connect')
        .eq('provider_event_id', event.id)
        .maybeSingle();

      if (existingEvent?.process_status === 'processed') {
        return NextResponse.json({
          received: true,
          duplicate: true,
          event: event.type,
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

    // 2. Handle Connect account capability changes
    if (event.type === 'account.updated') {
      const accountId =
        typeof obj.id === 'string' ? obj.id : connectedAccountId;
      const chargesEnabled = Boolean(obj.charges_enabled);
      const payoutsEnabled = Boolean(obj.payouts_enabled);
      const nextStatus =
        chargesEnabled && payoutsEnabled ? 'active' : 'restricted';

      if (accountId) {
        await supabaseAdmin
          .from('organization_payment_connections')
          .update({
            charges_enabled: chargesEnabled,
            payouts_enabled: payoutsEnabled,
            status: nextStatus,
          })
          .eq('provider', 'stripe_connect')
          .eq('external_account_id', accountId);
      }

      if (webhookEventId) {
        await supabaseAdmin
          .from('webhook_events')
          .update({
            organization_id: organizationId,
            connection_id: connectionId,
            process_status: 'processed',
            processed_at: new Date().toISOString(),
          })
          .eq('id', webhookEventId);
      }

      return NextResponse.json({ received: true, event: event.type });
    }

    // 3. Correlate invoice & payment attempt reference
    const invoiceIdFromMeta = getMetadataString(obj, 'invoice_id');
    const providerReference =
      (typeof obj.payment_intent === 'string' && obj.payment_intent) ||
      (typeof obj.id === 'string' &&
      (obj.id.startsWith('pi_') || obj.id.startsWith('cs_'))
        ? obj.id
        : null) ||
      (typeof obj.payment_intent === 'undefined' &&
      typeof obj.charge === 'string'
        ? obj.charge
        : null);

    let matchedInvoiceId = invoiceIdFromMeta;

    if (!matchedInvoiceId && providerReference) {
      const { data: attemptMatch } = await supabaseAdmin
        .from('invoice_payment_attempts')
        .select('invoice_id, organization_id, connection_id')
        .eq('provider', 'stripe_connect')
        .eq('provider_reference', providerReference)
        .maybeSingle();

      if (attemptMatch) {
        matchedInvoiceId = attemptMatch.invoice_id;
        organizationId = organizationId ?? attemptMatch.organization_id;
        connectionId = connectionId ?? attemptMatch.connection_id;
      }
    }

    if (
      event.type === 'payment_intent.succeeded' ||
      event.type === 'checkout.session.completed'
    ) {
      if (!matchedInvoiceId) {
        if (webhookEventId) {
          await supabaseAdmin
            .from('webhook_events')
            .update({
              organization_id: organizationId,
              connection_id: connectionId,
              process_status: 'ignored',
              processed_at: new Date().toISOString(),
            })
            .eq('id', webhookEventId);
        }
        return NextResponse.json({
          received: true,
          matched: false,
          event: event.type,
        });
      }

      const { data: invoice, error: invErr } = await supabaseAdmin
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
          client:clients(name, email),
          organization:organizations(name)
        `
        )
        .eq('id', matchedInvoiceId)
        .maybeSingle();

      if (invErr) throw new Error(invErr.message);
      if (!invoice) {
        return NextResponse.json({
          received: true,
          matched: false,
          event: event.type,
        });
      }

      const expectedCurrency = normalizeCurrencyCode(invoice.currency);
      const amountMinor =
        typeof obj.amount_received === 'number'
          ? obj.amount_received
          : typeof obj.amount_total === 'number'
            ? obj.amount_total
            : typeof obj.amount === 'number'
              ? obj.amount
              : null;

      if (providerReference) {
        await supabaseAdmin
          .from('invoice_payment_attempts')
          .upsert(
            {
              invoice_id: invoice.id,
              organization_id: invoice.organization_id,
              connection_id: connectionId,
              provider: 'stripe_connect',
              provider_reference: providerReference,
              amount_minor:
                amountMinor && amountMinor > 0
                  ? amountMinor
                  : Math.round(Number(invoice.amount) * 100),
              currency: expectedCurrency,
              status: 'succeeded',
              last_webhook_event_id: webhookEventId,
            },
            { onConflict: 'provider,provider_reference' }
          );
      }

      const paidAt = new Date(event.created * 1000).toISOString();

      if (invoice.status !== 'paid') {
        const { error: updErr } = await supabaseAdmin
          .from('invoices')
          .update({
            status: 'paid',
            paid_at: paidAt,
            paystack_reference: providerReference ?? event.id,
            promised_pay_date: null,
            dispute_note: null,
          })
          .eq('id', invoice.id);

        if (updErr) throw new Error(updErr.message);

        const clientRecord = Array.isArray(invoice.client)
          ? invoice.client[0]
          : invoice.client;
        const orgRecord = Array.isArray(invoice.organization)
          ? invoice.organization[0]
          : invoice.organization;

        if (
          clientRecord?.email &&
          process.env.RESEND_API_KEY &&
          !process.env.RESEND_API_KEY.includes('your_resend_api_key')
        ) {
          try {
            const resend = new Resend(process.env.RESEND_API_KEY);
            const fromEmail =
              process.env.RESEND_FROM_EMAIL ||
              'InvoiceFlow <onboarding@resend.dev>';
            const orgName = orgRecord?.name || 'InvoiceFlow Vendor';
            const formattedTotal = formatCurrency(
              Number(invoice.amount),
              expectedCurrency
            );

            await resend.emails.send({
              from: fromEmail,
              to: [clientRecord.email],
              subject: `Payment Received — Invoice ${invoice.invoice_number}`,
              text: `Hi ${clientRecord.name || 'Valued Client'},\n\nWe have received your payment of ${formattedTotal} for invoice ${invoice.invoice_number} from ${orgName}.\n\nReference: ${providerReference || event.id}\n\nBest regards,\n${orgName}`,
            });
          } catch {
            // Non-blocking: invoice settlement is already committed
          }
        }
      }

      if (webhookEventId) {
        await supabaseAdmin
          .from('webhook_events')
          .update({
            organization_id: invoice.organization_id,
            connection_id: connectionId,
            process_status: 'processed',
            processed_at: new Date().toISOString(),
          })
          .eq('id', webhookEventId);
      }

      return NextResponse.json({
        received: true,
        event: event.type,
        invoiceId: invoice.id,
      });
    }

    if (event.type === 'payment_intent.payment_failed') {
      if (providerReference) {
        await supabaseAdmin
          .from('invoice_payment_attempts')
          .update({
            status: 'failed',
            last_webhook_event_id: webhookEventId,
          })
          .eq('provider', 'stripe_connect')
          .eq('provider_reference', providerReference);
      }

      if (webhookEventId) {
        await supabaseAdmin
          .from('webhook_events')
          .update({
            organization_id: organizationId,
            connection_id: connectionId,
            process_status: 'processed',
            processed_at: new Date().toISOString(),
          })
          .eq('id', webhookEventId);
      }

      return NextResponse.json({ received: true, event: event.type });
    }

    if (
      event.type === 'charge.dispute.created' ||
      event.type === 'charge.dispute.updated'
    ) {
      if (providerReference) {
        await supabaseAdmin
          .from('invoice_payment_attempts')
          .update({
            status: 'disputed',
            last_webhook_event_id: webhookEventId,
          })
          .eq('provider', 'stripe_connect')
          .eq('provider_reference', providerReference);
      }

      if (matchedInvoiceId) {
        await supabaseAdmin
          .from('invoices')
          .update({ status: 'disputed' })
          .eq('id', matchedInvoiceId)
          .neq('status', 'paid');
      }

      if (webhookEventId) {
        await supabaseAdmin
          .from('webhook_events')
          .update({
            organization_id: organizationId,
            connection_id: connectionId,
            process_status: 'processed',
            processed_at: new Date().toISOString(),
          })
          .eq('id', webhookEventId);
      }

      return NextResponse.json({ received: true, event: event.type });
    }

    if (event.type === 'charge.refunded') {
      if (providerReference) {
        await supabaseAdmin
          .from('invoice_payment_attempts')
          .update({
            status: 'refunded',
            last_webhook_event_id: webhookEventId,
          })
          .eq('provider', 'stripe_connect')
          .eq('provider_reference', providerReference);
      }

      if (webhookEventId) {
        await supabaseAdmin
          .from('webhook_events')
          .update({
            organization_id: organizationId,
            connection_id: connectionId,
            process_status: 'processed',
            processed_at: new Date().toISOString(),
          })
          .eq('id', webhookEventId);
      }

      return NextResponse.json({ received: true, event: event.type });
    }

    if (webhookEventId) {
      await supabaseAdmin
        .from('webhook_events')
        .update({
          organization_id: organizationId,
          connection_id: connectionId,
          process_status: 'ignored',
          processed_at: new Date().toISOString(),
        })
        .eq('id', webhookEventId);
    }

    return NextResponse.json({ received: true, ignored: event.type });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Stripe webhook processing failed.';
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