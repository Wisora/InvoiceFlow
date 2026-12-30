import type { Invoice, ReliabilityLabel } from './types';

const CURRENCY_LOCALE_MAP: Record<string, string> = {
  ZAR: 'en-ZA',
  USD: 'en-US',
  EUR: 'en-IE',
  GBP: 'en-GB',
  CAD: 'en-CA',
  AUD: 'en-AU',
  NGN: 'en-NG',
  KES: 'en-KE',
  GHS: 'en-GH',
  JPY: 'ja-JP',
};

const ZERO_DECIMAL_CURRENCIES = new Set(['JPY', 'KRW']);

export function formatCurrency(
  amount: number,
  currency = 'ZAR',
  options?: { locale?: string; compactCode?: boolean }
): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const code = (currency || 'ZAR').toUpperCase();
  const locale = options?.locale ?? CURRENCY_LOCALE_MAP[code] ?? 'en-US';
  const fractionDigits = ZERO_DECIMAL_CURRENCIES.has(code) ? 0 : 2;

  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
      currencyDisplay: options?.compactCode ? 'code' : 'symbol',
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(safeAmount);
  } catch {
    return `${code} ${safeAmount.toFixed(fractionDigits)}`;
  }
}

export function formatDate(dateStr: string | null | undefined): string {
  if (!dateStr) return '—';
  const parsed = new Date(dateStr.includes('T') ? dateStr : `${dateStr}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return new Intl.DateTimeFormat('en-ZA', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(parsed);
}

export function getTodayIsoDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function toUtcDayMs(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

export function getDaysOverdue(dueDateStr: string, referenceDate?: Date): number {
  const today = referenceDate ? new Date(referenceDate) : new Date();
  const due = new Date(dueDateStr.includes('T') ? dueDateStr : `${dueDateStr}T00:00:00`);
  if (Number.isNaN(due.getTime())) return 0;

  const diffMs = toUtcDayMs(today) - toUtcDayMs(due);
  return Math.round(diffMs / (1000 * 60 * 60 * 24));
}

export function getEffectiveInvoiceStatus(invoice: Invoice): Invoice['status'] {
  if (invoice.status === 'paid' || invoice.status === 'cancelled' || invoice.status === 'draft') {
    return invoice.status;
  }
  const overdueDays = getDaysOverdue(invoice.due_date);
  if (overdueDays > 0) {
    return 'overdue';
  }
  return invoice.status;
}

export function computeClientReliability(clientInvoices: Invoice[]): ReliabilityLabel {
  let severeLateCount = 0;
  let lateCount = 0;

  for (const inv of clientInvoices) {
    if (inv.status === 'cancelled' || inv.status === 'draft') continue;

    if (inv.status === 'paid' && inv.paid_at) {
      const paidDate = new Date(inv.paid_at);
      if (Number.isNaN(paidDate.getTime())) continue;
      const diffFromDue = getDaysOverdue(inv.due_date, paidDate);
      if (diffFromDue > 14) {
        severeLateCount += 1;
        lateCount += 1;
      } else if (diffFromDue > 0) {
        lateCount += 1;
      }
    } else if (inv.status === 'sent' || inv.status === 'overdue') {
      const overdueDays = getDaysOverdue(inv.due_date);
      if (overdueDays > 14) {
        severeLateCount += 1;
        lateCount += 1;
      } else if (overdueDays > 0) {
        lateCount += 1;
      }
    }
  }

  if (severeLateCount >= 1 || lateCount >= 2) return 'At Risk';
  if (lateCount === 1) return 'Slow Payer';
  return 'On-Time';
}

export function sanitizeWhatsAppPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let digits = phone.replace(/[^\d+]/g, '');
  if (!digits) return null;
  if (digits.startsWith('+')) {
    digits = digits.slice(1);
  } else if (digits.startsWith('0') && digits.length === 10) {
    // Convert local SA 082... to 2782...
    digits = `27${digits.slice(1)}`;
  }
  return digits.length >= 8 ? digits : null;
}

export function buildWhatsAppChaseUrl(params: {
  phone: string | null | undefined;
  clientName: string;
  organizationName: string;
  invoiceNumber: string;
  amountFormatted: string;
  dueDate: string;
  payUrl: string;
}): string | null {
  const cleanPhone = sanitizeWhatsAppPhone(params.phone);
  if (!cleanPhone) return null;

  const days = getDaysOverdue(params.dueDate);
  const urgencyLine =
    days > 0
      ? `which is now ${days} day${days === 1 ? '' : 's'} past its due date (${formatDate(params.dueDate)}).`
      : `due on ${formatDate(params.dueDate)}.`;

  const message = [
    `Hi ${params.clientName},`,
    ``,
    `Friendly reminder from ${params.organizationName} regarding Invoice ${params.invoiceNumber} for ${params.amountFormatted}, ${urgencyLine}`,
    ``,
    `You can view the breakdown and settle securely online here:`,
    params.payUrl,
    ``,
    `Thank you!`,
  ].join('\n');

  return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`;
}

export interface ParsedCsvRow {
  client_name: string;
  client_company: string;
  client_email: string;
  client_phone: string;
  invoice_number: string;
  description: string;
  amount: number;
  currency: string;
  due_date: string;
  status: 'draft' | 'sent' | 'overdue';
  valid: boolean;
  error?: string;
}

function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function isValidIsoDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const parsed = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === dateStr;
}

