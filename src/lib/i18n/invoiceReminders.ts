export type SupportedLocale = 'en' | 'af' | 'fr' | 'de' | 'es' | 'pt';

export const DEFAULT_LOCALE: SupportedLocale = 'en';

export interface ReminderTemplateInput {
  invoiceNumber: string;
  clientName: string;
  organizationName: string;
  amountFormatted: string;
  dueDateFormatted: string;
  payUrl: string;
  isDigest?: boolean;
  digestCount?: number;
  daysOverdue?: number;
}

export interface LocalizedReminderCopy {
  locale: SupportedLocale;
  subject: string;
  greeting: string;
  body: string;
  dueDateLabel: string;
  amountLabel: string;
  ctaLabel: string;
  footer: string;
  whatsappText: string;
}

const LOCALE_COPY: Record<
  SupportedLocale,
  {
    singleSubject: (inv: string, org: string) => string;
    digestSubject: (count: number, org: string) => string;
    greeting: (name: string) => string;
    singleBody: (p: ReminderTemplateInput) => string;
    digestBody: (p: ReminderTemplateInput) => string;
    dueDateLabel: string;
    amountLabel: string;
    ctaLabel: string;
    footer: (org: string) => string;
    whatsapp: (p: ReminderTemplateInput) => string;
  }
