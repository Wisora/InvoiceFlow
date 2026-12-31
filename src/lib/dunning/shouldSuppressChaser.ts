export interface DunningInvoiceCandidate {
  id: string;
  organization_id: string;
  client_id: string;
  currency: string;
  status: string;
  due_date: string; // YYYY-MM-DD
  promised_pay_date: string | null;
  dispute_note: string | null;
  last_reminder_sent_at: string | null; // ISO timestamp from reminder_logs
  reminders_sent_count?: number;
  has_open_dispute_attempt?: boolean;
  has_recent_payment_attempt?: boolean;
}

export interface ThrottlingPolicy {
  todayIso: string; // YYYY-MM-DD in workspace/runner timezone
  minDaysBetweenReminders: number;
  maxRemindersPerInvoice: number;
  sentInCurrencyDigestLast24h: number;
  maxPerClientCurrencyPerDay: number;
}

export interface SuppressionDecision {
  suppress: boolean;
  reason?:
    | 'terminal_or_draft_status'
    | 'disputed_invoice'
    | 'disputed_payment_attempt'
    | 'promised_pay_date_active'
    | 'in_flight_payment'
    | 'not_yet_overdue'
    | 'max_reminders_reached'
    | 'invoice_cooldown_active'
    | 'client_currency_daily_cap';
}

const NON_CHASABLE_STATUSES = new Set([
  'paid',
  'cancelled',
  'void',
  'draft',
  'disputed',
]);

export function evaluateChaserSuppression(
  inv: DunningInvoiceCandidate,
  policy: ThrottlingPolicy
): SuppressionDecision {
  const status = inv.status.trim().toLowerCase();

  if (NON_CHASABLE_STATUSES.has(status)) {
    return { suppress: true, reason: 'terminal_or_draft_status' };
  }

  if (inv.dispute_note && inv.dispute_note.trim().length > 0) {
    return { suppress: true, reason: 'disputed_invoice' };
  }

  if (inv.has_open_dispute_attempt) {
    return { suppress: true, reason: 'disputed_payment_attempt' };
  }

  if (inv.promised_pay_date && inv.promised_pay_date >= policy.todayIso) {
    return { suppress: true, reason: 'promised_pay_date_active' };
  }

  if (inv.has_recent_payment_attempt) {
    return { suppress: true, reason: 'in_flight_payment' };
  }

  if (inv.due_date > policy.todayIso) {
    return { suppress: true, reason: 'not_yet_overdue' };
  }

  if (
    typeof inv.reminders_sent_count === 'number' &&
    inv.reminders_sent_count >= policy.maxRemindersPerInvoice
  ) {
    return { suppress: true, reason: 'max_reminders_reached' };
  }

  if (inv.last_reminder_sent_at) {
    const lastMs = Date.parse(inv.last_reminder_sent_at);
    const nowMs = Date.parse(`${policy.todayIso}T00:00:00Z`);
    if (Number.isFinite(lastMs) && Number.isFinite(nowMs)) {
      const elapsedDays = (nowMs - lastMs) / (1000 * 60 * 60 * 24);
      if (elapsedDays < policy.minDaysBetweenReminders) {
        return { suppress: true, reason: 'invoice_cooldown_active' };
      }
    }
  }

  if (policy.sentInCurrencyDigestLast24h >= policy.maxPerClientCurrencyPerDay) {
    return { suppress: true, reason: 'client_currency_daily_cap' };
  }

  return { suppress: false };
}