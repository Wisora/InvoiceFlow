import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';

export const dynamic = 'force-dynamic';

interface ManualBankInstructionsPayload {
  bank_name?: string;
  account_holder?: string;
  account_number?: string;
  branch_code?: string;
  swift_code?: string;
  reference_note?: string;
}

interface SaveManualBody {
  organization_id?: string;
  mode?: 'test' | 'live';
  status?: 'active' | 'disconnected';
  external_checkout_url_template?: string | null;
  bank_instructions?: ManualBankInstructionsPayload | null;
  supported_currencies?: string[];
  is_default?: boolean;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function extractCookieAccessToken(
  cookieStore: Awaited<ReturnType<typeof cookies>>
): string | null {
  const direct = cookieStore.get('sb-access-token')?.value;
  if (direct) return direct;

  const authCookies = cookieStore
    .getAll()
    .filter((c) => c.name.includes('auth-token'))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (authCookies.length === 0) return null;

  const combined = authCookies.map((c) => c.value).join('');
  const raw = combined.startsWith('base64-')
    ? Buffer.from(combined.slice('base64-'.length), 'base64').toString('utf8')
    : decodeURIComponent(combined);

  try {
    const parsed: unknown = JSON.parse(raw);

    if (Array.isArray(parsed) && typeof parsed[0] === 'string') {
      return parsed[0];
    }

    if (parsed && typeof parsed === 'object') {
      const record = parsed as {
        access_token?: unknown;
        currentSession?: { access_token?: unknown } | null;
      };
      if (typeof record.access_token === 'string') {
        return record.access_token;
      }
      if (
        record.currentSession &&
        typeof record.currentSession === 'object' &&
        typeof record.currentSession.access_token === 'string'
      ) {
        return record.currentSession.access_token;
      }
    }
  } catch {
    return raw || null;
  }

  return null;
}

async function getAuthenticatedUser(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) return null;

  const authClient = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const authHeader = request.headers.get('authorization');
  const bearerToken = authHeader?.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : null;

  if (bearerToken) {
    const { data, error } = await authClient.auth.getUser(bearerToken);
    if (!error && data.user) return data.user;
  }

  const cookieStore = await cookies();
  const cookieToken = extractCookieAccessToken(cookieStore);
  if (!cookieToken) return null;

  const { data, error } = await authClient.auth.getUser(cookieToken);
  if (error || !data.user) return null;
  return data.user;
}

function normalizeOptionalCurrencies(raw?: string[]): string[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  return Array.from(
    new Set(
      raw
        .map((c) => c.trim().toUpperCase())
        .filter((c) => /^[A-Z]{3}$/.test(c))
    )
  );
}

function sanitizeBankInstructions(
  raw?: ManualBankInstructionsPayload | null
): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};

  const entries: Array<[keyof ManualBankInstructionsPayload, unknown]> = [
    ['bank_name', raw.bank_name],
    ['account_holder', raw.account_holder],
    ['account_number', raw.account_number],
    ['branch_code', raw.branch_code],
    ['swift_code', raw.swift_code],
    ['reference_note', raw.reference_note],
  ];

  const cleaned: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed) cleaned[key] = trimmed;
    }
  }
  return cleaned;
}

function normalizeUrlTemplate(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    // Validate scheme using placeholder values so {{invoice_number}} etc. pass
    const probe = trimmed
      .replaceAll('{{invoice_id}}', 'inv-id')
      .replaceAll('{{invoice_number}}', 'INV-001')
      .replaceAll('{{currency}}', 'ZAR');
    const parsed = new URL(probe);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
    }

    let body: SaveManualBody;
    try {
      body = (await request.json()) as SaveManualBody;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
    }

    const organizationId = body.organization_id?.trim();
    const mode = body.mode === 'test' ? 'test' : 'live';
    const status = body.status === 'disconnected' ? 'disconnected' : 'active';
    const bankInstructions = sanitizeBankInstructions(body.bank_instructions);
    const rawUrl = body.external_checkout_url_template?.trim() || null;
    const checkoutUrlTemplate = rawUrl ? normalizeUrlTemplate(rawUrl) : null;

    if (!organizationId || !UUID_RE.test(organizationId)) {
      return NextResponse.json(
        { error: 'A valid organization_id UUID is required.' },
        { status: 400 }
      );
    }

    if (rawUrl && !checkoutUrlTemplate) {
      return NextResponse.json(
        { error: 'External payment link must be a valid http(s) URL.' },
        { status: 400 }
      );
    }

    const hasInstructions = Object.keys(bankInstructions).length > 0;
    if (status === 'active' && !hasInstructions && !checkoutUrlTemplate) {
      return NextResponse.json(
        {
          error:
            'Provide at least one bank/EFT instruction or an external payment link to enable manual settlement.',
        },
        { status: 400 }
      );
    }

    const supabaseAdmin = getSupabaseAdmin();

    const { data: org, error: orgErr } = await supabaseAdmin
      .from('organizations')
      .select('id, owner_id')
      .eq('id', organizationId)
      .maybeSingle();

    if (orgErr) {
      return NextResponse.json({ error: orgErr.message }, { status: 500 });
    }
    if (!org || org.owner_id !== user.id) {
      return NextResponse.json({ error: 'Forbidden.' }, { status: 403 });
    }

    const supportedCurrencies = normalizeOptionalCurrencies(
      body.supported_currencies
    );
    const isDefault = Boolean(body.is_default);

    if (isDefault) {
      const { error: resetDefaultErr } = await supabaseAdmin
        .from('organization_payment_connections')
        .update({ is_default: false })
        .eq('organization_id', organizationId)
        .eq('mode', mode);

      if (resetDefaultErr) {
        return NextResponse.json(
          { error: resetDefaultErr.message },
          { status: 500 }
        );
      }
    }

    const { data: saved, error: upsertErr } = await supabaseAdmin
      .from('organization_payment_connections')
      .upsert(
        {
          organization_id: organizationId,
          provider: 'manual_link',
          mode,
          status,
          external_checkout_url_template: checkoutUrlTemplate,
          bank_instructions: bankInstructions,
          charges_enabled: false,
          payouts_enabled: false,
          supported_currencies: supportedCurrencies,
          is_default: isDefault,
        },
        { onConflict: 'organization_id,provider,mode' }
      )
      .select(
        `id, organization_id, provider, mode, status,
         external_checkout_url_template, bank_instructions,
         supported_currencies, is_default, updated_at`
      )
      .single();

    if (upsertErr) {
      return NextResponse.json({ error: upsertErr.message }, { status: 500 });
    }

    return NextResponse.json({
      ok: true,
      connection: saved,
    });
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'Failed to save manual bank / EFT settings.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}