> = {
  en: {
    singleSubject: (inv, org) => `Payment reminder: ${inv} from ${org}`,
    digestSubject: (count, org) =>
      `Payment reminder: ${count} overdue invoices from ${org}`,
    greeting: (name) => `Hi ${name},`,
    singleBody: (p) =>
      `This is a reminder that invoice ${p.invoiceNumber} for ${p.amountFormatted} (due ${p.dueDateFormatted}) is awaiting payment.`,
    digestBody: (p) =>
      `This is a summary reminder for ${p.digestCount ?? 2} overdue invoices totaling ${p.amountFormatted} (oldest due ${p.dueDateFormatted}).`,
    dueDateLabel: 'Due date',
    amountLabel: 'Amount due',
    ctaLabel: 'Pay invoice online',
    footer: (org) => `Sent by ${org} via InvoiceFlow.`,
    whatsapp: (p) =>
      `Hi ${p.clientName}, friendly reminder from ${p.organizationName}: invoice ${p.invoiceNumber} (${p.amountFormatted}, due ${p.dueDateFormatted}) is open. Pay here: ${p.payUrl}`,
  },
  af: {
    singleSubject: (inv, org) => `Betalingsherinnering: ${inv} van ${org}`,
    digestSubject: (count, org) =>
      `Betalingsherinnering: ${count} agterstallige fakture van ${org}`,
    greeting: (name) => `Hallo ${name},`,
    singleBody: (p) =>
      `Hierdie is 'n herinnering dat faktuur ${p.invoiceNumber} vir ${p.amountFormatted} (betaalbaar ${p.dueDateFormatted}) nog uitstaande is.`,
    digestBody: (p) =>
      `Hierdie is 'n opsomming vir ${p.digestCount ?? 2} agterstallige fakture van altesaam ${p.amountFormatted} (oudste betaalbaar ${p.dueDateFormatted}).`,
    dueDateLabel: 'Vervaldatum',
    amountLabel: 'Bedrag verskuldig',
    ctaLabel: 'Betaal faktuur aanlyn',
    footer: (org) => `Gestuur deur ${org} via InvoiceFlow.`,
    whatsapp: (p) =>
      `Hallo ${p.clientName}, vriendelike herinnering van ${p.organizationName}: faktuur ${p.invoiceNumber} (${p.amountFormatted}, verval ${p.dueDateFormatted}) is oop. Betaal hier: ${p.payUrl}`,
  },
  fr: {
    singleSubject: (inv, org) => `Rappel de paiement : ${inv} — ${org}`,
    digestSubject: (count, org) =>
      `Rappel de paiement : ${count} factures en retard — ${org}`,
    greeting: (name) => `Bonjour ${name},`,
    singleBody: (p) =>
      `Nous vous rappelons que la facture ${p.invoiceNumber} d'un montant de ${p.amountFormatted} (échéance le ${p.dueDateFormatted}) est en attente de règlement.`,
    digestBody: (p) =>
      `Voici un récapitulatif de ${p.digestCount ?? 2} factures en retard pour un total de ${p.amountFormatted} (plus ancienne échéance : ${p.dueDateFormatted}).`,
    dueDateLabel: "Date d'échéance",
    amountLabel: 'Montant dû',
    ctaLabel: 'Payer en ligne',
    footer: (org) => `Envoyé par ${org} via InvoiceFlow.`,
    whatsapp: (p) =>
      `Bonjour ${p.clientName}, rappel de ${p.organizationName} : la facture ${p.invoiceNumber} (${p.amountFormatted}, échéance ${p.dueDateFormatted}) est ouverte. Paiement : ${p.payUrl}`,
  },
  de: {
    singleSubject: (inv, org) => `Zahlungserinnerung: ${inv} von ${org}`,
    digestSubject: (count, org) =>
      `Zahlungserinnerung: ${count} überfällige Rechnungen von ${org}`,
    greeting: (name) => `Hallo ${name},`,
    singleBody: (p) =>
      `dies ist eine Erinnerung, dass Rechnung ${p.invoiceNumber} über ${p.amountFormatted} (fällig am ${p.dueDateFormatted}) noch offen ist.`,
    digestBody: (p) =>
      `Zusammenfassung für ${p.digestCount ?? 2} überfällige Rechnungen über insgesamt ${p.amountFormatted} (älteste Fälligkeit: ${p.dueDateFormatted}).`,
    dueDateLabel: 'Fälligkeitsdatum',
    amountLabel: 'Offener Betrag',
    ctaLabel: 'Rechnung online bezahlen',
    footer: (org) => `Gesendet von ${org} über InvoiceFlow.`,
    whatsapp: (p) =>
      `Hallo ${p.clientName}, freundliche Erinnerung von ${p.organizationName}: Rechnung ${p.invoiceNumber} (${p.amountFormatted}, fällig ${p.dueDateFormatted}). Jetzt zahlen: ${p.payUrl}`,
  },
  es: {
    singleSubject: (inv, org) => `Recordatorio de pago: ${inv} de ${org}`,
    digestSubject: (count, org) =>
      `Recordatorio de pago: ${count} facturas vencidas de ${org}`,
    greeting: (name) => `Hola ${name},`,
    singleBody: (p) =>
      `Le recordamos que la factura ${p.invoiceNumber} por ${p.amountFormatted} (vencimiento ${p.dueDateFormatted}) sigue pendiente de pago.`,
    digestBody: (p) =>
      `Resumen de ${p.digestCount ?? 2} facturas vencidas por un total de ${p.amountFormatted} (vencimiento más antiguo: ${p.dueDateFormatted}).`,
    dueDateLabel: 'Fecha de vencimiento',
    amountLabel: 'Importe pendiente',
    ctaLabel: 'Pagar factura en línea',
    footer: (org) => `Enviado por ${org} mediante InvoiceFlow.`,
    whatsapp: (p) =>
      `Hola ${p.clientName}, recordatorio de ${p.organizationName}: la factura ${p.invoiceNumber} (${p.amountFormatted}, vence ${p.dueDateFormatted}) está pendiente. Pague aquí: ${p.payUrl}`,
  },
  pt: {
    singleSubject: (inv, org) => `Lembrete de pagamento: ${inv} — ${org}`,
    digestSubject: (count, org) =>
      `Lembrete de pagamento: ${count} faturas vencidas — ${org}`,
    greeting: (name) => `Olá ${name},`,
    singleBody: (p) =>
      `Este é um lembrete de que a fatura ${p.invoiceNumber} no valor de ${p.amountFormatted} (vencimento em ${p.dueDateFormatted}) aguarda pagamento.`,
    digestBody: (p) =>
      `Resumo de ${p.digestCount ?? 2} faturas vencidas no total de ${p.amountFormatted} (vencimento mais antigo: ${p.dueDateFormatted}).`,
    dueDateLabel: 'Data de vencimento',
    amountLabel: 'Valor em aberto',
    ctaLabel: 'Pagar fatura online',
    footer: (org) => `Enviado por ${org} via InvoiceFlow.`,
    whatsapp: (p) =>
      `Olá ${p.clientName}, lembrete de ${p.organizationName}: a fatura ${p.invoiceNumber} (${p.amountFormatted}, vence ${p.dueDateFormatted}) está em aberto. Pague aqui: ${p.payUrl}`,
  },
};

export function normalizeLocale(raw?: string | null): SupportedLocale {
  if (!raw) return DEFAULT_LOCALE;
  const base = raw.trim().toLowerCase().split(/[-_]/)[0];
  if (base in LOCALE_COPY) {
    return base as SupportedLocale;
  }
  return DEFAULT_LOCALE;
}

export function buildLocalizedReminderCopy(
  rawLocale: string | null | undefined,
  input: ReminderTemplateInput
): LocalizedReminderCopy {
  const locale = normalizeLocale(rawLocale);
  const pack = LOCALE_COPY[locale];
  const isDigest = Boolean(input.isDigest && (input.digestCount ?? 0) > 1);

  return {
    locale,
    subject: isDigest
      ? pack.digestSubject(input.digestCount ?? 2, input.organizationName)
      : pack.singleSubject(input.invoiceNumber, input.organizationName),
    greeting: pack.greeting(input.clientName || 'there'),
    body: isDigest ? pack.digestBody(input) : pack.singleBody(input),
    dueDateLabel: pack.dueDateLabel,
    amountLabel: pack.amountLabel,
    ctaLabel: pack.ctaLabel,
    footer: pack.footer(input.organizationName),
    whatsappText: pack.whatsapp(input),
  };
}