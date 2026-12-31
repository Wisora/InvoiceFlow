import type { SupabaseClient } from '@supabase/supabase-js';

export type PaymentProvider = 'stripe_connect' | 'paystack' | 'manual_link';
export type PaymentMode = 'test' | 'live';

export interface InvoiceForPayment {
  id: string;
  invoice_number: string;
  organization_id: string;
  currency: string;
  total_amount: number; // major units, e.g. 2400.00 or 12500
  status: string;
}

export interface PaymentConnectionRow {
  id: string;
  organization_id: string;
  provider: PaymentProvider;
  mode: PaymentMode;
  status: 'pending' | 'active' | 'restricted' | 'disconnected';
  external_account_id: string | null;
  charges_enabled: boolean;
  payouts_enabled: boolean;
  public_key: string | null;
  secret_vault_id: string | null;
  external_checkout_url_template: string | null;
  bank_instructions: Record<string, unknown> | null;
  supported_currencies: string[];
  is_default: boolean;
}

export type ResolvedPaymentRail =
  | {
      rail: 'stripe_connect';
      connectionId: string;
      mode: PaymentMode;
      accountId: string;
      amountMinor: number;
      currency: string;
    }
  | {
      rail: 'paystack';
      connectionId: string;
      mode: PaymentMode;
      publicKey: string;
      secretVaultId: string;
      amountMinor: number;
      currency: string;
    }
  | {
      rail: 'manual_link';
      connectionId: string | null;
      mode: PaymentMode;
      checkoutUrl: string | null;
      bankInstructions: Record<string, unknown>;
      amountMinor: number;
      currency: string;
    };

const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA',
  'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
]);

export function toMinorUnits(amountMajor: number, currency: string): number {
  const code = currency.trim().toUpperCase();
  const factor = ZERO_DECIMAL_CURRENCIES.has(code) ? 1 : 100;
  return Math.round(amountMajor * factor);
}

function isConnectionUsable(conn: PaymentConnectionRow, currency: string): boolean {
  if (conn.status !== 'active') return false;

  const supportsCurrency =
    conn.supported_currencies.length === 0 ||
    conn.supported_currencies.map((c) => c.toUpperCase()).includes(currency);

  if (!supportsCurrency) return false;

  if (conn.provider === 'stripe_connect') {
    return Boolean(conn.external_account_id && conn.charges_enabled);
  }
  if (conn.provider === 'paystack') {
    return Boolean(conn.public_key && conn.secret_vault_id);
  }
  return true; // manual_link
}

function scoreConnection(conn: PaymentConnectionRow, currency: string): number {
  let score = 0;
  const currencyList = conn.supported_currencies.map((c) => c.toUpperCase());

  // 1. Explicit currency match beats wildcard/empty currency lists
  if (currencyList.includes(currency)) score += 100;

  // 2. Regional affinity when no explicit list is set
  if (currency === 'ZAR' && conn.provider === 'paystack') score += 40;
  if (currency !== 'ZAR' && conn.provider === 'stripe_connect') score += 30;

  // 3. Explicit org default
  if (conn.is_default) score += 20;

  // 4. Manual link is always the last-resort fallback
  if (conn.provider === 'manual_link') score -= 50;

  return score;
}

export async function resolvePaymentRail(
  supabase: SupabaseClient,
  invoice: InvoiceForPayment,
  mode: PaymentMode = 'live'
): Promise<ResolvedPaymentRail> {
  const currency = invoice.currency.trim().toUpperCase();
  const amountMinor = toMinorUnits(invoice.total_amount, currency);

  const { data, error } = await supabase
    .from('organization_payment_connections')
    .select(
      `id, organization_id, provider, mode, status, external_account_id,
       charges_enabled, payouts_enabled, public_key, secret_vault_id,
       external_checkout_url_template, bank_instructions, supported_currencies, is_default`
    )
    .eq('organization_id', invoice.organization_id)
    .eq('mode', mode)
    .eq('status', 'active');

  if (error) {
    throw new Error(`Failed to load payment connections: ${error.message}`);
  }

  const candidates = ((data ?? []) as PaymentConnectionRow[])
    .filter((conn) => isConnectionUsable(conn, currency))
    .sort((a, b) => scoreConnection(b, currency) - scoreConnection(a, currency));

  const chosen = candidates[0];

  if (!chosen) {
    return {
      rail: 'manual_link',
      connectionId: null,
      mode,
      checkoutUrl: null,
      bankInstructions: {},
      amountMinor,
      currency,
    };
  }

  if (chosen.provider === 'stripe_connect') {
    return {
      rail: 'stripe_connect',
      connectionId: chosen.id,
      mode,
      accountId: chosen.external_account_id!,
      amountMinor,
      currency,
    };
  }

  if (chosen.provider === 'paystack') {
    return {
      rail: 'paystack',
      connectionId: chosen.id,
      mode,
      publicKey: chosen.public_key!,
      secretVaultId: chosen.secret_vault_id!,
      amountMinor,
      currency,
    };
  }

  const checkoutUrl = chosen.external_checkout_url_template
    ? chosen.external_checkout_url_template
        .replaceAll('{{invoice_id}}', invoice.id)
        .replaceAll('{{invoice_number}}', invoice.invoice_number)
        .replaceAll('{{currency}}', currency)
    : null;

  return {
    rail: 'manual_link',
    connectionId: chosen.id,
    mode,
    checkoutUrl,
    bankInstructions: chosen.bank_instructions ?? {},
    amountMinor,
    currency,
  };
}