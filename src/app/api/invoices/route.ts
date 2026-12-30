import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getTodayIsoDate } from '@/lib/formatters';
import {
  countActiveInvoicesForOrg,
  evaluateInvoiceQuota,
} from '@/lib/plan-enforcement';
import type { LineItem } from '@/lib/types';

export const dynamic = 'force-dynamic';

interface CreateInvoiceBody {
  organizationId?: string;
  clientMode?: 'existing' | 'new';
  clientId?: string;
  newClient?: {
    name?: string;
    company?: string | null;
    email?: string;
    phone?: string | null;
  };
  invoiceNumber?: string;
  description?: string;
  currency?: string;
  status?: 'sent' | 'draft';
  issueDate?: string;
  dueDate?: string;
  lineItems?: LineItem[];
}

function normalizeCurrencyCode(raw?: string | null): string {
  const cleaned = (raw ?? 'ZAR').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(cleaned) ? cleaned : 'ZAR';
}

export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization');
    const token = authHeader?.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : null;

    if (!token) {
      return NextResponse.json(
        { ok: false, error: 'Missing authorization token.' },
        { status: 401 }
      );
    }

    let body: CreateInvoiceBody;
    try {
      body = (await request.json()) as CreateInvoiceBody;
    } catch {
      return NextResponse.json(
        { ok: false, error: 'Invalid JSON request body.' },
        { status: 400 }
      );
    }

    const organizationId = body.organizationId?.trim();
    const invoiceNumber = body.invoiceNumber?.trim();
    const description = body.description?.trim();
    const issueDate = body.issueDate?.trim();
    const dueDate = body.dueDate?.trim();

    if (!organizationId || !invoiceNumber || !description || !issueDate || !dueDate) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'organizationId, invoiceNumber, description, issueDate, and dueDate are required.',
        },
        { status: 400 }
      );
    }

    const sanitizedItems = (body.lineItems ?? [])
      .filter(
        (li) =>
          li.description?.trim() &&
          Number(li.quantity) > 0 &&
          Number(li.unit_price) > 0
      )
      .map((li) => ({
        description: li.description.trim(),
        quantity: Number(li.quantity),
        unit_price: Number(Number(li.unit_price).toFixed(2)),
      }));

    const totalAmount = sanitizedItems.reduce(
      (sum, item) => sum + item.quantity * item.unit_price,
      0
    );

    if (totalAmount <= 0) {
      return NextResponse.json(
        { ok: false, error: 'Total invoice amount must be greater than zero.' },
        { status: 400 }
      );
    }

    const supabaseAdmin = getSupabaseAdmin();

    const { data: userData, error: userErr } = await supabaseAdmin.auth.getUser(token);
    if (userErr || !userData.user) {
      return NextResponse.json(
        { ok: false, error: 'Invalid session token.' },
        { status: 401 }
      );
    }

    const { data: org, error: orgErr } = await supabaseAdmin
      .from('organizations')
      .select('id, owner_id, plan_tier, subscription_status')
      .eq('id', organizationId)
      .maybeSingle();

    if (orgErr) {
      return NextResponse.json({ ok: false, error: orgErr.message }, { status: 500 });
    }

    if (!org) {
      return NextResponse.json(
        { ok: false, error: 'Organization not found.' },
        { status: 404 }
      );
    }

    if (org.owner_id !== userData.user.id) {
      return NextResponse.json({ ok: false, error: 'Forbidden.' }, { status: 403 });
    }

    // Enforce plan tier & active invoice limit server-side before creating client/invoice
    const currentActiveCount = await countActiveInvoicesForOrg(
      supabaseAdmin,
      organizationId
    );
    const quota = evaluateInvoiceQuota({
      org,
      currentActiveCount,
      incomingCount: 1,
      requireCsvImport: false,
    });

    if (!quota.allowed) {
      return NextResponse.json(
        {
          ok: false,
          code: quota.code,
          error:
            quota.message ||
            'Your subscription plan limit has been reached for creating invoices.',
          limits: {
            currentActiveCount: quota.currentActiveCount,
            maxActiveInvoices: quota.maxActiveInvoices,
          },
        },
        { status: 403 }
      );
    }

    let resolvedClientId = body.clientId?.trim() || '';
    let createdClient = null;

    if (body.clientMode === 'new' || !resolvedClientId) {
      const name = body.newClient?.name?.trim();
      const email = body.newClient?.email?.trim();

      if (!name || !email) {
        return NextResponse.json(
          { ok: false, error: 'Client name and email are required.' },
          { status: 400 }
        );
      }

      const { data: insertedClient, error: clientErr } = await supabaseAdmin
        .from('clients')
        .insert({
          organization_id: organizationId,
          name,
          company: body.newClient?.company?.trim() || null,
          email,
          phone: body.newClient?.phone?.trim() || null,
          reliability_label: 'On-Time',
        })
        .select('*')
        .single();

      if (clientErr) {
        return NextResponse.json(
          { ok: false, error: clientErr.message },
          { status: 500 }
        );
      }

      createdClient = insertedClient;
      resolvedClientId = insertedClient.id;
    } else {
      const { data: existingClient, error: clientLookupErr } = await supabaseAdmin
        .from('clients')
        .select('id')
        .eq('id', resolvedClientId)
        .eq('organization_id', organizationId)
        .maybeSingle();

      if (clientLookupErr) {
        return NextResponse.json(
          { ok: false, error: clientLookupErr.message },
          { status: 500 }
        );
      }

      if (!existingClient) {
        return NextResponse.json(
          { ok: false, error: 'Selected client does not belong to this organization.' },
          { status: 404 }
        );
      }
    }

    const requestedStatus = body.status === 'draft' ? 'draft' : 'sent';
    const effectiveStatus =
      requestedStatus === 'sent' && dueDate < getTodayIsoDate()
        ? 'overdue'
        : requestedStatus;

    const { data: newInvoice, error: invErr } = await supabaseAdmin
      .from('invoices')
      .insert({
        organization_id: organizationId,
        client_id: resolvedClientId,
        invoice_number: invoiceNumber,
        description,
        line_items: sanitizedItems,
        amount: Number(totalAmount.toFixed(2)),
        currency: normalizeCurrencyCode(body.currency),
        status: effectiveStatus,
        issue_date: issueDate,
        due_date: dueDate,
      })
      .select('*, client:clients(*)')
      .single();

    if (invErr) {
      return NextResponse.json(
        { ok: false, error: invErr.message },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      client: createdClient,
      invoice: newInvoice,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to create invoice.';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}