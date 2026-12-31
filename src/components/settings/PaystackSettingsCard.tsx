'use client';

import React, { useState } from 'react';
import { supabase } from '@/lib/supabaseClient'; // Adjust to your browser Supabase client export

export interface PaystackConnectionSummary {
  id?: string;
  organization_id: string;
  provider: 'paystack';
  mode: 'test' | 'live';
  status: 'pending' | 'active' | 'restricted' | 'disconnected';
  public_key: string;
  secret_vault_id?: string | null;
  webhook_secret_vault_id?: string | null;
  has_secret?: boolean;
  has_webhook_secret?: boolean;
  charges_enabled?: boolean;
  payouts_enabled?: boolean;
  supported_currencies: string[];
  is_default: boolean;
  updated_at?: string;
}

interface PaystackSettingsCardProps {
  organizationId: string;
  organizationName?: string;
  initialConnection?: Partial<PaystackConnectionSummary> | null;
  onSaved?: (connection: PaystackConnectionSummary) => void;
}

const PRESET_CURRENCIES = ['ZAR', 'USD', 'EUR', 'GBP', 'NGN', 'KES'];

function parseCurrencyInput(raw: string): string[] {
  const codes = raw
    .split(/[\s,]+/)
    .map((c) => c.trim().toUpperCase())
    .filter((c) => /^[A-Z]{3}$/.test(c));
  return codes.length > 0 ? Array.from(new Set(codes)) : ['ZAR'];
}

