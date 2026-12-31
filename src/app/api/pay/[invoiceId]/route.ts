import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getTodayIsoDate } from '@/lib/formatters';
import {
  resolvePaymentRail,
  toMinorUnits,
  type PaymentMode,
  type PaymentProvider,
  type ResolvedPaymentRail,
} from '@/lib/payments/resolvePaymentRail';

export const dynamic = 'force-dynamic';

type RouteContext = {
  params: Promise<{ invoiceId: string }> | { invoiceId: string };
};

interface ConfirmPaymentBody {
  action?:
    | 'initiate_payment'
    | 'promise_to_pay'
    | 'report_issue'
    | 'confirm_payment';
  provider?: PaymentProvider;
  connection_id?: string | null;
  promised_pay_date?: string;
  dispute_note?: string;
  reference?: string;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function getPaymentMode(): PaymentMode {
  return process.env.PAYMENTS_MODE === 'test' ? 'test' : 'live';
}

function normalizeCurrencyCode(raw?: string | null): string {
  const cleaned = (raw ?? 'ZAR').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(cleaned) ? cleaned : 'ZAR';
}

function sanitizePlan(plan: ResolvedPaymentRail, reference?: string) {
  if (plan.rail === 'paystack') {
    const { secretVaultId: _hidden, ...safe } = plan;
    return { ...safe, reference };
  }
  return { ...plan, reference };
}

export async function GET(
  _request: NextRequest,
  context: RouteContext
) {
  try {
    const { invoiceId } = await context.params;
    if (!invoiceId || !UUID_RE.test(invoiceId)) {
      return NextResponse.json({ error: 'Invalid invoice ID.' }, { status: 400 });
    }

    const supabaseAdmin = getSupabaseAdmin();

    const { data, error } = await supabaseAdmin
      .from('invoices')
      .select(
        `
        id,
        organization_id,
        invoice_number,
        description,
        line_items,
        amount,
        currency,
        status,
        issue_date,
        due_date,
        paid_at,
        paystack_reference,
        promised_pay_date,
        dispute_note,
        client:clients(id, name, company, email, phone),
        organization:organizations(id, name, default_currency, default_locale)
      `
      )
      .eq('id', invoiceId)
      .maybeSingle();

    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    if (!data) {
      return NextResponse.json({ error: 'Invoice not found.' }, { status: 404 });
    }

    const currencyCode = normalizeCurrencyCode(data.currency);
    const resolved = await resolvePaymentRail(
      supabaseAdmin,
      {
        id: data.id,
        invoice_number: data.invoice_number,
        organization_id: data.organization_id,
        currency: currencyCode,
        total_amount: Number(data.amount),
        status: data.status,
      },
      getPaymentMode()
    );

    return NextResponse.json({
      invoice: data,
      plan: sanitizePlan(resolved),
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to load invoice.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(
  request: NextRequest,
  context: RouteContext
) {
  try {
    const { invoiceId } = await context.params;
    if (!invoiceId || !UUID_RE.test(invoiceId)) {
      return NextResponse.json({ error: 'Invalid invoice ID.' }, { status: 400 });
    }

    let body: ConfirmPaymentBody;
    try {
      body = (await request.json()) as ConfirmPaymentBody;
    } catch {
      return NextResponse.json(
        { error: 'Invalid JSON request body.' },
        { status: 400 }
      );
    }

    const supabaseAdmin = getSupabaseAdmin();

    const { data: existing, error: fetchError } = await supabaseAdmin
      .from('invoices')
      .select(
        'id, organization_id, invoice_number, status, amount, currency, paid_at, paystack_reference'
      )
      .eq('id', invoiceId)
      .maybeSingle();

    if (fetchError) {
      return NextResponse.json({ error: fetchError.message }, { status: 500 });
    }
    if (!existing) {
      return NextResponse.json({ error: 'Invoice not found.' }, { status: 404 });
    }

    const expectedCurrency = normalizeCurrencyCode(existing.currency);
    const expectedMinorUnits = toMinorUnits(
      Number(existing.amount),
      expectedCurrency
    );

    if (body.action === 'initiate_payment') {
      if (['paid', 'cancelled', 'void'].includes(existing.status)) {
        return NextResponse.json(
          { error: `Invoice is ${existing.status} and cannot be paid.` },
          { status: 409 }
        );
      }

      const resolved = await resolvePaymentRail(
        supabaseAdmin,
        {
          id: existing.id,
          invoice_number: existing.invoice_number,
          organization_id: existing.organization_id,
          currency: expectedCurrency,
          total_amount: Number(existing.amount),
          status: existing.status,
        },
        getPaymentMode()
      );

      const safeInv = existing.invoice_number.replace(/[^a-zA-Z0-9.-]/g, '');
      const reference = `IF-${safeInv}-${Date.now()}`;

      const { error: attemptErr } = await supabaseAdmin
        .from('invoice_payment_attempts')
        .upsert(
          {
            invoice_id: existing.id,
            organization_id: existing.organization_id,
            connection_id: resolved.connectionId,
            provider: resolved.rail,
            provider_reference: reference,
            amount_minor: expectedMinorUnits,
            currency: expectedCurrency,
            status: 'pending',
            checkout_url:
              resolved.rail === 'manual_link' ? resolved.checkoutUrl : null,
          },
          { onConflict: 'provider,provider_reference', ignoreDuplicates: true }
        );

      if (attemptErr) {
        return NextResponse.json({ error: attemptErr.message }, { status: 500 });
      }

      return NextResponse.json({
        ok: true,
        plan: sanitizePlan(resolved, reference),
      });
    }

    if (body.action === 'promise_to_pay') {
      if (existing.status === 'paid') {
        return NextResponse.json(
          { error: 'Paid invoices cannot accept a promise to pay.' },
          { status: 409 }
        );
      }

      const dateStr = body.promised_pay_date?.trim();
      if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        return NextResponse.json(
          { error: 'Please select a valid future date (YYYY-MM-DD).' },
          { status: 400 }
        );
      }

      if (dateStr < getTodayIsoDate()) {
        return NextResponse.json(
          { error: 'Promised payment date must be today or in the future.' },
          { status: 400 }
        );
      }

      const { data: updated, error: updateError } = await supabaseAdmin
        .from('invoices')
        .update({ promised_pay_date: dateStr })
        .eq('id', invoiceId)
        .select('id, promised_pay_date')
        .single();

      if (updateError) {
        return NextResponse.json({ error: updateError.message }, { status: 500 });
      }

      return NextResponse.json({ ok: true, invoice: updated });
    }

    if (body.action === 'report_issue') {
      if (existing.status === 'paid') {
        return NextResponse.json(
          { error: 'Paid invoices cannot be disputed here.' },
          { status: 409 }
        );
      }

      const note = body.dispute_note?.trim();
      if (!note || note.length < 5) {
        return NextResponse.json(
          { error: 'Please describe the issue (at least 5 characters).' },
          { status: 400 }
        );
      }

      const { data: updated, error: updateError } = await supabaseAdmin
        .from('invoices')
        .update({ dispute_note: note })
        .eq('id', invoiceId)
        .select('id, dispute_note')
        .single();

      if (updateError) {
        return NextResponse.json({ error: updateError.message }, { status: 500 });
      }

      return NextResponse.json({ ok: true, invoice: updated });
    }

    if (body.action === 'confirm_payment') {
      const reference = body.reference?.trim();
      if (!reference || reference.length < 3) {
        return NextResponse.json(
          { error: 'Missing payment reference.' },
          { status: 400 }
        );
      }

      const provider: PaymentProvider =
        body.provider &&
        ['stripe_connect', 'paystack', 'manual_link'].includes(body.provider)
          ? body.provider
          : 'paystack';

      const connectionId =
        typeof body.connection_id === 'string' ? body.connection_id : null;

      if (existing.status === 'paid') {
        return NextResponse.json({
          ok: true,
          alreadyPaid: true,
          invoice: {
            id: existing.id,
            status: existing.status,
            paid_at: existing.paid_at,
            paystack_reference: existing.paystack_reference,
          },
        });
      }

      // Always record the attempt so webhooks and audits can correlate it
      const { error: attemptErr } = await supabaseAdmin
        .from('invoice_payment_attempts')
        .upsert(
          {
            invoice_id: existing.id,
            organization_id: existing.organization_id,
            connection_id: connectionId,
            provider,
            provider_reference: reference,
            amount_minor: expectedMinorUnits,
            currency: expectedCurrency,
            status: 'pending',
          },
          { onConflict: 'provider,provider_reference' }
        );

      if (attemptErr) {
        return NextResponse.json({ error: attemptErr.message }, { status: 500 });
      }

      // Manual bank/wire transfers are logged for review, not auto-settled as paid
      if (provider === 'manual_link') {
        const { error: refErr } = await supabaseAdmin
          .from('invoices')
          .update({
            paystack_reference: existing.paystack_reference || reference,
          })
          .eq('id', invoiceId)
          .neq('status', 'paid');

        if (refErr) {
          return NextResponse.json({ error: refErr.message }, { status: 500 });
        }

        return NextResponse.json({
          ok: true,
          pendingReview: true,
          message: 'Transfer reference logged for billing review.',
        });
      }

      // For Paystack, verify server-side when a secret is present; never trust unverified card claims
      if (provider === 'paystack') {
        const paystackSecret = process.env.PAYSTACK_SECRET_KEY?.trim();
        if (!paystackSecret || paystackSecret.includes('your_paystack_secret_key')) {
          return NextResponse.json({
            ok: true,
            pendingWebhook: true,
            message:
              'Payment recorded; awaiting server verification or webhook settlement.',
          });
        }

        const verifyRes = await fetch(
          `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
          {
            headers: { Authorization: `Bearer ${paystackSecret}` },
            cache: 'no-store',
          }
        );

        if (!verifyRes.ok) {
          return NextResponse.json(
            { error: 'Paystack verification request failed.' },
            { status: 400 }
          );
        }

        const verifyJson = (await verifyRes.json()) as {
          status?: boolean;
          data?: { status?: string; amount?: number; currency?: string };
        };

        if (!verifyJson.status || verifyJson.data?.status !== 'success') {
          return NextResponse.json(
            {
              error:
                'Transaction has not been confirmed as successful by Paystack.',
            },
            { status: 400 }
          );
        }

        const paidCurrency = normalizeCurrencyCode(verifyJson.data?.currency);
        if (paidCurrency !== expectedCurrency) {
          return NextResponse.json(
            {
              error: `Payment currency mismatch: expected ${expectedCurrency}, received ${paidCurrency}.`,
            },
            { status: 400 }
          );
        }

        if (
          typeof verifyJson.data?.amount === 'number' &&
          verifyJson.data.amount < expectedMinorUnits
        ) {
          return NextResponse.json(
            { error: 'Paid amount is less than the invoice total.' },
            { status: 400 }
          );
        }

        const nowIso = new Date().toISOString();
        const { data: updated, error: updateError } = await supabaseAdmin
          .from('invoices')
          .update({
            status: 'paid',
            paid_at: nowIso,
            paystack_reference: reference,
            promised_pay_date: null,
          })
          .eq('id', invoiceId)
          .select('id, status, paid_at, paystack_reference')
          .single();

        if (updateError) {
          return NextResponse.json(
            { error: updateError.message },
            { status: 500 }
          );
        }

        await supabaseAdmin
          .from('invoice_payment_attempts')
          .update({ status: 'succeeded' })
          .eq('provider', 'paystack')
          .eq('provider_reference', reference);

        return NextResponse.json({ ok: true, invoice: updated });
      }

      // Stripe Connect settlement should be finalized by your verified Stripe webhook
      return NextResponse.json({
        ok: true,
        pendingWebhook: true,
        message: 'Stripe payment recorded; awaiting webhook settlement.',
      });
    }

    return NextResponse.json({ error: 'Unsupported action.' }, { status: 400 });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to update invoice.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}