'use client';

import React, { useState } from 'react';
import { supabase } from '@/lib/supabaseClient'; // Adjust to your browser Supabase client export

export interface ManualBankInstructions {
  bank_name?: string;
  account_holder?: string;
  account_number?: string;
  branch_code?: string;
  swift_code?: string;
  reference_note?: string;
}

export interface ManualLinkConnectionSummary {
  id?: string;
  organization_id: string;
  provider: 'manual_link';
  mode: 'test' | 'live';
  status: 'active' | 'disconnected';
  external_checkout_url_template?: string | null;
  bank_instructions?: ManualBankInstructions | null;
  supported_currencies: string[];
  is_default: boolean;
  updated_at?: string;
}

interface ManualBankSettingsCardProps {
  organizationId: string;
  organizationName?: string;
  initialConnection?: Partial<ManualLinkConnectionSummary> | null;
  onSaved?: (connection: ManualLinkConnectionSummary) => void;
}

const PRESET_CURRENCIES = ['ZAR', 'USD', 'EUR', 'GBP', 'NGN', 'KES'];

function parseOptionalCurrencyInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\s,]+/)
        .map((c) => c.trim().toUpperCase())
        .filter((c) => /^[A-Z]{3}$/.test(c))
    )
  );
}

export function ManualBankSettingsCard({
  organizationId,
  organizationName,
  initialConnection,
  onSaved,
}: ManualBankSettingsCardProps) {
  const initialBank = initialConnection?.bank_instructions ?? {};
  const initialCurrencies = initialConnection?.supported_currencies ?? [];

  const [status, setStatus] = useState<'active' | 'disconnected'>(
    initialConnection?.status === 'disconnected' ? 'disconnected' : 'active'
  );
  const [bankName, setBankName] = useState(initialBank.bank_name ?? '');
  const [accountHolder, setAccountHolder] = useState(
    initialBank.account_holder ?? ''
  );
  const [accountNumber, setAccountNumber] = useState(
    initialBank.account_number ?? ''
  );
  const [branchCode, setBranchCode] = useState(initialBank.branch_code ?? '');
  const [swiftCode, setSwiftCode] = useState(initialBank.swift_code ?? '');
  const [referenceNote, setReferenceNote] = useState(
    initialBank.reference_note ?? 'Use invoice number as payment reference'
  );
  const [checkoutUrlTemplate, setCheckoutUrlTemplate] = useState(
    initialConnection?.external_checkout_url_template ?? ''
  );
  const [selectedCurrencies, setSelectedCurrencies] =
    useState<string[]>(initialCurrencies);
  const [customCurrencyText, setCustomCurrencyText] = useState(
    initialCurrencies.join(', ')
  );
  const [isDefault, setIsDefault] = useState(
    Boolean(initialConnection?.is_default)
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
      setCustomCurrencyText(next.join(', '));
      return next;
    });
  }

  function handleCustomCurrencyChange(value: string) {
    setCustomCurrencyText(value);
    setSelectedCurrencies(parseOptionalCurrencyInput(value));
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    const bankInstructions: ManualBankInstructions = {
      bank_name: bankName.trim() || undefined,
      account_holder: accountHolder.trim() || undefined,
      account_number: accountNumber.trim() || undefined,
      branch_code: branchCode.trim() || undefined,
      swift_code: swiftCode.trim() || undefined,
      reference_note: referenceNote.trim() || undefined,
    };

    const hasAnyInstruction = Object.values(bankInstructions).some(Boolean);
    const trimmedUrl = checkoutUrlTemplate.trim();

    if (status === 'active' && !hasAnyInstruction && !trimmedUrl) {
      setError(
        'Enter at least one bank/EFT detail or an external payment link before enabling this rail.'
      );
      return;
    }

    const currencies = parseOptionalCurrencyInput(customCurrencyText);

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

      const response = await fetch('/api/settings/payments/manual', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          organization_id: organizationId,
          mode: 'live',
          status,
          external_checkout_url_template: trimmedUrl || null,
          bank_instructions: bankInstructions,
          supported_currencies: currencies,
          is_default: isDefault,
        }),
      });

      const payload = (await response.json()) as {
        ok?: boolean;
        error?: string;
        connection?: ManualLinkConnectionSummary;
      };

      if (!response.ok || !payload.ok || !payload.connection) {
        throw new Error(
          payload.error || 'Failed to save manual bank / EFT settings.'
        );
      }

      const saved = payload.connection;
      setLastUpdated(saved.updated_at ?? new Date().toISOString());
      setSelectedCurrencies(saved.supported_currencies ?? currencies);
      setCustomCurrencyText(
        (saved.supported_currencies ?? currencies).join(', ')
      );
      setNotice(
        `Manual Bank / EFT instructions saved for ${
          organizationName || 'workspace'
        }.`
      );
      onSaved?.(saved);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to save manual bank / EFT settings.'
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
            Manual Bank / EFT Instructions
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Show non-secret bank transfer details or an external payment link on
            the hosted invoice portal.
          </p>
        </div>
        <span
          className={`rounded-full px-2.5 py-1 text-xs font-medium ${
            status === 'active'
              ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
              : 'bg-slate-100 text-slate-600 ring-1 ring-slate-200'
          }`}
        >
          {status === 'active' ? 'Enabled' : 'Disabled'}
        </span>
      </div>

      <form onSubmit={handleSubmit} className="mt-5 space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium text-slate-700">
            Rail Status
            <select
              value={status}
              onChange={(e) =>
                setStatus(
                  e.target.value === 'disconnected' ? 'disconnected' : 'active'
                )
              }
              className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            >
              <option value="active">Active (show on portal)</option>
              <option value="disconnected">Disabled</option>
            </select>
          </label>

          <label className="block text-sm font-medium text-slate-700">
            Bank Name
            <input
              type="text"
              value={bankName}
              onChange={(e) => setBankName(e.target.value)}
              placeholder="e.g. FNB / Standard Bank"
              className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </label>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium text-slate-700">
            Account Holder
            <input
              type="text"
              value={accountHolder}
              onChange={(e) => setAccountHolder(e.target.value)}
              placeholder={organizationName || 'Business legal name'}
              className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </label>

          <label className="block text-sm font-medium text-slate-700">
            Account Number / IBAN
            <input
              type="text"
              value={accountNumber}
              onChange={(e) => setAccountNumber(e.target.value)}
              placeholder="62000000000"
              className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </label>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium text-slate-700">
            Branch Code
            <input
              type="text"
              value={branchCode}
              onChange={(e) => setBranchCode(e.target.value)}
              placeholder="250655"
              className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </label>

          <label className="block text-sm font-medium text-slate-700">
            SWIFT / BIC (optional, for international)
            <input
              type="text"
              value={swiftCode}
              onChange={(e) => setSwiftCode(e.target.value)}
              placeholder="FIRNZAJJ"
              className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm uppercase text-slate-900 focus:border-slate-900 focus:outline-none"
            />
          </label>
        </div>

        <label className="block text-sm font-medium text-slate-700">
          Reference Note
          <input
            type="text"
            value={referenceNote}
            onChange={(e) => setReferenceNote(e.target.value)}
            placeholder="Use invoice number as payment reference"
            className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
          />
        </label>

        <label className="block text-sm font-medium text-slate-700">
          External Payment Link Template (optional)
          <input
            type="url"
            value={checkoutUrlTemplate}
            onChange={(e) => setCheckoutUrlTemplate(e.target.value)}
            placeholder="https://pay.example.com/{{invoice_number}}?currency={{currency}}"
            className="mt-1.5 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 focus:border-slate-900 focus:outline-none"
          />
          <span className="mt-1 block text-xs font-normal text-slate-500">
            Supports <code>{'{{invoice_id}}'}</code>,{' '}
            <code>{'{{invoice_number}}'}</code>, and{' '}
            <code>{'{{currency}}'}</code>.
          </span>
        </label>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-slate-700">
              Supported Currencies (leave blank for all)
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
            placeholder="Blank = all currencies (recommended fallback)"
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
          Mark as preferred fallback rail for manual/EFT settlement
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
              : 'Stored as a manual_link row in organization_payment_connections.'}
          </span>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center justify-center rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {saving ? 'Saving…' : 'Save Manual Rail Settings'}
          </button>
        </div>
      </form>
    </section>
  );
}