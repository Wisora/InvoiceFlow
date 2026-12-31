import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import type { PaymentProvider } from '@/lib/payments/resolvePaymentRail';

export async function getOrgPaymentSecret(params: {
  organizationId: string;
  secretVaultId: string | null | undefined;
  provider?: PaymentProvider;
}): Promise<string | null> {
  const { organizationId, secretVaultId, provider = 'paystack' } = params;
  if (!organizationId || !secretVaultId) return null;

  const supabaseAdmin = getSupabaseAdmin();
  const { data, error } = await supabaseAdmin.rpc(
    'get_payment_connection_secret',
    {
      p_organization_id: organizationId,
      p_secret_id: secretVaultId,
      p_provider: provider,
    }
  );

  if (error) {
    throw new Error(`Vault secret lookup failed: ${error.message}`);
  }

  return typeof data === 'string' && data.trim().length > 0 ? data.trim() : null;
}

export async function resolvePaystackSecretKey(params: {
  organizationId: string;
  secretVaultId?: string | null;
}): Promise<string | null> {
  const orgSecret = await getOrgPaymentSecret({
    organizationId: params.organizationId,
    secretVaultId: params.secretVaultId,
    provider: 'paystack',
  });

  if (orgSecret) return orgSecret;

  const fallback = process.env.PAYSTACK_SECRET_KEY?.trim();
  if (!fallback || fallback.includes('your_paystack_secret_key')) {
    return null;
  }
  return fallback;
}