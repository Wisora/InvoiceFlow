import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { storePaymentVaultSecret } from '@/lib/payments/storeVaultSecret';

export const dynamic = 'force-dynamic';

interface SavePaystackBody {
  organization_id?: string;
  mode?: 'test' | 'live';
  public_key?: string;
  secret_key?: string; // Optional on metadata-only updates if secret_vault_id already exists
  webhook_secret_key?: string;
  supported_currencies?: string[];
  is_default?: boolean;
  status?: 'pending' | 'active' | 'restricted' | 'disconnected';
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function extractCookieAccessToken(
  cookieStore: Awaited<ReturnType<typeof cookies>>
): string | null {
  const direct = cookieStore.get('sb-access-token')?.value;
  if (direct) return direct;

  // Handle Supabase chunked cookies (e.g. sb-<ref>-auth-token.0, .1) and single auth-token cookies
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

function normalizeCurrencies(raw?: string[]): string[] {
  if (!Array.isArray(raw) || raw.length === 0) return ['ZAR'];
  const cleaned = raw
    .map((c) => c.trim().toUpperCase())
    .filter((c) => /^[A-Z]{3}$/.test(c));
  return cleaned.length > 0 ? Array.from(new Set(cleaned)) : ['ZAR'];
}

export async function POST(request: NextRequest) {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
    }

    let body: SavePaystackBody;
    try {
      body = (await request.json()) as SavePaystackBody;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
    }

    const organizationId = body.organization_id?.trim();
    const mode = body.mode === 'test' ? 'test' : 'live';
    const publicKey = body.public_key?.trim() ?? '';
    const secretKey = body.secret_key?.trim() ?? '';
    const webhookSecretKey = body.webhook_secret_key?.trim() ?? '';

    if (!organizationId || !UUID_RE.test(organizationId)) {
      return NextResponse.json(
        { error: 'A valid organization_id UUID is required.' },
        { status: 400 }
      );
    }

    if (!publicKey.startsWith('pk_')) {
      return NextResponse.json(
        { error: 'A valid Paystack public key (pk_...) is required.' },
        { status: 400 }
      );
    }

    const supabaseAdmin = getSupabaseAdmin();

    // Verify caller owns the workspace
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

    // Load existing connection so we can rotate or preserve Vault UUIDs
    const { data: existingConn, error: connErr } = await supabaseAdmin
      .from('organization_payment_connections')
      .select('id, secret_vault_id, webhook_secret_vault_id')
      .eq('organization_id', organizationId)
      .eq('provider', 'paystack')
      .eq('mode', mode)
      .maybeSingle();

    if (connErr) {
      return NextResponse.json({ error: connErr.message }, { status: 500 });
    }

    let secretVaultId = existingConn?.secret_vault_id ?? null;
    if (secretKey) {
      if (!secretKey.startsWith('sk_')) {
        return NextResponse.json(
          { error: 'Paystack secret key must start with sk_.' },
          { status: 400 }
        );
      }
      secretVaultId = await storePaymentVaultSecret({
        organizationId,
        provider: 'paystack',
        mode,
        slot: 'secret_key',
        secretValue: secretKey,
        existingSecretId: existingConn?.secret_vault_id ?? null,
      });
    }

    if (!secretVaultId) {
      return NextResponse.json(
        { error: 'secret_key is required for a new Paystack connection.' },
        { status: 400 }
      );
    }

    let webhookSecretVaultId = existingConn?.webhook_secret_vault_id ?? null;
    if (webhookSecretKey) {
      webhookSecretVaultId = await storePaymentVaultSecret({
        organizationId,
        provider: 'paystack',
        mode,
        slot: 'webhook_secret',
        secretValue: webhookSecretKey,
        existingSecretId: existingConn?.webhook_secret_vault_id ?? null,
      });
    }

    const supportedCurrencies = normalizeCurrencies(body.supported_currencies);
    const isDefault = Boolean(body.is_default);
    const status = body.status ?? 'active';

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
          provider: 'paystack',
          mode,
          status,
          public_key: publicKey,
          secret_vault_id: secretVaultId,
          webhook_secret_vault_id: webhookSecretVaultId,
          charges_enabled: status === 'active',
          payouts_enabled: status === 'active',
          supported_currencies: supportedCurrencies,
          is_default: isDefault,
        },
        { onConflict: 'organization_id,provider,mode' }
      )
      .select(
        `id, organization_id, provider, mode, status, public_key,
         secret_vault_id, webhook_secret_vault_id, charges_enabled,
         payouts_enabled, supported_currencies, is_default, updated_at`
      )
      .single();

    if (upsertErr) {
      return NextResponse.json({ error: upsertErr.message }, { status: 500 });
    }

    return NextResponse.json({
      ok: true,
      connection: {
        ...saved,
        has_secret: Boolean(saved.secret_vault_id),
        has_webhook_secret: Boolean(saved.webhook_secret_vault_id),
      },
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Failed to save Paystack settings.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}