export function parseInvoicesCsv(rawCsv: string): ParsedCsvRow[] {
  const lines = rawCsv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) return [];

  const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/\s+/g, '_'));

  const idx = (name: string, alt?: string): number => {
    const first = headers.indexOf(name);
    if (first !== -1) return first;
    return alt ? headers.indexOf(alt) : -1;
  };

  const cNameIdx = idx('client_name', 'name');
  const cCompanyIdx = idx('client_company', 'company');
  const cEmailIdx = idx('client_email', 'email');
  const cPhoneIdx = idx('client_phone', 'phone');
  const invNumIdx = idx('invoice_number', 'invoice_no');
  const descIdx = idx('description');
  const amtIdx = idx('amount');
  const curIdx = idx('currency');
  const dueIdx = idx('due_date');
  const statusIdx = idx('status');

  return lines.slice(1).map((line, i) => {
    const cols = splitCsvLine(line);
    const client_name = cNameIdx >= 0 ? cols[cNameIdx] ?? '' : '';
    const client_company = cCompanyIdx >= 0 ? cols[cCompanyIdx] ?? '' : '';
    const client_email = cEmailIdx >= 0 ? cols[cEmailIdx] ?? '' : '';
    const client_phone = cPhoneIdx >= 0 ? cols[cPhoneIdx] ?? '' : '';
    const invoice_number =
      invNumIdx >= 0 && cols[invNumIdx] ? cols[invNumIdx] : `INV-CSV-${1001 + i}`;
    const description = descIdx >= 0 && cols[descIdx] ? cols[descIdx] : 'Services Rendered';
    const rawAmt = amtIdx >= 0 ? cols[amtIdx]?.replace(/[^0-9.-]/g, '') ?? '0' : '0';
    const amount = Number.parseFloat(rawAmt);
    const rawCurrency = curIdx >= 0 && cols[curIdx] ? cols[curIdx].trim().toUpperCase() : 'ZAR';
    const currency = /^[A-Z]{3}$/.test(rawCurrency) ? rawCurrency : 'ZAR';
    const due_date = dueIdx >= 0 && cols[dueIdx] ? cols[dueIdx] : getTodayIsoDate();
    const rawStatus = statusIdx >= 0 ? (cols[statusIdx] ?? 'sent').toLowerCase() : 'sent';
    const status: 'draft' | 'sent' | 'overdue' =
      rawStatus === 'draft' || rawStatus === 'overdue' ? rawStatus : 'sent';

    const errors: string[] = [];
    if (!client_name) errors.push('Missing client_name');
    if (!client_email || !client_email.includes('@')) errors.push('Invalid client_email');
    if (!Number.isFinite(amount) || amount <= 0) errors.push('Invalid amount');
    if (!isValidIsoDate(due_date)) errors.push('Due date must be a valid YYYY-MM-DD');
    if (curIdx >= 0 && cols[curIdx] && !/^[A-Z]{3}$/.test(cols[curIdx].trim().toUpperCase())) {
      errors.push('Invalid ISO currency code');
    }

    return {
      client_name,
      client_company,
      client_email,
      client_phone,
      invoice_number,
      description,
      amount: Number.isFinite(amount) ? amount : 0,
      currency,
      due_date,
      status,
      valid: errors.length === 0,
      error: errors.length > 0 ? errors.join(', ') : undefined,
    };
  });
}