export function PaystackSettingsCard({
  organizationId,
  organizationName,
  initialConnection,
  onSaved,
}: PaystackSettingsCardProps) {
  const initialCurrencies =
    initialConnection?.supported_currencies &&
    initialConnection.supported_currencies.length > 0
      ? initialConnection.supported_currencies
      : ['ZAR'];

  const [mode, setMode] = useState<'test' | 'live'>(
    initialConnection?.mode === 'test' ? 'test' : 'live'
  );
  const [status, setStatus] = useState<
    'pending' | 'active' | 'restricted' | 'disconnected'
  >(initialConnection?.status ?? 'active');
  const [publicKey, setPublicKey] = useState(
    initialConnection?.public_key ?? ''
  );
  const [secretKey, setSecretKey] = useState('');
  const [webhookSecretKey, setWebhookSecretKey] = useState('');
  const [selectedCurrencies, setSelectedCurrencies] =
    useState<string[]>(initialCurrencies);
  const [customCurrencyText, setCustomCurrencyText] = useState(
    initialCurrencies.join(', ')
  );
  const [isDefault, setIsDefault] = useState(
    Boolean(initialConnection?.is_default)
  );

  const [hasSecret, setHasSecret] = useState(
    Boolean(
      initialConnection?.has_secret ?? initialConnection?.secret_vault_id
    )
  );
  const [hasWebhookSecret, setHasWebhookSecret] = useState(
    Boolean(
      initialConnection?.has_webhook_secret ??
        initialConnection?.webhook_secret_vault_id
    )
  );
  const [lastUpdated, setLastUpdated] = useState<string | null>(
    initialConnection?.updated_at ?? null
  );

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function togglePresetCurrency(code: string) {
    setSelectedCurrencies((prev) => {
      const next = prev.includes(code)
        ? prev.filter((c) => c !== code)
        : [...prev, code];
      const normalized = next.length > 0 ? next : ['ZAR'];
      setCustomCurrencyText(normalized.join(', '));
      return normalized;
    });
  }

  function handleCustomCurrencyChange(value: string) {
    setCustomCurrencyText(value);
    setSelectedCurrencies(parseCurrencyInput(value));
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    const trimmedPublic = publicKey.trim();
    if (!trimmedPublic.startsWith('pk_')) {
      setError('Public key must start with pk_test_ or pk_live_.');
      return;
    }

    const trimmedSecret = secretKey.trim();
    if (!hasSecret && !trimmedSecret) {
      setError('Secret key is required for a new Paystack connection.');
      return;
    }
    if (trimmedSecret && !trimmedSecret.startsWith('sk_')) {
      setError('Secret key must start with sk_test_ or sk_live_.');
      return;
    }

    const currencies = parseCurrencyInput(customCurrencyText);

    setSaving(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (session?.access_token) {
        headers.Authorization = `Bearer ${session.access_token}`;
      }

      const response = await fetch('/api/settings/payments/paystack', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          organization_id: organizationId,
          mode,
          status,
          public_key: trimmedPublic,
          secret_key: trimmedSecret || undefined,
          webhook_secret_key: webhookSecretKey.trim() || undefined,
          supported_currencies: currencies,
          is_default: isDefault,
        }),
      });

      const payload = (await response.json()) as {
        ok?: boolean;
        error?: string;
        connection?: PaystackConnectionSummary;
      };

      if (!response.ok || !payload.ok || !payload.connection) {
        throw new Error(payload.error || 'Failed to save Paystack settings.');
      }

      const saved = payload.connection;
      setHasSecret(Boolean(saved.has_secret ?? saved.secret_vault_id));
      setHasWebhookSecret(
        Boolean(saved.has_webhook_secret ?? saved.webhook_secret_vault_id)
      );
      setLastUpdated(saved.updated_at ?? new Date().toISOString());
      setSelectedCurrencies(saved.supported_currencies ?? currencies);
      setCustomCurrencyText((saved.supported_currencies ?? currencies).join(', '));
      setSecretKey('');
      setWebhookSecretKey('');
      setNotice(
        `Paystack (${saved.mode}) settings saved to Vault for ${
          organizationName || 'workspace'
        }.`
      );
      onSaved?.(saved);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to save Paystack settings.'
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Paystack Connection
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Store secret and webhook keys in Supabase Vault and route eligible
            invoices through Paystack.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className={`rounded-full px-2.5 py-1 font-medium ${
              hasSecret
                ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                : 'bg-amber-50 text-amber-700 ring-1 ring-amber-200'
            }`}
          >
            {hasSecret ? 'Secret in Vault' : 'No secret stored'}
          </span>
          {hasWebhookSecret && (
            <span className="rounded-full bg-slate-100 px-2.5 py-1 font-medium text-slate-700">
              Webhook secret stored
            </span>
          )}
        </div>
      </div>

      <form onSubmit={handleSubmit} className="mt-5 space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium text-slate-700">
            Environment Mode
            <select
              value={mode}
              onChange={(e) =>
                setMode(e.target.value === 'test' ? 'test' : 'live')
              }
              className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            >
              <option value="live">Live (pk_live_ / sk_live_)</option>
              <option value="test">Test (pk_test_ / sk_test_)</option>
            </select>
          </label>

          <label className="block text-sm font-medium text-slate-700">
            Connection Status
            <select
              value={status}
              onChange={(e) =>
                setStatus(
                  e.target.value as
                    | 'pending'
                    | 'active'
                    | 'restricted'
                    | 'disconnected'
                )
              }
              className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            >
              <option value="active">Active</option>
              <option value="pending">Pending</option>
              <option value="restricted">Restricted</option>
              <option value="disconnected">Disconnected</option>
            </select>
          </label>
        </div>

        <label className="block text-sm font-medium text-slate-700">
          Public Key
          <input
            type="text"
            required
            value={publicKey}
            onChange={(e) => setPublicKey(e.target.value)}
            placeholder={
              mode === 'test' ? 'pk_test_xxxxxxxxxxxx' : 'pk_live_xxxxxxxxxxxx'
            }
            autoComplete="off"
            className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
          />
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium text-slate-700">
            Secret Key {hasSecret ? '(leave blank to keep)' : '*'}
            <input
              type="password"
              value={secretKey}
              onChange={(e) => setSecretKey(e.target.value)}
              placeholder={
                hasSecret
                  ? '•••••••••••••••• (rotate key)'
                  : mode === 'test'
                    ? 'sk_test_xxxxxxxxxxxx'
                    : 'sk_live_xxxxxxxxxxxx'
              }
              autoComplete="new-password"
              className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </label>

          <label className="block text-sm font-medium text-slate-700">
            Webhook Signing Secret (optional)
            <input
              type="password"
              value={webhookSecretKey}
              onChange={(e) => setWebhookSecretKey(e.target.value)}
              placeholder={
                hasWebhookSecret
                  ? '•••••••••••••••• (rotate secret)'
                  : 'Optional override secret'
              }
              autoComplete="new-password"
              className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </label>
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-slate-700">
              Supported Currencies
            </span>
            <div className="flex flex-wrap gap-1.5">
              {PRESET_CURRENCIES.map((code) => {
                const active = selectedCurrencies.includes(code);
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() => togglePresetCurrency(code)}
                    className={`rounded-md px-2 py-0.5 text-xs font-medium transition ${
                      active
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {code}
                  </button>
                );
              })}
            </div>
          </div>

          <input
            type="text"
            value={customCurrencyText}
            onChange={(e) => handleCustomCurrencyChange(e.target.value)}
            placeholder="ZAR, USD, EUR"
            className="block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm uppercase text-slate-900 focus:border-slate-900 focus:outline-none"
          />
        </div>

        <label className="flex items-center gap-2.5 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={isDefault}
            onChange={(e) => setIsDefault(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900"
          />
          Use Paystack as the default rail for {mode} invoices in this workspace
        </label>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700"
          >
            {error}
          </div>
        )}

        {notice && (
          <div
            role="status"
            className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800"
          >
            {notice}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <span className="text-xs text-slate-500">
            {lastUpdated
              ? `Last updated: ${new Date(lastUpdated).toLocaleString()}`
              : 'Keys are encrypted in Supabase Vault; never exposed to the browser.'}
          </span>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center justify-center rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {saving ? 'Saving to Vault…' : 'Save Paystack Settings'}
          </button>
        </div>
      </form>
    </section>
  );
}