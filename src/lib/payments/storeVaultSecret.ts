import { getSupabaseAdmin } from '@/lib/supabaseAdmin';

export interface StoreVaultSecretParams {
  organizationId: string;
  provider: 'paystack';
  mode: 'test' | 'live';
  slot: 'secret_key' | 'webhook_secret';
  secretValue: string;
  existingSecretId?: string | null;
}

export async function storePaymentVaultSecret(
  params: StoreVaultSecretParams
): Promise<string> {
  const trimmed = params.secretValue.trim();
  if (!trimmed) {
    throw new Error('Secret value cannot be empty.');
  }

  const supabaseAdmin = getSupabaseAdmin();
  const secretName = `invoiceflow_${params.organizationId}_${params.provider}_${params.mode}_${params.slot}`;
  const description = `InvoiceFlow ${params.provider} (${params.mode}) ${params.slot}`;

  const { data, error } = await supabaseAdmin.rpc(
    'upsert_payment_connection_vault_secret',
    {
      p_secret: trimmed,
      p_name: secretName,
      p_description: description,
      p_existing_secret_id: params.existingSecretId ?? null,
    }
  );

  if (error) {
    throw new Error(`Failed to store secret in Vault: ${error.message}`);
  }

  if (typeof data !== 'string' || !data) {
    throw new Error('Vault RPC did not return a secret UUID.');
  }

  return data;
}