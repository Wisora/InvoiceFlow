import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { Resend } from 'resend';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { formatCurrency, formatDate } from '@/lib/formatters';
import {
  evaluateChaserSuppression,
  type DunningInvoiceCandidate,
  type SuppressionDecision,
} from '@/lib/dunning/shouldSuppressChaser';

export const dynamic = 'force-dynamic';

interface InvoiceRow {
  id: string;
  organization_id: string;
  client_id: string;
  invoice_number: string;
  description: string | null;
  amount: number | string;
  currency: string | null;
  status: string;
  due_date: string;
  promised_pay_date: string | null;
  dispute_note: string | null;
  client:
    | { id: string; name: string | null; email: string | null }
    | Array<{ id: string; name: string | null; email: string | null }>
    | null;
  organization:
    | { id: string; name: string | null; default_locale: string | null }
    | Array<{ id: string; name: string | null; default_locale: string | null }>
    | null;
}

interface ReminderLogRow {
  invoice_id: string;
  sent_at: string;
}

interface PaymentAttemptRow {
  invoice_id: string;
  status: string;
  created_at: string;
}

function isAuthorizedCronRequest(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;

  const authHeader = request.headers.get('authorization') ?? '';
  const bearerToken = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const fallbackHeader = request.headers.get('x-cron-secret')?.trim() ?? '';
  const candidate = bearerToken || fallbackHeader;

  if (!candidate) return false;

  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function getTodayIsoInOffset(offsetHours = 2): string {
  // Default to SAST (UTC+2) to match workspace operations; override via CRON_TZ_OFFSET_HOURS
  const envOffset = Number(process.env.CRON_TZ_OFFSET_HOURS);
  const hours = Number.isFinite(envOffset) ? envOffset : offsetHours;
  const shifted = new Date(Date.now() + hours * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function normalizeCurrency(raw?: string | null): string {
  const cleaned = (raw ?? 'ZAR').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(cleaned) ? cleaned : 'ZAR';
}

function unwrapRelation<T>(value: T | T[] | null): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value;
}

export async function GET(request: NextRequest) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const supabaseAdmin = getSupabaseAdmin();
  const todayIso = getTodayIsoInOffset(2);

  const minDaysBetweenReminders = Number(
    process.env.DUNNING_COOLDOWN_DAYS ?? 3
  );
  const maxRemindersPerInvoice = Number(
    process.env.DUNNING_MAX_REMINDERS ?? 5
  );
  const maxPerClientCurrencyPerDay = Number(
    process.env.DUNNING_MAX_PER_CURRENCY_PER_DAY ?? 1
  );

  const { data: invoices, error: invError } = await supabaseAdmin
    .from('invoices')
    .select(
      `
      id,
      organization_id,
      client_id,
      invoice_number,
      description,
      amount,
      currency,
      status,
      due_date,
      promised_pay_date,
      dispute_note,
      client:clients(id, name, email),
      organization:organizations(id, name, default_locale)
    `
    )
    .not('status', 'in', '(paid,cancelled,void,draft)')
    .lte('due_date', todayIso);

  if (invError) {
    return NextResponse.json({ error: invError.message }, { status: 500 });
  }

  const candidateRows = (invoices ?? []) as InvoiceRow[];
  if (candidateRows.length === 0) {
    return NextResponse.json({
      ok: true,
      date: todayIso,
      scanned: 0,
      digestsSent: 0,
      invoicesLogged: 0,
      suppressed: {},
    });
  }

  const invoiceIds = candidateRows.map((r) => r.id);

  // Fetch reminder history and payment attempt signals in parallel
  const [logsRes, attemptsRes] = await Promise.all([
    supabaseAdmin
      .from('reminder_logs')
      .select('invoice_id, sent_at')
      .in('invoice_id', invoiceIds)
      .order('sent_at', { ascending: false }),
    supabaseAdmin
      .from('invoice_payment_attempts')
      .select('invoice_id, status, created_at')
      .in('invoice_id', invoiceIds)
      .order('created_at', { ascending: false }),
  ]);

  if (logsRes.error) {
    return NextResponse.json({ error: logsRes.error.message }, { status: 500 });
  }
  if (attemptsRes.error) {
    return NextResponse.json({ error: attemptsRes.error.message }, { status: 500 });
  }

  const logsByInvoice = new Map<string, ReminderLogRow[]>();
  for (const log of (logsRes.data ?? []) as ReminderLogRow[]) {
    const list = logsByInvoice.get(log.invoice_id) ?? [];
    list.push(log);
    logsByInvoice.set(log.invoice_id, list);
  }

  const nowMs = Date.now();
  const sixtyMinMs = 60 * 60 * 1000;
  const twentyFourHoursMs = 24 * 60 * 60 * 1000;

  const openDisputeInvoiceIds = new Set<string>();
  const recentAttemptInvoiceIds = new Set<string>();

  for (const attempt of (attemptsRes.data ?? []) as PaymentAttemptRow[]) {
    if (attempt.status === 'disputed') {
      openDisputeInvoiceIds.add(attempt.invoice_id);
    }
    const ageMs = nowMs - Date.parse(attempt.created_at);
    if (
      ['pending', 'succeeded'].includes(attempt.status) &&
      Number.isFinite(ageMs) &&
      ageMs <= sixtyMinMs
    ) {
      recentAttemptInvoiceIds.add(attempt.invoice_id);
    }
  }

  // Track 24h digest counts per (org, client, currency) from reminder_logs
  const digestCount24h = new Map<string, number>();
  const invoiceToGroupKey = new Map<string, string>();
  const rowById = new Map<string, InvoiceRow>();

  for (const row of candidateRows) {
    rowById.set(row.id, row);
    const currency = normalizeCurrency(row.currency);
    const groupKey = `${row.organization_id}:${row.client_id}:${currency}`;
    invoiceToGroupKey.set(row.id, groupKey);

    const logs = logsByInvoice.get(row.id) ?? [];
    const sentIn24h = logs.filter((l) => {
      const age = nowMs - Date.parse(l.sent_at);
      return Number.isFinite(age) && age <= twentyFourHoursMs;
    }).length;

    if (sentIn24h > 0) {
      digestCount24h.set(groupKey, (digestCount24h.get(groupKey) ?? 0) + sentIn24h);
    }
  }

  const suppressedCounts: Record<string, number> = {};
  const groupedEligible = new Map<string, InvoiceRow[]>();

  for (const row of candidateRows) {
    const currency = normalizeCurrency(row.currency);
    const groupKey = invoiceToGroupKey.get(row.id)!;
    const logs = logsByInvoice.get(row.id) ?? [];

    const candidate: DunningInvoiceCandidate = {
      id: row.id,
      organization_id: row.organization_id,
      client_id: row.client_id,
      currency,
      status: row.status,
      due_date: row.due_date,
      promised_pay_date: row.promised_pay_date,
      dispute_note: row.dispute_note,
      last_reminder_sent_at: logs[0]?.sent_at ?? null,
      reminders_sent_count: logs.length,
      has_open_dispute_attempt: openDisputeInvoiceIds.has(row.id),
      has_recent_payment_attempt: recentAttemptInvoiceIds.has(row.id),
    };

    const decision: SuppressionDecision = evaluateChaserSuppression(candidate, {
      todayIso,
      minDaysBetweenReminders,
      maxRemindersPerInvoice,
      sentInCurrencyDigestLast24h: digestCount24h.get(groupKey) ?? 0,
      maxPerClientCurrencyPerDay,
    });

    if (decision.suppress) {
      const reason = decision.reason ?? 'unknown';
      suppressedCounts[reason] = (suppressedCounts[reason] ?? 0) + 1;
      continue;
    }

    const bucket = groupedEligible.get(groupKey) ?? [];
    bucket.push(row);
    groupedEligible.set(groupKey, bucket);
  }

  const resendApiKey = process.env.RESEND_API_KEY?.trim();
  const canSendEmail = Boolean(
    resendApiKey && !resendApiKey.includes('your_resend_api_key')
  );
  const resend = canSendEmail ? new Resend(resendApiKey) : null;
  const fromEmail =
    process.env.RESEND_FROM_EMAIL || 'InvoiceFlow <onboarding@resend.dev>';
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL || '').replace(/\/+$/, '');

  let digestsSent = 0;
  let invoicesLogged = 0;
  const errors: Array<{ groupKey: string; error: string }> = [];

  for (const [groupKey, groupInvoices] of groupedEligible.entries()) {
    const first = groupInvoices[0];
    const client = unwrapRelation(first.client);
    const org = unwrapRelation(first.organization);
    const currency = normalizeCurrency(first.currency);
    const orgName = org?.name || 'InvoiceFlow Billing';

    const totalDue = groupInvoices.reduce(
      (sum, inv) => sum + Number(inv.amount),
      0
    );

    const linesText = groupInvoices
      .map((inv) => {
        const payLink = appUrl ? `${appUrl}/pay/${inv.id}` : `/pay/${inv.id}`;
        return `- ${inv.invoice_number} (Due ${formatDate(inv.due_date)}): ${formatCurrency(Number(inv.amount), currency)} — ${payLink}`;
      })
      .join('\n');

    const linesHtml = groupInvoices
      .map((inv) => {
        const payLink = appUrl ? `${appUrl}/pay/${inv.id}` : `/pay/${inv.id}`;
        return `<li><strong>${inv.invoice_number}</strong> (Due ${formatDate(inv.due_date)}) — ${formatCurrency(Number(inv.amount), currency)} · <a href="${payLink}">Pay Invoice</a></li>`;
      })
      .join('');

    let deliveryStatus: 'sent' | 'skipped_no_email' | 'failed' = 'sent';
    let providerMessageId: string | null = null;

    if (!client?.email) {
      deliveryStatus = 'skipped_no_email';
    } else if (resend) {
      try {
        const subject =
          groupInvoices.length === 1
            ? `Payment Reminder — ${first.invoice_number} (${formatCurrency(totalDue, currency)})`
            : `Payment Reminder — ${groupInvoices.length} Overdue ${currency} Invoices (${formatCurrency(totalDue, currency)})`;

        const sendRes = await resend.emails.send({
          from: fromEmail,
          to: [client.email],
          subject,
          text: `Hi ${client.name || 'Valued Client'},\n\nThis is a reminder from ${orgName} regarding the following overdue ${currency} balance (${formatCurrency(totalDue, currency)}):\n\n${linesText}\n\nBest regards,\n${orgName}`,
          html: `<p>Hi ${client.name || 'Valued Client'},</p><p>This is a reminder from <strong>${orgName}</strong> regarding your overdue <strong>${currency}</strong> balance (<strong>${formatCurrency(totalDue, currency)}</strong>):</p><ul>${linesHtml}</ul><p>Best regards,<br/>${orgName}</p>`,
        });

        if (sendRes.error) {
          deliveryStatus = 'failed';
          errors.push({ groupKey, error: sendRes.error.message });
        } else {
          providerMessageId = sendRes.data?.id ?? null;
          digestsSent += 1;
        }
      } catch (err) {
        deliveryStatus = 'failed';
        errors.push({
          groupKey,
          error: err instanceof Error ? err.message : 'Resend dispatch failed',
        });
      }
    } else {
      // Dry-run mode when RESEND_API_KEY is absent
      digestsSent += 1;
    }

    const sentAtIso = new Date().toISOString();
    const logRows = groupInvoices.map((inv) => ({
      invoice_id: inv.id,
      organization_id: inv.organization_id,
      client_id: inv.client_id,
      currency,
      channel: 'email',
      digest_key: groupKey,
      digest_invoice_count: groupInvoices.length,
      status: deliveryStatus,
      provider_message_id: providerMessageId,
      sent_at: sentAtIso,
    }));

    const { error: logInsertErr } = await supabaseAdmin
      .from('reminder_logs')
      .insert(logRows);

    if (logInsertErr) {
      errors.push({ groupKey, error: logInsertErr.message });
    } else {
      invoicesLogged += logRows.length;
    }
  }

  return NextResponse.json({
    ok: errors.length === 0,
    date: todayIso,
    scanned: candidateRows.length,
    eligibleGroups: groupedEligible.size,
    digestsSent,
    invoicesLogged,
    suppressed: suppressedCounts,
    errors,
  });
}