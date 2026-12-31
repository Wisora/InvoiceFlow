import { NextRequest, NextResponse } from 'next/server';
import { Resend } from 'resend';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { formatCurrency, formatDate, getDaysOverdue } from '@/lib/formatters';
import { buildEscalationEmail, determineEscalationTier } from '@/lib/emailTemplates';
import { evaluateReminderAccess } from '@/lib/plan-enforcement';
import {
  buildLocalizedReminderCopy,
  normalizeLocale,
  type SupportedLocale,
} from '@/lib/i18n/invoiceReminders';
import type { PlanTier } from '@/lib/paystack-plans';
import type { ReminderTier } from '@/lib/types';

export const dynamic = 'force-dynamic';

interface RemindRequestBody {
  invoiceId?: string;
  locale?: string | null;
}

interface JoinedOrganization {
  id: string;
  name: string;
  owner_id: string;
  default_locale?: string | null;
  plan_tier?: PlanTier | null;
  subscription_status?: string | null;
}

interface JoinedClient {
  id: string;
  name: string;
  email: string;
  preferred_locale?: string | null;
}

function normalizeCurrencyCode(raw?: string | null): string {
  const cleaned = (raw ?? 'ZAR').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(cleaned) ? cleaned : 'ZAR';
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildLocalizedEmailPayload(params: {
  locale: SupportedLocale;
  organizationName: string;
  clientName: string;
  invoiceNumber: string;
  description: string;
  amount: number;
  currency: string;
  dueDate: string;
  daysOverdue: number;
  payUrl: string;
  tier: ReminderTier;
}) {
  const amountFormatted = formatCurrency(params.amount, params.currency);
  const dueDateFormatted = formatDate(params.dueDate);

  if (params.locale === 'en') {
    return buildEscalationEmail({
      tier: params.tier,
      organizationName: params.organizationName,
      clientName: params.clientName,
      invoiceNumber: params.invoiceNumber,
      description: params.description,
      amount: params.amount,
      currency: params.currency,
      dueDate: params.dueDate,
      daysOverdue: params.daysOverdue,
      payUrl: params.payUrl,
    });
  }

  const copy = buildLocalizedReminderCopy(params.locale, {
    invoiceNumber: params.invoiceNumber,
    clientName: params.clientName,
    organizationName: params.organizationName,
    amountFormatted,
    dueDateFormatted,
    payUrl: params.payUrl,
    daysOverdue: params.daysOverdue,
  });

  const safeOrg = escapeHtml(params.organizationName);
  const safeInvoice = escapeHtml(params.invoiceNumber);
  const safeDesc = escapeHtml(params.description || '');
  const safePayUrl = escapeHtml(params.payUrl);

  const text = [
    copy.greeting,
    '',
    copy.body,
    safeDesc ? `${params.invoiceNumber}: ${params.description}` : null,
    `${copy.amountLabel}: ${amountFormatted}`,
    `${copy.dueDateLabel}: ${dueDateFormatted}`,
    `${copy.ctaLabel}: ${params.payUrl}`,
    '',
    copy.footer,
  ]
    .filter((line): line is string => Boolean(line))
    .join('\n');

  const html = `
    <div style="font-family: Inter, Arial, sans-serif; max-width: 560px; margin: 0 auto; color: #0f172a; line-height: 1.5;">
      <p style="font-size: 15px; margin: 0 0 12px;">${escapeHtml(copy.greeting)}</p>
      <p style="font-size: 14px; margin: 0 0 16px;">${escapeHtml(copy.body)}</p>
      <table style="width: 100%; border-collapse: collapse; margin: 0 0 20px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px;">
        <tr>
          <td style="padding: 10px 14px; font-size: 13px; color: #475569;">${escapeHtml(copy.amountLabel)}</td>
          <td style="padding: 10px 14px; font-size: 14px; font-weight: 600; text-align: right;">${escapeHtml(amountFormatted)}</td>
        </tr>
        <tr>
          <td style="padding: 10px 14px; font-size: 13px; color: #475569;">${escapeHtml(copy.dueDateLabel)}</td>
          <td style="padding: 10px 14px; font-size: 14px; font-weight: 600; text-align: right;">${escapeHtml(dueDateFormatted)}</td>
        </tr>
        ${
          safeDesc
            ? `<tr><td colspan="2" style="padding: 8px 14px 12px; font-size: 12px; color: #64748b; border-top: 1px solid #e2e8f0;">${safeInvoice} — ${safeDesc}</td></tr>`
            : ''
        }
      </table>
      <p style="margin: 0 0 20px;">
        <a href="${safePayUrl}" style="display: inline-block; background: #059669; color: #ffffff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-size: 14px; font-weight: 600;">
          ${escapeHtml(copy.ctaLabel)}
        </a>
      </p>
      <p style="font-size: 12px; color: #64748b; margin: 0;">${escapeHtml(copy.footer)} (${safeOrg})</p>
    </div>
  `.trim();

  return {
    subject: copy.subject,
    html,
    text,
  };
}

export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization');
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    if (!token) {
      return NextResponse.json({ error: 'Missing authorization token.' }, { status: 401 });
    }

    let body: RemindRequestBody;
    try {
      body = (await request.json()) as RemindRequestBody;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const invoiceId = body.invoiceId?.trim();
    if (!invoiceId) {
      return NextResponse.json({ error: 'invoiceId is required.' }, { status: 400 });
    }

    const supabaseAdmin = getSupabaseAdmin();
    const { data: userData, error: userError } = await supabaseAdmin.auth.getUser(token);
    if (userError || !userData.user) {
      return NextResponse.json({ error: 'Invalid session token.' }, { status: 401 });
    }

    const { data: invoice, error: invError } = await supabaseAdmin
      .from('invoices')
      .select(
        `
        id,
        organization_id,
        invoice_number,
        description,
        amount,
        currency,
        status,
        due_date,
        client:clients(id, name, email, preferred_locale),
        organization:organizations(id, name, owner_id, default_locale, plan_tier, subscription_status)
      `
      )
      .eq('id', invoiceId)
      .maybeSingle();

    if (invError) {
      return NextResponse.json({ error: invError.message }, { status: 500 });
    }

    if (!invoice) {
      return NextResponse.json({ error: 'Invoice not found.' }, { status: 404 });
    }

    const org = Array.isArray(invoice.organization)
      ? (invoice.organization[0] as JoinedOrganization | undefined) ?? null
      : (invoice.organization as JoinedOrganization | null);

    const client = Array.isArray(invoice.client)
      ? (invoice.client[0] as JoinedClient | undefined) ?? null
      : (invoice.client as JoinedClient | null);

    if (!org || org.owner_id !== userData.user.id) {
      return NextResponse.json({ error: 'Forbidden.' }, { status: 403 });
    }

    const reminderAccess = evaluateReminderAccess({
      org: {
        id: org.id,
        plan_tier: org.plan_tier,
        subscription_status: org.subscription_status,
      },
      mode: 'manual',
    });

    if (!reminderAccess.allowed) {
      return NextResponse.json(
        {
          error: reminderAccess.message || 'Subscription plan does not allow sending reminders.',
          code: reminderAccess.code,
        },
        { status: 403 }
      );
    }

    const clientEmail = client?.email?.trim();
    if (!clientEmail) {
      return NextResponse.json(
        { error: 'Client does not have a valid email address.' },
        { status: 400 }
      );
    }

    const amount = Number(invoice.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json(
        { error: 'Invoice has an invalid amount.' },
        { status: 400 }
      );
    }

    const resendApiKey = process.env.RESEND_API_KEY?.trim();
    if (!resendApiKey || resendApiKey.includes('your_resend_api_key')) {
      return NextResponse.json(
        { error: 'RESEND_API_KEY is not configured in environment variables.' },
        { status: 500 }
      );
    }

    const resend = new Resend(resendApiKey);
    const fromEmail =
      process.env.RESEND_FROM_EMAIL?.trim() || 'InvoiceFlow <onboarding@resend.dev>';
    const appUrl = (
      process.env.NEXT_PUBLIC_APP_URL?.trim() ||
      request.nextUrl.origin ||
      'http://localhost:3000'
    ).replace(/\/$/, '');

    const daysOverdue = getDaysOverdue(invoice.due_date);
    const tier: ReminderTier =
      (determineEscalationTier(daysOverdue) as ReminderTier | null) ?? 'manual';
    const payUrl = `${appUrl}/pay/${invoice.id}`;
    const currency = normalizeCurrencyCode(invoice.currency);
    const locale = normalizeLocale(
      body.locale ?? client?.preferred_locale ?? org.default_locale ?? 'en'
    );

    const emailContent = buildLocalizedEmailPayload({
      locale,
      tier,
      organizationName: org.name,
      clientName: client?.name || 'Valued Client',
      invoiceNumber: invoice.invoice_number,
      description: invoice.description,
      amount,
      currency,
      dueDate: invoice.due_date,
      daysOverdue,
      payUrl,
    });

    const { data: sendResult, error: sendError } = await resend.emails.send({
      from: fromEmail,
      to: [clientEmail],
      subject: emailContent.subject,
      html: emailContent.html,
      text: emailContent.text,
    });

    if (sendError) {
      return NextResponse.json({ error: sendError.message }, { status: 502 });
    }

    const nowIso = new Date().toISOString();
    const targetOrgId = invoice.organization_id || org.id;

    const { error: logError } = await supabaseAdmin.from('reminder_logs').insert({
      organization_id: targetOrgId,
      invoice_id: invoice.id,
      channel: 'email',
      template_tier: tier,
      recipient: clientEmail,
      subject: emailContent.subject,
      provider_message_id: sendResult?.id ?? null,
      status: 'sent',
      sent_at: nowIso,
    });

    if (logError) {
      console.error('Failed to insert reminder_logs:', logError);
      return NextResponse.json(
        { error: `Email sent, but failed to record reminder log: ${logError.message}` },
        { status: 500 }
      );
    }

    const nextStatus =
      invoice.status === 'draft'
        ? daysOverdue > 0
          ? 'overdue'
          : 'sent'
        : invoice.status;

    const { error: updateError } = await supabaseAdmin
      .from('invoices')
      .update({
        last_reminded_at: nowIso,
        status: nextStatus,
      })
      .eq('id', invoice.id);

    if (updateError) {
      console.error('Failed to update invoice last_reminded_at:', updateError);
      return NextResponse.json(
        { error: `Reminder logged, but failed to update invoice: ${updateError.message}` },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      locale,
      messageId: sendResult?.id ?? null,
      sentAt: nowIso,
      status: nextStatus,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to send reminder.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}