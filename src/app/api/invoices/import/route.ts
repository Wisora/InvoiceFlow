import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { getTodayIsoDate, type ParsedCsvRow } from '@/lib/formatters';
import {
  countActiveInvoicesForOrg,
  evaluateInvoiceQuota,
} from '@/lib/plan-enforcement';

export const dynamic = 'force-dynamic';

interface ImportCsvRequestBody {
  organizationId?: string;
  rows?: ParsedCsvRow[];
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

    let body: ImportCsvRequestBody;
    try {
      body = (await request.json()) as ImportCsvRequestBody;
    } catch {
      return NextResponse.json(
        { ok: false, error: 'Invalid JSON request body.' },
        { status: 400 }
      );
    }

    const organizationId = body.organizationId?.trim();
    if (!organizationId) {
      return NextResponse.json(
        { ok: false, error: 'organizationId is required.' },
        { status: 400 }
      );
    }

    const validRows = (body.rows ?? []).filter((r) => r && r.valid);
    if (validRows.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'No valid CSV rows provided to import.' },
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

    // Enforce CSV feature access & full batch active invoice limit server-side
    const currentActiveCount = await countActiveInvoicesForOrg(
      supabaseAdmin,
      organizationId
    );
    const quota = evaluateInvoiceQuota({
      org,
      currentActiveCount,
      incomingCount: validRows.length,
      requireCsvImport: true,
    });

    if (!quota.allowed) {
      return NextResponse.json(
        {
          ok: false,
          code: quota.code,
          error:
            quota.message ||
            'Your subscription plan does not allow this CSV import.',
          limits: {
            currentActiveCount: quota.currentActiveCount,
            maxActiveInvoices: quota.maxActiveInvoices,
          },
        },
        { status: 403 }
      );
    }

    // Load existing clients for this organization so lookup is authoritative on the server
    const { data: existingClients, error: existingClientsErr } = await supabaseAdmin
      .from('clients')
      .select('id, email')
      .eq('organization_id', organizationId);

    if (existingClientsErr) {
      return NextResponse.json(
        { ok: false, error: existingClientsErr.message },
        { status: 500 }
      );
    }

    const emailToClientId = new Map<string, string>();
    for (const c of existingClients ?? []) {
      if (c.email) {
        emailToClientId.set(String(c.email).trim().toLowerCase(), String(c.id));
      }
    }

    const missingClientsMap = new Map<
      string,
      {
        organization_id: string;
        name: string;
        company: string | null;
        email: string;
        phone: string | null;
        reliability_label: 'On-Time';
      }
    >();

    for (const row of validRows) {
      const key = row.client_email.trim().toLowerCase();
      if (!emailToClientId.has(key) && !missingClientsMap.has(key)) {
        missingClientsMap.set(key, {
          organization_id: organizationId,
          name: row.client_name.trim(),
          company: row.client_company?.trim() || null,
          email: row.client_email.trim(),
          phone: row.client_phone?.trim() || null,
          reliability_label: 'On-Time',
        });
      }
    }

    if (missingClientsMap.size > 0) {
      const { data: insertedClients, error: cErr } = await supabaseAdmin
        .from('clients')
        .insert(Array.from(missingClientsMap.values()))
        .select('id, email');

      if (cErr) {
        return NextResponse.json(
          { ok: false, error: cErr.message },
          { status: 500 }
        );
      }

      for (const ic of insertedClients ?? []) {
        emailToClientId.set(
          String(ic.email).trim().toLowerCase(),
          String(ic.id)
        );
      }
    }

    const todayIso = getTodayIsoDate();
    const invoicesPayload = validRows.map((row) => {
      const clientId = emailToClientId.get(row.client_email.trim().toLowerCase())!;
      const normalizedStatus = row.status === 'draft' ? 'draft' : 'sent';
      const effectiveStatus =
        normalizedStatus !== 'draft' && row.due_date < todayIso
          ? 'overdue'
          : normalizedStatus;
      const amt = Number(row.amount);

      return {
        organization_id: organizationId,
        client_id: clientId,
        invoice_number: row.invoice_number.trim(),
        description: row.description.trim(),
        line_items: [
          {
            description: row.description.trim(),
            quantity: 1,
            unit_price: amt,
          },
        ],
        amount: Number(amt.toFixed(2)),
        currency: (row.currency || 'ZAR').toUpperCase(),
        status: effectiveStatus,
        issue_date: todayIso,
        due_date: row.due_date,
      };
    });

    const { data: insertedInvoices, error: invErr } = await supabaseAdmin
      .from('invoices')
      .insert(invoicesPayload)
      .select('id');

    if (invErr) {
      return NextResponse.json(
        { ok: false, error: invErr.message },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      importedCount: insertedInvoices?.length ?? invoicesPayload.length,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Bulk CSV import failed.';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}