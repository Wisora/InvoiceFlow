import { NextRequest, NextResponse } from 'next/server';
import { Resend } from 'resend';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getDaysOverdue } from '@/lib/formatters';
import { buildEscalationEmail, determineEscalationTier } from '@/lib/emailTemplates';
import { evaluateReminderAccess } from '@/lib/plan-enforcement';
import type { PlanTier } from '@/lib/paystack-plans';
import type { ReminderTier } from '@/lib/types';

export const dynamic = 'force-dynamic';

interface RemindRequestBody {
  invoiceId?: string;
}

interface JoinedOrganization {
  id: string;
  name: string;
  owner_id: string;
  plan_tier?: PlanTier | null;
  subscription_status?: string | null;
}

interface JoinedClient {
  id: string;
  name: string;
  email: string;
}

function normalizeCurrencyCode(raw?: string | null): string {
  const cleaned = (raw ?? 'ZAR').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(cleaned) ? cleaned : 'ZAR';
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
        client:clients(id, name, email),
        organization:organizations(id, name, owner_id, plan_tier, subscription_status)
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

    // Supabase joined relations can be returned as an object or single-element array depending on schema inference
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

    const emailContent = buildEscalationEmail({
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

    // If invoice was draft, promote to sent/overdue on manual reminder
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
      messageId: sendResult?.id ?? null,
      sentAt: nowIso,
      status: nextStatus,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to send reminder.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}