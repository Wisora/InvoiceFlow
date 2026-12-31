'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import {
  AlertCircle,
  AlertTriangle,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  FileSpreadsheet,
  Flag,
  Globe,
  History,
  Loader2,
  LogOut,
  Mail,
  MessageCircle,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  TrendingUp,
  UserPlus,
  Users,
  Wallet,
  XCircle,
} from 'lucide-react';
import { isSupabaseConfigured, supabase } from '@/lib/supabaseClient';
import {
  buildWhatsAppChaseUrl,
  computeClientReliability,
  formatCurrency,
  formatDate,
  getDaysOverdue,
  getEffectiveInvoiceStatus,
  getTodayIsoDate,
} from '@/lib/formatters';
import {
  getReminderLogClearedAt,
  setReminderLogClearedAt,
} from '@/lib/reminderLogClearStorage';
import {
  PAYSTACK_PLANS,
  type BillingInterval,
  type PlanTier,
} from '@/lib/paystack-plans';
import type {
  Client,
  Invoice,
  InvoiceStatus,
  Organization,
  ReliabilityLabel,
  ReminderLog,
} from '@/lib/types';
import CreateInvoiceModal from '@/components/CreateInvoiceModal';
import CsvImportModal from '@/components/CsvImportModal';
import { PricingSection } from '@/components/PricingSection';
import {
  PaystackSettingsCard,
  type PaystackConnectionSummary,
} from '@/components/settings/PaystackSettingsCard';

type WorkspaceTab = 'invoices' | 'clients' | 'logs' | 'payments' | 'billing';
type InvoiceFilter = 'all' | 'overdue' | 'sent' | 'draft' | 'paid' | 'disputed';

const SUPPORTED_CLIENT_LOCALES = [
  { code: 'en', label: 'English (EN)' },
  { code: 'af', label: 'Afrikaans (AF)' },
  { code: 'fr', label: 'French (FR)' },
  { code: 'de', label: 'German (DE)' },
  { code: 'es', label: 'Spanish (ES)' },
  { code: 'pt', label: 'Portuguese (PT)' },
] as const;

interface ToastState {
  id: number;
  type: 'success' | 'error';
  message: string;
}

type OrganizationWithBilling = Organization & {
  plan_tier?: PlanTier | null;
  subscription_status?: string | null;
  billing_interval?: BillingInterval | null;
  paystack_customer_code?: string | null;
  paystack_subscription_code?: string | null;
};

type ClientWithLocale = Client & {
  preferred_locale?: string | null;
};

type ReminderLogWithDigest = ReminderLog & {
  channel?: string | null;
  currency?: string | null;
  digest_key?: string | null;
  digest_invoice_count?: number | null;
};

function addToCurrencyMap(
  map: Map<string, number>,
  currency: string | null | undefined,
  amount: number,
  fallbackCurrency: string
) {
  const code = (currency || fallbackCurrency || 'ZAR').toUpperCase();
  map.set(code, (map.get(code) ?? 0) + amount);
}

function formatTotalsByCurrency(
  totals: Map<string, number>,
  fallbackCurrency: string
): { primary: string; secondary: string[] } {
  const safeFallback = (fallbackCurrency || 'ZAR').toUpperCase();
  const entries = Array.from(totals.entries()).filter(
    ([, amt]) => Math.abs(amt) > 0
  );

  if (entries.length === 0) {
    return { primary: formatCurrency(0, safeFallback), secondary: [] };
  }

  entries.sort((a, b) => {
    if (a[0] === safeFallback) return -1;
    if (b[0] === safeFallback) return 1;
    return b[1] - a[1];
  });

  const [primaryCode, primaryAmt] = entries[0];
  const secondary = entries
    .slice(1)
    .map(([code, amt]) => formatCurrency(amt, code));

  return {
    primary: formatCurrency(primaryAmt, primaryCode),
    secondary,
  };
}

function resolveInvoiceRailBadge(
  currency: string | null | undefined,
  connections: PaystackConnectionSummary[],
  fallbackCurrency: string
): {
  label: string;
  tone: 'ready' | 'fallback' | 'missing';
  detail: string;
} {
  const code = (currency || fallbackCurrency || 'ZAR').toUpperCase();
  const activePaystack = connections.find(
    (c) =>
      c.provider === 'paystack' &&
      c.status === 'active' &&
      (c.supported_currencies ?? []).map((x) => x.toUpperCase()).includes(code)
  );

  if (activePaystack) {
    return {
      label: `Paystack (${activePaystack.mode})`,
      tone: 'ready',
      detail: `Active Paystack ${activePaystack.mode} rail supports ${code}`,
    };
  }

  if (code === 'EUR' || code === 'USD' || code === 'GBP') {
    return {
      label: 'Stripe / Intl',
      tone: 'fallback',
      detail: `No active Paystack connection for ${code}; verify Stripe Connect or manual link`,
    };
  }

  return {
    label: 'Unrouted',
    tone: 'missing',
    detail: `No active payment rail configured for ${code}`,
  };
}

function DashboardContent() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [loading, setLoading] = useState(true);
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [userEmail, setUserEmail] = useState<string>('');
  const [organization, setOrganization] =
    useState<OrganizationWithBilling | null>(null);
  const [clients, setClients] = useState<ClientWithLocale[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [reminderLogs, setReminderLogs] = useState<ReminderLogWithDigest[]>([]);
  const [paymentConnections, setPaymentConnections] = useState<
    PaystackConnectionSummary[]
  >([]);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('invoices');
  const [statusFilter, setStatusFilter] = useState<InvoiceFilter>('all');
  const [currencyFilter, setCurrencyFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  // Tracks checkout verification & active confirmation banner states
  const [verifyingCheckout, setVerifyingCheckout] = useState(false);
  const [showConfirmedBanner, setShowConfirmedBanner] = useState(false);

  // Client-side localStorage clear state for Reminder Log view (never deletes DB rows)
  const [clearedAt, setClearedAt] = useState<string | null>(null);
  const [showClearedLogs, setShowClearedLogs] = useState(false);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showCsvModal, setShowCsvModal] = useState(false);

  // Add client inline panel on Clients tab
  const [showAddClientForm, setShowAddClientForm] = useState(false);
  const [newClientName, setNewClientName] = useState('');
  const [newClientCompany, setNewClientCompany] = useState('');
  const [newClientEmail, setNewClientEmail] = useState('');
  const [newClientPhone, setNewClientPhone] = useState('');
  const [newClientLocale, setNewClientLocale] = useState<string>('en');
  const [savingClient, setSavingClient] = useState(false);

  // Per-row action loading states
  const [remindingId, setRemindingId] = useState<string | null>(null);
  const [markingPaidId, setMarkingPaidId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [runningCron, setRunningCron] = useState(false);

  const [toast, setToast] = useState<ToastState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const baseCurrency = organization?.default_currency || 'ZAR';

  const pushToast = useCallback((type: 'success' | 'error', message: string) => {
    const id = Date.now();
    setToast({ id, type, message });
    setTimeout(() => {
      setToast((prev) => (prev?.id === id ? null : prev));
    }, 5000);
  }, []);

  const loadWorkspaceData =
    useCallback(async (): Promise<OrganizationWithBilling | null> => {
      if (!isSupabaseConfigured) {
        setLoadError(
          'Supabase environment variables are not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to connect your workspace.'
        );
        setLoading(false);
        return null;
      }

      setLoadError(null);

      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const user = sessionData.session?.user;
        if (!user) {
          router.replace('/login');
          return null;
        }

        setUserEmail(user.email ?? '');

        let { data: org, error: orgErr } = await supabase
          .from('organizations')
          .select('*')
          .eq('owner_id', user.id)
          .limit(1)
          .maybeSingle();

        if (orgErr) throw orgErr;

        if (!org) {
          const metaName =
            (user.user_metadata?.organization_name as string | undefined) ||
            `${(user.email || 'Acme').split('@')[0]} Holdings`;
          const { data: createdOrg, error: createOrgErr } = await supabase
            .from('organizations')
            .insert({
              owner_id: user.id,
              name: metaName,
              contact_email: user.email ?? null,
              default_currency: 'ZAR',
            })
            .select('*')
            .single();

          if (createOrgErr) throw createOrgErr;
          org = createdOrg;
        }

        const typedOrg = org as OrganizationWithBilling;
        setOrganization(typedOrg);
        setClearedAt(getReminderLogClearedAt(typedOrg.id));

        const [clientsRes, invoicesRes, logsRes, connsRes] = await Promise.all([
          supabase
            .from('clients')
            .select('*')
            .eq('organization_id', typedOrg.id)
            .order('created_at', { ascending: false }),
          supabase
            .from('invoices')
            .select('*, client:clients(*)')
            .eq('organization_id', typedOrg.id)
            .order('due_date', { ascending: true }),
          supabase
            .from('reminder_logs')
            .select('*, invoice:invoices(invoice_number)')
            .eq('organization_id', typedOrg.id)
            .order('sent_at', { ascending: false })
            .limit(100),
          supabase
            .from('organization_payment_connections')
            .select(
              'id, organization_id, provider, mode, status, public_key, secret_vault_id, webhook_secret_vault_id, charges_enabled, payouts_enabled, supported_currencies, is_default, updated_at'
            )
            .eq('organization_id', typedOrg.id),
        ]);

        if (clientsRes.error) throw clientsRes.error;
        if (invoicesRes.error) throw invoicesRes.error;
        if (logsRes.error) throw logsRes.error;

        setClients((clientsRes.data ?? []) as ClientWithLocale[]);
        setInvoices((invoicesRes.data ?? []) as Invoice[]);
        setReminderLogs((logsRes.data ?? []) as ReminderLogWithDigest[]);
        setPaymentConnections(
          connsRes.error
            ? []
            : ((connsRes.data ?? []) as PaystackConnectionSummary[])
        );

        return typedOrg;
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Failed to load dashboard data.';
        setLoadError(msg);
        return null;
      } finally {
        setLoading(false);
      }
    }, [router]);

  const clearBillingQueryParams = useCallback(() => {
    router.replace('/dashboard?tab=billing', { scroll: false });
  }, [router]);

  const verifyCheckoutReference = useCallback(
    async (
      reference?: string | null,
      orgId?: string | null
    ): Promise<boolean> => {
      const trimmedRef = reference?.trim();
      if (!trimmedRef) return false;

      try {
        const { data: sessionData } = await supabase.auth.getSession();
        const token = sessionData.session?.access_token;

        const res = await fetch('/api/paystack/verify', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            reference: trimmedRef,
            organizationId: orgId ?? organization?.id ?? undefined,
          }),
        });

        if (!res.ok) return false;
        const data = (await res.json()) as {
          active?: boolean;
          verified?: boolean;
        };
        return Boolean(data.active || data.verified);
      } catch {
        return false;
      }
    },
    [organization?.id]
  );

  const handleRefreshSubscriptionStatus = useCallback(async () => {
    setRefreshingStatus(true);
    try {
      const refParam =
        searchParams.get('reference') || searchParams.get('trxref') || null;
      await verifyCheckoutReference(refParam, organization?.id);
      const latestOrg = await loadWorkspaceData();
      if (latestOrg?.subscription_status === 'active' && latestOrg?.plan_tier) {
        setVerifyingCheckout(false);
        setShowConfirmedBanner(true);
        clearBillingQueryParams();
      }
    } finally {
      setRefreshingStatus(false);
    }
  }, [
    searchParams,
    verifyCheckoutReference,
    organization?.id,
    loadWorkspaceData,
    clearBillingQueryParams,
  ]);

  useEffect(() => {
    loadWorkspaceData();
  }, [loadWorkspaceData]);

  useEffect(() => {
    const tabParam = searchParams.get('tab');
    const statusParam = searchParams.get('status');
    const refParam =
      searchParams.get('reference') || searchParams.get('trxref') || null;

    if (
      tabParam === 'billing' ||
      tabParam === 'payments' ||
      tabParam === 'clients' ||
      tabParam === 'logs' ||
      tabParam === 'invoices'
    ) {
      setActiveTab(tabParam);
    }

    if (statusParam === 'verifying') {
      setActiveTab('billing');
      setVerifyingCheckout(true);

      (async () => {
        if (refParam) {
          await verifyCheckoutReference(refParam);
        }
        const latestOrg = await loadWorkspaceData();
        if (latestOrg?.subscription_status === 'active' && latestOrg?.plan_tier) {
          setVerifyingCheckout(false);
          setShowConfirmedBanner(true);
          clearBillingQueryParams();
        }
      })();
    }
  }, [
    searchParams,
    verifyCheckoutReference,
    loadWorkspaceData,
    clearBillingQueryParams,
  ]);

  useEffect(() => {
    if (!verifyingCheckout) return;

    let attempts = 0;
    const maxAttempts = 5;
    const refParam =
      searchParams.get('reference') || searchParams.get('trxref') || null;

    const timer = setInterval(async () => {
      attempts += 1;
      if (refParam) {
        await verifyCheckoutReference(refParam, organization?.id);
      }
      const latestOrg = await loadWorkspaceData();

      if (latestOrg?.subscription_status === 'active' && latestOrg?.plan_tier) {
        setVerifyingCheckout(false);
        setShowConfirmedBanner(true);
        clearBillingQueryParams();
        clearInterval(timer);
        return;
      }

      if (attempts >= maxAttempts) {
        clearInterval(timer);
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [
    verifyingCheckout,
    searchParams,
    verifyCheckoutReference,
    organization?.id,
    loadWorkspaceData,
    clearBillingQueryParams,
  ]);

  const activePlan = useMemo(() => {
    const tier = organization?.plan_tier;
    if (!tier) return null;
    return (
      PAYSTACK_PLANS.find(
        (p) =>
          p.tier === tier &&
          p.interval === (organization?.billing_interval || 'monthly')
      ) ??
      PAYSTACK_PLANS.find((p) => p.tier === tier) ??
      null
    );
  }, [organization?.plan_tier, organization?.billing_interval]);

  const clientReliabilityMap = useMemo(() => {
    const grouped = new Map<string, Invoice[]>();
    for (const inv of invoices) {
      const list = grouped.get(inv.client_id) ?? [];
      list.push(inv);
      grouped.set(inv.client_id, list);
    }

    const labels = new Map<string, ReliabilityLabel>();
    for (const c of clients) {
      const history = grouped.get(c.id) ?? [];
      labels.set(
        c.id,
        history.length > 0
          ? computeClientReliability(history)
          : c.reliability_label
      );
    }
    return labels;
  }, [clients, invoices]);

  const availableCurrencies = useMemo(() => {
    const set = new Set<string>([baseCurrency.toUpperCase()]);
    for (const inv of invoices) {
      if (inv.currency) set.add(inv.currency.toUpperCase());
    }
    return Array.from(set).sort();
  }, [invoices, baseCurrency]);

  const activeRailSummary = useMemo(() => {
    const activePaystack = paymentConnections.filter(
      (c) => c.provider === 'paystack' && c.status === 'active'
    );
    const coveredCurrencies = new Set<string>();
    for (const conn of activePaystack) {
      for (const cur of conn.supported_currencies ?? []) {
        coveredCurrencies.add(cur.toUpperCase());
      }
    }
    return {
      activeCount: activePaystack.length,
      coveredCurrencies: Array.from(coveredCurrencies),
    };
  }, [paymentConnections]);

  const kpis = useMemo(() => {
    const now = new Date();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();
    const todayIso = getTodayIsoDate();
    const forecastCutoff = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + 14
    );
    const forecastCutoffIso = `${forecastCutoff.getFullYear()}-${String(
      forecastCutoff.getMonth() + 1
    ).padStart(2, '0')}-${String(forecastCutoff.getDate()).padStart(2, '0')}`;

    const outstandingByCurrency = new Map<string, number>();
    const overdueByCurrency = new Map<string, number>();
    const collectedByCurrency = new Map<string, number>();
    const forecastByCurrency = new Map<string, number>();

    let outstandingCount = 0;
    let activeInvoiceCount = 0;
    let overdueCount = 0;
    let collectedCount = 0;
    let forecastCount = 0;

    for (const inv of invoices) {
      const amt = Number(inv.amount) || 0;
      const effectiveStatus = getEffectiveInvoiceStatus(inv);

      if (
        effectiveStatus === 'draft' ||
        effectiveStatus === 'sent' ||
        effectiveStatus === 'overdue'
      ) {
        activeInvoiceCount += 1;
      }

      if (effectiveStatus === 'sent' || effectiveStatus === 'overdue') {
        addToCurrencyMap(outstandingByCurrency, inv.currency, amt, baseCurrency);
        outstandingCount += 1;

        if (effectiveStatus === 'overdue') {
          addToCurrencyMap(overdueByCurrency, inv.currency, amt, baseCurrency);
          overdueCount += 1;
        }

        const hasDispute = Boolean(
          inv.dispute_note && inv.dispute_note.trim().length > 0
        );
        if (!hasDispute) {
          const expectedDate = inv.promised_pay_date || inv.due_date;
          if (expectedDate <= forecastCutoffIso && expectedDate >= todayIso) {
            addToCurrencyMap(forecastByCurrency, inv.currency, amt, baseCurrency);
            forecastCount += 1;
          } else if (!inv.promised_pay_date && inv.due_date < todayIso) {
            addToCurrencyMap(
              forecastByCurrency,
              inv.currency,
              amt * 0.5,
              baseCurrency
            );
            forecastCount += 1;
          }
        }
      }

      if (effectiveStatus === 'paid' && inv.paid_at) {
        const paidDate = new Date(inv.paid_at);
        if (
          paidDate.getMonth() === currentMonth &&
          paidDate.getFullYear() === currentYear
        ) {
          addToCurrencyMap(collectedByCurrency, inv.currency, amt, baseCurrency);
          collectedCount += 1;
        }
      }
    }

    return {
      outstanding: formatTotalsByCurrency(outstandingByCurrency, baseCurrency),
      outstandingCount,
      activeInvoiceCount,
      overdue: formatTotalsByCurrency(overdueByCurrency, baseCurrency),
      overdueCount,
      collected: formatTotalsByCurrency(collectedByCurrency, baseCurrency),
      collectedCount,
      forecast: formatTotalsByCurrency(forecastByCurrency, baseCurrency),
      forecastCount,
    };
  }, [invoices, baseCurrency]);

  const filteredInvoices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    return invoices.filter((inv) => {
      const effectiveStatus = getEffectiveInvoiceStatus(inv);
      const hasDispute = Boolean(
        inv.dispute_note && inv.dispute_note.trim().length > 0
      );
      const invCurrency = (inv.currency || baseCurrency).toUpperCase();

      if (currencyFilter !== 'ALL' && invCurrency !== currencyFilter) {
        return false;
      }

      if (statusFilter === 'disputed' && !hasDispute) return false;
      if (
        statusFilter !== 'all' &&
        statusFilter !== 'disputed' &&
        effectiveStatus !== statusFilter
      ) {
        return false;
      }

      if (!q) return true;
      const hay = [
        inv.invoice_number,
        inv.description,
        invCurrency,
        inv.client?.name ?? '',
        inv.client?.company ?? '',
        inv.client?.email ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [invoices, searchQuery, statusFilter, currencyFilter, baseCurrency]);

  const visibleReminderLogs = useMemo(() => {
    if (showClearedLogs || !clearedAt) return reminderLogs;
    const cutoffMs = new Date(clearedAt).getTime();
    if (Number.isNaN(cutoffMs)) return reminderLogs;
    return reminderLogs.filter(
      (log) => new Date(log.sent_at).getTime() > cutoffMs
    );
  }, [reminderLogs, clearedAt, showClearedLogs]);

  function handleOpenCreateInvoice() {
    if (
      activePlan?.limits.maxActiveInvoices !== null &&
      activePlan?.limits.maxActiveInvoices !== undefined &&
      kpis.activeInvoiceCount >= activePlan.limits.maxActiveInvoices
    ) {
      pushToast(
        'error',
        `Your ${activePlan.name} plan allows up to ${activePlan.limits.maxActiveInvoices} active invoices (${kpis.activeInvoiceCount} currently active). Upgrade in Billing & Plans for higher capacity.`
      );
      setActiveTab('billing');
      return;
    }
    setShowCreateModal(true);
  }

  function handleOpenCsvImport() {
    if (activePlan && !activePlan.limits.csvImport) {
      pushToast(
        'error',
        `Bulk CSV imports are available on Growth and Scale plans. Upgrade from ${activePlan.name} in Billing & Plans.`
      );
      setActiveTab('billing');
      return;
    }
    setShowCsvModal(true);
  }

  function handleClearReminderLog() {
    if (!organization) return;
    const nowIso = new Date().toISOString();
    setReminderLogClearedAt(organization.id, nowIso);
    setClearedAt(nowIso);
    setShowClearedLogs(false);
    pushToast(
      'success',
      'Reminder log view cleared. Audit history remains saved in Supabase.'
    );
  }

  function handleRestoreReminderLog() {
    if (!organization) return;
    setReminderLogClearedAt(organization.id, null);
    setClearedAt(null);
    setShowClearedLogs(false);
    pushToast('success', 'Reminder log clear filter reset.');
  }

  async function handleSignOut() {
    await supabase.auth.signOut();
    router.replace('/login');
  }

  async function handleSendManualReminder(invoice: Invoice) {
    setRemindingId(invoice.id);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) {
        router.replace('/login');
        return;
      }

      const clientLocale =
        (invoice.client as ClientWithLocale | undefined)?.preferred_locale ||
        'en';

      const res = await fetch('/api/invoices/remind', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          invoiceId: invoice.id,
          locale: clientLocale,
        }),
      });

      const payload = (await res.json()) as {
        ok?: boolean;
        error?: string;
        sentAt?: string;
        status?: InvoiceStatus;
      };

      if (!res.ok) {
        pushToast('error', payload.error || 'Failed to send reminder email.');
        return;
      }

      pushToast(
        'success',
        `Reminder email (${clientLocale.toUpperCase()}) dispatched to ${invoice.client?.email ?? 'client'} for ${invoice.invoice_number}.`
      );
      await loadWorkspaceData();
    } catch (err) {
      pushToast(
        'error',
        err instanceof Error ? err.message : 'Network error sending reminder.'
      );
    } finally {
      setRemindingId(null);
    }
  }

  async function handleRunChaserSweep() {
    setRunningCron(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (!token) {
        router.replace('/login');
        return;
      }

      const res = await fetch('/api/cron/chaser', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      const data = (await res.json()) as {
        ok?: boolean;
        sent?: number;
        skipped_disputed?: number;
        skipped_promised?: number;
        error?: string;
      };

      if (!res.ok) {
        pushToast('error', data.error || 'Automated chaser sweep failed.');
        return;
      }

      pushToast(
        'success',
        `Chaser sweep complete: ${data.sent ?? 0} sent · ${data.skipped_promised ?? 0} promised paused · ${data.skipped_disputed ?? 0} disputed skipped.`
      );
      await loadWorkspaceData();
    } catch (err) {
      pushToast(
        'error',
        err instanceof Error ? err.message : 'Failed to run chaser sweep.'
      );
    } finally {
      setRunningCron(false);
    }
  }

  async function handleMarkPaid(invoice: Invoice) {
    setMarkingPaidId(invoice.id);
    try {
      const nowIso = new Date().toISOString();
      const { error } = await supabase
        .from('invoices')
        .update({
          status: 'paid',
          paid_at: nowIso,
          promised_pay_date: null,
        })
        .eq('id', invoice.id);

      if (error) throw error;

      pushToast('success', `Invoice ${invoice.invoice_number} marked as paid.`);
      await loadWorkspaceData();
    } catch (err) {
      pushToast(
        'error',
        err instanceof Error ? err.message : 'Failed to update invoice status.'
      );
    } finally {
      setMarkingPaidId(null);
    }
  }

  async function handleAddClient(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!organization) return;

    if (!newClientName.trim() || !newClientEmail.trim()) {
      pushToast('error', 'Client name and email are required.');
      return;
    }

    setSavingClient(true);
    try {
      const { error } = await supabase.from('clients').insert({
        organization_id: organization.id,
        name: newClientName.trim(),
        company: newClientCompany.trim() || null,
        email: newClientEmail.trim(),
        phone: newClientPhone.trim() || null,
        preferred_locale: newClientLocale,
        reliability_label: 'On-Time',
      });

      if (error) throw error;

      setNewClientName('');
      setNewClientCompany('');
      setNewClientEmail('');
      setNewClientPhone('');
      setNewClientLocale('en');
      setShowAddClientForm(false);
      pushToast('success', 'Client added to directory.');
      await loadWorkspaceData();
    } catch (err) {
      pushToast(
        'error',
        err instanceof Error ? err.message : 'Failed to add client.'
      );
    } finally {
      setSavingClient(false);
    }
  }

  async function handleUpdateClientLocale(clientId: string, locale: string) {
    try {
      const { error } = await supabase
        .from('clients')
        .update({ preferred_locale: locale })
        .eq('id', clientId);

      if (error) throw error;

      setClients((prev) =>
        prev.map((c) =>
          c.id === clientId ? { ...c, preferred_locale: locale } : c
        )
      );
      pushToast('success', `Client language set to ${locale.toUpperCase()}.`);
    } catch (err) {
      pushToast(
        'error',
        err instanceof Error ? err.message : 'Failed to update client language.'
      );
    }
  }

  function handleCopyPayLink(invoiceId: string) {
    const url = `${window.location.origin}/pay/${invoiceId}`;
    navigator.clipboard.writeText(url);
    setCopiedId(invoiceId);
    setTimeout(
      () => setCopiedId((prev) => (prev === invoiceId ? null : prev)),
      2000
    );
  }

  const isSubscriptionActive =
    organization?.subscription_status === 'active' &&
    Boolean(organization?.plan_tier);

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-slate-950/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-8 px-6 py-3.5">
          <Link
            href="/dashboard"
            className="flex items-center gap-2.5 text-lg font-bold tracking-tight text-slate-50 whitespace-nowrap shrink-0"
          >
            <Receipt className="h-5 w-5 text-emerald-400" />
            <span>InvoiceFlow</span>
          </Link>

          <nav className="hidden items-center gap-6 text-sm font-medium md:flex">
            <button
              type="button"
              onClick={() => setActiveTab('invoices')}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'invoices'
                  ? 'text-slate-50 underline decoration-emerald-400 decoration-2 underline-offset-8'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              Invoices
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('clients')}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'clients'
                  ? 'text-slate-50 underline decoration-emerald-400 decoration-2 underline-offset-8'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              Clients
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('logs')}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'logs'
                  ? 'text-slate-50 underline decoration-emerald-400 decoration-2 underline-offset-8'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              Reminder Log
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('payments')}
              className={`inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'payments'
                  ? 'text-slate-50 underline decoration-emerald-400 decoration-2 underline-offset-8'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <span>Payments</span>
              {activeRailSummary.coveredCurrencies.length > 0 && (
                <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                  {activeRailSummary.coveredCurrencies.length} rail
                  {activeRailSummary.coveredCurrencies.length === 1 ? '' : 's'}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('billing')}
              className={`inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'billing'
                  ? 'text-slate-50 underline decoration-emerald-400 decoration-2 underline-offset-8'
                  : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <span>Billing &amp; Plans</span>
              {organization?.plan_tier ? (
                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-300">
                  {organization.plan_tier}
                </span>
              ) : (
                <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                  Upgrade
                </span>
              )}
            </button>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={handleOpenCreateInvoice}
              disabled={!organization}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New Invoice</span>
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              aria-label="Sign out"
              title="Sign out"
              className="rounded-xl border border-slate-800 p-2 text-slate-400 transition-colors hover:border-slate-700 hover:text-slate-100"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-6 py-8">
        {toast && (
          <div
            role="status"
            className={`flex items-center justify-between rounded-xl border px-4 py-3 text-xs font-medium ${
              toast.type === 'success'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
            }`}
          >
            <div className="flex items-center gap-2">
              {toast.type === 'success' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              ) : (
                <AlertCircle className="h-4 w-4 text-rose-400" />
              )}
              <span>{toast.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-slate-400 hover:text-slate-100"
            >
              Dismiss
            </button>
          </div>
        )}

        {verifyingCheckout && !isSubscriptionActive && (
          <div
            role="status"
            className="flex flex-col justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-5 py-4 text-xs text-amber-100 sm:flex-row sm:items-center"
          >
            <div className="flex items-start gap-3">
              <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-amber-300" />
              <div>
                <p className="font-semibold text-amber-50">
                  Confirming your Paystack subscription...
                </p>
                <p className="mt-0.5 text-amber-200/85">
                  Checkout completed—verifying payment and syncing your workspace
                  plan in Supabase.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleRefreshSubscriptionStatus}
                disabled={refreshingStatus}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/40 bg-amber-400/15 px-3.5 py-2 font-semibold text-amber-100 transition-colors hover:bg-amber-400/25 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${refreshingStatus ? 'animate-spin' : ''}`}
                />
                <span>{refreshingStatus ? 'Checking...' : 'Refresh Status'}</span>
              </button>
            </div>
          </div>
        )}

        {showConfirmedBanner && isSubscriptionActive && (
          <div
            role="status"
            className="flex flex-col justify-between gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-5 py-4 text-xs text-emerald-100 sm:flex-row sm:items-center"
          >
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <div>
                <p className="font-semibold text-emerald-50">
                  Subscription active: {organization?.plan_tier?.toUpperCase()}
                  {organization?.billing_interval
                    ? ` (${organization.billing_interval})`
                    : ''}
                </p>
                <p className="mt-0.5 text-emerald-200/85">
                  Your workspace plan is confirmed and active. Automated chasing
                  and plan limits are enabled.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowConfirmedBanner(false)}
              className="self-end rounded-lg px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/15 hover:text-white sm:self-center"
            >
              Dismiss
            </button>
          </div>
        )}

        {organization?.subscription_status === 'past_due' && (
          <div
            role="alert"
            className="flex flex-col justify-between gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-5 py-4 text-xs text-rose-100 sm:flex-row sm:items-center"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
              <div>
                <p className="font-semibold text-rose-50">
                  Subscription renewal payment past due
                </p>
                <p className="mt-0.5 text-rose-200/85">
                  Your latest Paystack renewal failed. Review your subscription in
                  Billing &amp; Plans to keep uninterrupted access.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('billing')}
              className="rounded-xl border border-rose-400/40 bg-rose-400/15 px-3.5 py-2 font-semibold text-rose-100 transition-colors hover:bg-rose-400/25 shrink-0"
            >
              Manage Billing
            </button>
          </div>
        )}

        {/* Workspace Sub-header & Utility Toolbar */}
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-2xl font-bold tracking-tight text-slate-50">
                {organization?.name || 'Accounts Receivable'}
              </h1>
              <button
                type="button"
                onClick={() => setActiveTab('billing')}
                className="inline-flex items-center gap-1 rounded-full border border-slate-800 bg-slate-900/80 px-2.5 py-0.5 text-[11px] font-medium text-slate-300 transition-colors hover:border-emerald-500/50 hover:text-emerald-300"
              >
                <Sparkles className="h-3 w-3 text-emerald-400" />
                <span className="capitalize">
                  {organization?.plan_tier
                    ? `${organization.plan_tier} Plan${
                        organization.billing_interval
                          ? ` · ${organization.billing_interval}`
                          : ''
                      }`
                    : 'Select Plan'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('payments')}
                className="inline-flex items-center gap-1 rounded-full border border-slate-800 bg-slate-900/80 px-2.5 py-0.5 text-[11px] font-medium text-slate-300 transition-colors hover:border-sky-500/50 hover:text-sky-300"
              >
                <Globe className="h-3 w-3 text-sky-400" />
                <span>
                  {activeRailSummary.coveredCurrencies.length > 0
                    ? `Rails: ${activeRailSummary.coveredCurrencies.join(', ')}`
                    : 'Configure Rails'}
                </span>
              </button>
              {activePlan?.limits.maxActiveInvoices != null && (
                <span className="rounded-full border border-slate-800/90 bg-slate-950/60 px-2.5 py-0.5 text-[11px] text-slate-400 tabular-nums">
                  {kpis.activeInvoiceCount} / {activePlan.limits.maxActiveInvoices}{' '}
                  active invoices
                </span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span>{clients.length} active clients</span>
              <span aria-hidden="true">·</span>
              <span>Default currency {baseCurrency}</span>
              <span aria-hidden="true">·</span>
              <span>Multi-rail &amp; Resend automated chasing</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleOpenCsvImport}
              disabled={!organization}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/70 px-3.5 py-2 text-xs font-semibold text-slate-200 transition-colors hover:border-slate-700 hover:bg-slate-800/80 disabled:opacity-50 whitespace-nowrap"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-400" />
              <span>Import CSV</span>
            </button>
            <button
              type="button"
              onClick={handleRunChaserSweep}
              disabled={runningCron || !organization}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/70 px-3.5 py-2 text-xs font-semibold text-slate-200 transition-colors hover:border-slate-700 hover:bg-slate-800/80 disabled:opacity-50 whitespace-nowrap"
            >
              {runningCron ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5 text-emerald-400" />
              )}
              <span>{runningCron ? 'Sweeping...' : 'Run Chaser Sweep'}</span>
            </button>
          </div>
        </div>

        {/* Mobile Tab Switcher */}
        <div className="grid grid-cols-5 gap-1 rounded-xl border border-slate-800/80 bg-slate-900/60 p-1 md:hidden">
          {(
            [
              { key: 'invoices', label: 'Invoices' },
              { key: 'clients', label: 'Clients' },
              { key: 'logs', label: 'Logs' },
              { key: 'payments', label: 'Rails' },
              { key: 'billing', label: 'Plans' },
            ] as Array<{ key: WorkspaceTab; label: string }>
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`rounded-lg py-2 text-xs font-semibold transition-colors ${
                activeTab === tab.key
                  ? 'bg-slate-800 text-slate-50'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {loadError && (
          <div className="glass-panel flex items-start gap-3 rounded-2xl border-amber-500/30 p-5 text-sm text-amber-200">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
            <div>
              <p className="font-semibold text-amber-100">
                Workspace connection notice
              </p>
              <p className="mt-1 text-xs leading-relaxed text-amber-200/80">
                {loadError}
              </p>
            </div>
          </div>
        )}

        {/* 4 KPI Summary Cards */}
        {activeTab !== 'billing' && activeTab !== 'payments' && (
          <section
            aria-label="Receivables Summary"
            className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
          >
            <div className="glass-panel rounded-2xl p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-400">
                <span>Total Outstanding</span>
                <Wallet className="h-4 w-4 text-slate-500" />
              </div>
              <div className="mt-3 font-mono text-2xl font-bold tabular-nums text-slate-50">
                {loading ? '—' : kpis.outstanding.primary}
              </div>
              {!loading && kpis.outstanding.secondary.length > 0 && (
                <div className="mt-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
                  + {kpis.outstanding.secondary.join(' · ')}
                </div>
              )}
              <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
                {kpis.outstandingCount} unpaid invoice
                {kpis.outstandingCount === 1 ? '' : 's'}
              </p>
            </div>

            <div className="glass-panel rounded-2xl p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-400">
                <span>Overdue Amount</span>
                <ShieldAlert className="h-4 w-4 text-rose-400" />
              </div>
              <div className="mt-3 font-mono text-2xl font-bold tabular-nums text-rose-400">
                {loading ? '—' : kpis.overdue.primary}
              </div>
              {!loading && kpis.overdue.secondary.length > 0 && (
                <div className="mt-0.5 font-mono text-[11px] text-rose-300/80 tabular-nums">
                  + {kpis.overdue.secondary.join(' · ')}
                </div>
              )}
              <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
                {kpis.overdueCount} past due date
              </p>
            </div>

            <div className="glass-panel rounded-2xl p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-400">
                <span>Collected This Month</span>
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              </div>
              <div className="mt-3 font-mono text-2xl font-bold tabular-nums text-emerald-400">
                {loading ? '—' : kpis.collected.primary}
              </div>
              {!loading && kpis.collected.secondary.length > 0 && (
                <div className="mt-0.5 font-mono text-[11px] text-emerald-300/80 tabular-nums">
                  + {kpis.collected.secondary.join(' · ')}
                </div>
              )}
              <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
                {kpis.collectedCount} settled this month
              </p>
            </div>

            <div className="glass-panel rounded-2xl p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-400">
                <span>14-Day Cash Forecast</span>
                <TrendingUp className="h-4 w-4 text-sky-400" />
              </div>
              <div className="mt-3 font-mono text-2xl font-bold tabular-nums text-sky-300">
                {loading ? '—' : kpis.forecast.primary}
              </div>
              {!loading && kpis.forecast.secondary.length > 0 && (
                <div className="mt-0.5 font-mono text-[11px] text-sky-300/80 tabular-nums">
                  + {kpis.forecast.secondary.join(' · ')}
                </div>
              )}
              <p className="mt-1.5 text-xs text-slate-400 tabular-nums">
                {kpis.forecastCount} due or promised in 14d
              </p>
            </div>
          </section>
        )}

        {/* TAB 1: INVOICES */}
        {activeTab === 'invoices' && (
          <section className="glass-panel overflow-hidden rounded-2xl">
            <div className="flex flex-col justify-between gap-4 border-b border-slate-800/80 px-5 py-4 lg:flex-row lg:items-center">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-800/90 bg-slate-950/60 p-1">
                  {(
                    [
                      { key: 'all', label: 'All' },
                      { key: 'overdue', label: 'Overdue' },
                      { key: 'sent', label: 'Sent' },
                      { key: 'draft', label: 'Draft' },
                      { key: 'paid', label: 'Paid' },
                      { key: 'disputed', label: 'Disputed' },
                    ] as Array<{ key: InvoiceFilter; label: string }>
                  ).map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setStatusFilter(tab.key)}
                      className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                        statusFilter === tab.key
                          ? 'bg-slate-800 text-slate-50 shadow-sm'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <select
                  aria-label="Filter by currency"
                  value={currencyFilter}
                  onChange={(e) => setCurrencyFilter(e.target.value)}
                  className="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs font-medium text-slate-200 focus:border-emerald-500/60 focus:outline-none"
                >
                  <option value="ALL">All currencies</option>
                  {availableCurrencies.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
              </div>

              <div className="relative w-full lg:w-72">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search invoice #, currency, or client..."
                  className="w-full rounded-xl border border-slate-800 bg-slate-950/70 py-2 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500/60 focus:outline-none"
                />
              </div>
            </div>

            {loading ? (
              <div className="space-y-3 p-6">
                {[1, 2, 3, 4].map((row) => (
                  <div
                    key={row}
                    className="h-12 animate-pulse rounded-xl bg-slate-900/60"
                  />
                ))}
              </div>
            ) : filteredInvoices.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
                <Receipt className="mb-3 h-8 w-8 text-slate-600" />
                <h3 className="text-sm font-semibold text-slate-200">
                  {invoices.length === 0
                    ? 'No invoices created yet'
                    : 'No invoices match the current filter'}
                </h3>
                <p className="mt-1 max-w-sm text-xs text-slate-400">
                  {invoices.length === 0
                    ? 'Create your first invoice or import a CSV ledger to activate automated Paystack & email chasing.'
                    : 'Clear your search query or switch status/currency filters to see other receivables.'}
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[1040px] text-left text-xs">
                  <thead className="border-b border-slate-800/80 bg-slate-950/50 text-slate-400">
                    <tr>
                      <th className="px-5 py-3 font-medium">Invoice</th>
                      <th className="px-5 py-3 font-medium">
                        Client &amp; Locale
                      </th>
                      <th className="px-5 py-3 font-medium">Due Date</th>
                      <th className="px-5 py-3 text-right font-medium">
                        Amount
                      </th>
                      <th className="px-5 py-3 font-medium">Rail</th>
                      <th className="px-5 py-3 font-medium">
                        Status &amp; Flags
                      </th>
                      <th className="px-5 py-3 text-right font-medium">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {filteredInvoices.map((inv) => {
                      const effectiveStatus = getEffectiveInvoiceStatus(inv);
                      const daysOver = getDaysOverdue(inv.due_date);
                      const isUnpaid =
                        effectiveStatus === 'sent' ||
                        effectiveStatus === 'overdue' ||
                        effectiveStatus === 'draft';
                      const reliability =
                        clientReliabilityMap.get(inv.client_id) ??
                        inv.client?.reliability_label ??
                        'On-Time';
                      const locale = (
                        (inv.client as ClientWithLocale | undefined)
                          ?.preferred_locale || 'en'
                      ).toUpperCase();
                      const railBadge = resolveInvoiceRailBadge(
                        inv.currency,
                        paymentConnections,
                        baseCurrency
                      );
                      const hasDispute = Boolean(
                        inv.dispute_note && inv.dispute_note.trim().length > 0
                      );
                      const payPath = `/pay/${inv.id}`;
                      const fullPayUrl =
                        typeof window !== 'undefined'
                          ? `${window.location.origin}${payPath}`
                          : payPath;

                      const whatsappUrl = buildWhatsAppChaseUrl({
                        phone: inv.client?.phone,
                        clientName: inv.client?.name || 'there',
                        organizationName: organization?.name || 'Our team',
                        invoiceNumber: inv.invoice_number,
                        amountFormatted: formatCurrency(
                          Number(inv.amount),
                          inv.currency
                        ),
                        dueDate: inv.due_date,
                        payUrl: fullPayUrl,
                      });

                      return (
                        <tr
                          key={inv.id}
                          className="transition-colors hover:bg-slate-900/50"
                        >
                          <td className="px-5 py-3.5 align-top">
                            <div className="font-mono font-semibold text-slate-100">
                              {inv.invoice_number}
                            </div>
                            <div className="mt-0.5 max-w-[200px] truncate text-[11px] text-slate-400">
                              {inv.description}
                            </div>
                          </td>

                          <td className="px-5 py-3.5 align-top">
                            <div className="font-medium text-slate-200">
                              {inv.client?.name ?? 'Unknown Client'}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                              {inv.client?.company && (
                                <span>{inv.client.company}</span>
                              )}
                              <span
                                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                  reliability === 'On-Time'
                                    ? 'bg-emerald-500/10 text-emerald-300'
                                    : reliability === 'Slow Payer'
                                    ? 'bg-amber-500/10 text-amber-300'
                                    : 'bg-rose-500/10 text-rose-300'
                                }`}
                              >
                                {reliability}
                              </span>
                              <span className="inline-flex items-center rounded-full bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                                {locale}
                              </span>
                            </div>
                          </td>

                          <td className="px-5 py-3.5 align-top tabular-nums">
                            <div className="text-slate-200">
                              {formatDate(inv.due_date)}
                            </div>
                            {effectiveStatus === 'overdue' && daysOver > 0 && (
                              <div className="mt-0.5 text-[11px] font-medium text-rose-400">
                                {daysOver}d overdue
                              </div>
                            )}
                            {inv.last_reminded_at && (
                              <div className="mt-0.5 text-[11px] text-slate-500">
                                Reminded {formatDate(inv.last_reminded_at)}
                              </div>
                            )}
                          </td>

                          <td className="px-5 py-3.5 text-right align-top font-mono font-semibold tabular-nums text-slate-100">
                            {formatCurrency(Number(inv.amount), inv.currency)}
                          </td>

                          <td className="px-5 py-3.5 align-top">
                            <button
                              type="button"
                              onClick={() => setActiveTab('payments')}
                              title={railBadge.detail}
                              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                railBadge.tone === 'ready'
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : railBadge.tone === 'fallback'
                                  ? 'bg-sky-500/15 text-sky-300'
                                  : 'bg-amber-500/15 text-amber-300'
                              }`}
                            >
                              {railBadge.label}
                            </button>
                          </td>

                          <td className="px-5 py-3.5 align-top">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold capitalize ${
                                  effectiveStatus === 'paid'
                                    ? 'bg-emerald-500/15 text-emerald-300'
                                    : effectiveStatus === 'overdue'
                                    ? 'bg-rose-500/15 text-rose-300'
                                    : effectiveStatus === 'sent'
                                    ? 'bg-sky-500/15 text-sky-300'
                                    : 'bg-slate-800 text-slate-300'
                                }`}
                              >
                                {effectiveStatus === 'paid' && (
                                  <Check className="h-3 w-3" />
                                )}
                                {effectiveStatus === 'overdue' && (
                                  <Clock className="h-3 w-3" />
                                )}
                                {effectiveStatus}
                              </span>

                              {inv.promised_pay_date &&
                                effectiveStatus !== 'paid' && (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                                    <CalendarClock className="h-3 w-3" />
                                    Promised {formatDate(inv.promised_pay_date)}
                                  </span>
                                )}

                              {hasDispute && (
                                <span
                                  title={inv.dispute_note ?? undefined}
                                  className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-medium text-rose-300"
                                >
                                  <Flag className="h-3 w-3" />
                                  Disputed
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="px-5 py-3.5 text-right align-top">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {isUnpaid && (
                                <button
                                  type="button"
                                  onClick={() => handleSendManualReminder(inv)}
                                  disabled={remindingId === inv.id}
                                  title={`Send reminder email (${locale})`}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 transition-colors hover:border-slate-700 hover:bg-slate-800 disabled:opacity-50"
                                >
                                  {remindingId === inv.id ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Send className="h-3 w-3 text-emerald-400" />
                                  )}
                                  <span>Remind</span>
                                </button>
                              )}

                              {whatsappUrl && isUnpaid && (
                                <a
                                  href={whatsappUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title="Open WhatsApp reminder"
                                  className="inline-flex items-center rounded-lg border border-slate-800 bg-slate-900/80 p-1.5 text-emerald-400 transition-colors hover:border-slate-700 hover:bg-slate-800"
                                >
                                  <MessageCircle className="h-3.5 w-3.5" />
                                </a>
                              )}

                              <button
                                type="button"
                                onClick={() => handleCopyPayLink(inv.id)}
                                title="Copy payment link"
                                className="inline-flex items-center rounded-lg border border-slate-800 bg-slate-900/80 p-1.5 text-slate-300 transition-colors hover:border-slate-700 hover:bg-slate-800"
                              >
                                {copiedId === inv.id ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                              </button>

                              <Link
                                href={payPath}
                                target="_blank"
                                title="Open hosted payment page"
                                className="inline-flex items-center rounded-lg border border-slate-800 bg-slate-900/80 p-1.5 text-slate-300 transition-colors hover:border-slate-700 hover:bg-slate-800"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                              </Link>

                              {effectiveStatus !== 'paid' && (
                                <button
                                  type="button"
                                  onClick={() => handleMarkPaid(inv)}
                                  disabled={markingPaidId === inv.id}
                                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/25 disabled:opacity-50"
                                >
                                  {markingPaidId === inv.id ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <CheckCircle2 className="h-3 w-3" />
                                  )}
                                  <span>Mark Paid</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* TAB 2: CLIENTS */}
        {activeTab === 'clients' && (
          <section className="glass-panel overflow-hidden rounded-2xl">
            <div className="flex flex-col justify-between gap-3 border-b border-slate-800/80 px-5 py-4 sm:flex-row sm:items-center">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-emerald-400" />
                <h2 className="text-sm font-semibold text-slate-100">
                  Client Directory
                </h2>
              </div>

              <button
                type="button"
                onClick={() => setShowAddClientForm((prev) => !prev)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/80 px-3.5 py-1.5 text-xs font-semibold text-slate-200 transition-colors hover:border-slate-700 hover:bg-slate-800"
              >
                <UserPlus className="h-3.5 w-3.5 text-emerald-400" />
                <span>{showAddClientForm ? 'Close Form' : 'Add Client'}</span>
              </button>
            </div>

            {showAddClientForm && (
              <form
                onSubmit={handleAddClient}
                className="grid grid-cols-1 gap-3 border-b border-slate-800/80 bg-slate-950/50 px-5 py-4 sm:grid-cols-2 lg:grid-cols-6"
              >
                <input
                  type="text"
                  required
                  value={newClientName}
                  onChange={(e) => setNewClientName(e.target.value)}
                  placeholder="Client name *"
                  className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
                />
                <input
                  type="text"
                  value={newClientCompany}
                  onChange={(e) => setNewClientCompany(e.target.value)}
                  placeholder="Company"
                  className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
                />
                <input
                  type="email"
                  required
                  value={newClientEmail}
                  onChange={(e) => setNewClientEmail(e.target.value)}
                  placeholder="Email *"
                  className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
                />
                <input
                  type="tel"
                  value={newClientPhone}
                  onChange={(e) => setNewClientPhone(e.target.value)}
                  placeholder="Phone (e.g. +27...)"
                  className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500/60 focus:outline-none"
                />
                <select
                  aria-label="Client preferred language"
                  value={newClientLocale}
                  onChange={(e) => setNewClientLocale(e.target.value)}
                  className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-100 focus:border-emerald-500/60 focus:outline-none"
                >
                  {SUPPORTED_CLIENT_LOCALES.map((loc) => (
                    <option key={loc.code} value={loc.code}>
                      {loc.label}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  disabled={savingClient}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400 disabled:opacity-50"
                >
                  {savingClient && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  <span>{savingClient ? 'Saving...' : 'Save Client'}</span>
                </button>
              </form>
            )}

            {clients.length === 0 ? (
              <div className="px-6 py-14 text-center text-xs text-slate-400">
                No clients yet. Click &ldquo;Add Client&rdquo; or create an
                invoice to add one.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[820px] text-left text-xs">
                  <thead className="border-b border-slate-800/80 bg-slate-950/50 text-slate-400">
                    <tr>
                      <th className="px-5 py-3 font-medium">Client</th>
                      <th className="px-5 py-3 font-medium">Contact</th>
                      <th className="px-5 py-3 font-medium">Language</th>
                      <th className="px-5 py-3 font-medium">Reliability</th>
                      <th className="px-5 py-3 text-right font-medium">
                        Open Balance
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {clients.map((client) => {
                      const reliability =
                        clientReliabilityMap.get(client.id) ??
                        client.reliability_label;
                      const clientInvoices = invoices.filter(
                        (i) => i.client_id === client.id
                      );
                      const openBalanceByCurrency = new Map<string, number>();
                      for (const inv of clientInvoices) {
                        const st = getEffectiveInvoiceStatus(inv);
                        if (st === 'sent' || st === 'overdue') {
                          addToCurrencyMap(
                            openBalanceByCurrency,
                            inv.currency,
                            Number(inv.amount) || 0,
                            baseCurrency
                          );
                        }
                      }
                      const openBalance = formatTotalsByCurrency(
                        openBalanceByCurrency,
                        baseCurrency
                      );

                      return (
                        <tr key={client.id} className="hover:bg-slate-900/50">
                          <td className="px-5 py-3.5">
                            <div className="font-semibold text-slate-100">
                              {client.name}
                            </div>
                            {client.company && (
                              <div className="text-[11px] text-slate-400">
                                {client.company}
                              </div>
                            )}
                          </td>
                          <td className="px-5 py-3.5 text-slate-300">
                            <div className="flex items-center gap-1.5">
                              <Mail className="h-3 w-3 text-slate-500" />
                              <span>{client.email}</span>
                            </div>
                            {client.phone && (
                              <div className="mt-0.5 text-[11px] text-slate-400">
                                {client.phone}
                              </div>
                            )}
                          </td>
                          <td className="px-5 py-3.5">
                            <select
                              aria-label={`Language for ${client.name}`}
                              value={client.preferred_locale || 'en'}
                              onChange={(e) =>
                                handleUpdateClientLocale(
                                  client.id,
                                  e.target.value
                                )
                              }
                              className="rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 focus:border-emerald-500/60 focus:outline-none"
                            >
                              {SUPPORTED_CLIENT_LOCALES.map((loc) => (
                                <option key={loc.code} value={loc.code}>
                                  {loc.label}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="px-5 py-3.5">
                            <span
                              className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                                reliability === 'On-Time'
                                  ? 'bg-emerald-500/10 text-emerald-300'
                                  : reliability === 'Slow Payer'
                                  ? 'bg-amber-500/10 text-amber-300'
                                  : 'bg-rose-500/10 text-rose-300'
                              }`}
                            >
                              {reliability}
                            </span>
                          </td>
                          <td className="px-5 py-3.5 text-right font-mono font-semibold tabular-nums text-slate-100">
                            <div>{openBalance.primary}</div>
                            {openBalance.secondary.length > 0 && (
                              <div className="mt-0.5 text-[11px] font-normal text-slate-400">
                                + {openBalance.secondary.join(' · ')}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* TAB 3: REMINDER LOG */}
        {activeTab === 'logs' && (
          <section className="glass-panel overflow-hidden rounded-2xl">
            <div className="flex flex-col justify-between gap-3 border-b border-slate-800/80 px-5 py-4 sm:flex-row sm:items-center">
              <div className="flex items-center gap-2">
                <History className="h-4 w-4 text-emerald-400" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-100">
                    Automated &amp; Manual Chaser Audit Log
                  </h2>
                  <p className="text-[11px] text-slate-400">
                    Showing {visibleReminderLogs.length} of {reminderLogs.length}{' '}
                    entries
                    {clearedAt && !showClearedLogs
                      ? ` · Cleared since ${formatDate(clearedAt)}`
                      : ''}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {clearedAt && (
                  <button
                    type="button"
                    onClick={() => setShowClearedLogs((prev) => !prev)}
                    className="rounded-xl border border-slate-800 bg-slate-900/80 px-3 py-1.5 text-xs font-semibold text-slate-200 transition-colors hover:border-slate-700 hover:bg-slate-800"
                  >
                    {showClearedLogs ? 'Hide Cleared' : 'Show Full History'}
                  </button>
                )}

                {clearedAt && (
                  <button
                    type="button"
                    onClick={handleRestoreReminderLog}
                    className="rounded-xl border border-slate-800 bg-slate-900/80 px-3 py-1.5 text-xs font-semibold text-slate-200 transition-colors hover:border-slate-700 hover:bg-slate-800"
                  >
                    Reset Clear
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleClearReminderLog}
                  disabled={!organization || visibleReminderLogs.length === 0}
                  className="rounded-xl border border-slate-800 bg-slate-900/80 px-3 py-1.5 text-xs font-semibold text-slate-200 transition-colors hover:border-slate-700 hover:bg-slate-800 disabled:opacity-50"
                >
                  Clear Log
                </button>
              </div>
            </div>

            {visibleReminderLogs.length === 0 ? (
              <div className="px-6 py-14 text-center text-xs text-slate-400">
                {reminderLogs.length === 0
                  ? 'No reminders dispatched yet. Use "Remind" on an invoice or "Run Chaser Sweep".'
                  : 'All current reminder log entries have been cleared from this view. Use "Show Full History" or "Reset Clear" to restore them.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[1000px] text-left text-xs">
                  <thead className="border-b border-slate-800/80 bg-slate-950/50 text-slate-400">
                    <tr>
                      <th className="px-5 py-3 font-medium">Sent At</th>
                      <th className="px-5 py-3 font-medium">Invoice</th>
                      <th className="px-5 py-3 font-medium">Currency</th>
                      <th className="px-5 py-3 font-medium">Digest</th>
                      <th className="px-5 py-3 font-medium">Recipient</th>
                      <th className="px-5 py-3 font-medium">Subject</th>
                      <th className="px-5 py-3 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {visibleReminderLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-900/50">
                        <td className="px-5 py-3.5 tabular-nums text-slate-300">
                          {new Date(log.sent_at).toLocaleString()}
                        </td>
                        <td className="px-5 py-3.5 font-mono font-medium text-slate-100">
                          {log.invoice?.invoice_number ?? log.invoice_id}
                        </td>
                        <td className="px-5 py-3.5 font-mono text-[11px] text-slate-300">
                          {log.currency || baseCurrency}
                        </td>
                        <td className="px-5 py-3.5 font-mono text-[11px] text-slate-300">
                          {log.digest_key
                            ? `Digest (${log.digest_invoice_count ?? 1})`
                            : 'Single'}
                        </td>
                        <td className="px-5 py-3.5 text-slate-300">
                          {log.recipient || '—'}
                        </td>
                        <td className="px-5 py-3.5 max-w-[260px] truncate text-slate-300">
                          {log.subject || '—'}
                        </td>
                        <td className="px-5 py-3.5">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold capitalize ${
                              log.status === 'sent'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-rose-500/15 text-rose-300'
                            }`}
                          >
                            {log.status === 'sent' ? (
                              <CheckCircle2 className="h-3 w-3" />
                            ) : (
                              <XCircle className="h-3 w-3" />
                            )}
                            {log.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}

        {/* TAB 4: PAYMENTS & VAULT RAILS */}
        {activeTab === 'payments' && organization && (
          <section className="space-y-4">
            <div className="rounded-2xl bg-slate-50 p-1">
              <PaystackSettingsCard
                organizationId={organization.id}
                organizationName={organization.name}
                initialConnection={
                  paymentConnections.find(
                    (c) => c.provider === 'paystack' && c.mode === 'live'
                  ) ??
                  paymentConnections.find((c) => c.provider === 'paystack') ??
                  null
                }
                onSaved={async () => {
                  pushToast('success', 'Paystack Vault settings updated.');
                  await loadWorkspaceData();
                }}
              />
            </div>
          </section>
        )}

        {/* TAB 5: BILLING & PLANS */}
        {activeTab === 'billing' && (
          <section className="glass-panel overflow-hidden rounded-2xl p-6 space-y-6">
            <div className="flex flex-col justify-between gap-3 border-b border-slate-800/80 pb-4 sm:flex-row sm:items-center">
              <div className="flex items-center gap-2">
                <CreditCard className="h-4 w-4 text-emerald-400" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-100">
                    Workspace Subscription &amp; Paystack Plans
                  </h2>
                  <p className="text-xs text-slate-400">
                    {organization?.plan_tier
                      ? `Active tier: ${organization.plan_tier.toUpperCase()}${
                          organization.billing_interval
                            ? ` (${organization.billing_interval})`
                            : ''
                        } · Status: ${organization.subscription_status || 'active'}`
                      : 'Choose a monthly or annual plan below to activate automated chasing limits.'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleRefreshSubscriptionStatus}
                disabled={refreshingStatus}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/80 px-3 py-1.5 text-xs font-semibold text-slate-200 transition-colors hover:border-slate-700 hover:bg-slate-800 disabled:opacity-50 self-start sm:self-center"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 text-emerald-400 ${
                    refreshingStatus ? 'animate-spin' : ''
                  }`}
                />
                <span>{refreshingStatus ? 'Syncing...' : 'Sync Status'}</span>
              </button>
            </div>

            {organization && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="rounded-xl border border-slate-800/90 bg-slate-950/60 p-3.5">
                  <div className="text-[11px] font-medium text-slate-400">
                    Current Plan &amp; Cycle
                  </div>
                  <div className="mt-1 text-sm font-semibold capitalize text-slate-100">
                    {organization.plan_tier
                      ? `${organization.plan_tier} (${organization.billing_interval || 'monthly'})`
                      : 'None Selected'}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800/90 bg-slate-950/60 p-3.5">
                  <div className="text-[11px] font-medium text-slate-400">
                    Active Invoice Quota
                  </div>
                  <div className="mt-1 font-mono text-sm font-semibold text-slate-100 tabular-nums">
                    {activePlan?.limits.maxActiveInvoices != null
                      ? `${kpis.activeInvoiceCount} / ${activePlan.limits.maxActiveInvoices}`
                      : `${kpis.activeInvoiceCount} / Unlimited`}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800/90 bg-slate-950/60 p-3.5">
                  <div className="text-[11px] font-medium text-slate-400">
                    Paystack Reference
                  </div>
                  <div className="mt-1 truncate font-mono text-xs text-slate-300">
                    {organization.paystack_subscription_code ||
                      organization.paystack_customer_code ||
                      'Pending first checkout'}
                  </div>
                </div>
              </div>
            )}

            {organization && userEmail ? (
              <div className="rounded-2xl bg-slate-50">
                <PricingSection
                  userEmail={userEmail}
                  organizationId={organization.id}
                  currentTier={organization.plan_tier ?? null}
                  currentInterval={organization.billing_interval ?? null}
                />
              </div>
            ) : (
              <div className="py-12 text-center text-xs text-slate-400">
                Loading workspace billing profile...
              </div>
            )}
          </section>
        )}
      </main>

      {organization && (
        <>
          <CreateInvoiceModal
            open={showCreateModal}
            onClose={() => setShowCreateModal(false)}
            organizationId={organization.id}
            defaultCurrency={organization.default_currency}
            clients={clients}
            onCreated={async () => {
              pushToast('success', 'Invoice created.');
              await loadWorkspaceData();
            }}
          />

          <CsvImportModal
            open={showCsvModal}
            onClose={() => setShowCsvModal(false)}
            organizationId={organization.id}
            existingClients={clients}
            onImported={async () => {
              pushToast('success', 'Invoices imported from CSV.');
              await loadWorkspaceData();
            }}
          />
        </>
      )}
    </div>
  );
}

export default function DashboardPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-slate-950 text-xs text-slate-400">
          Loading workspace...
        </div>
      }
    >
      <DashboardContent />
    </Suspense>
  );
}