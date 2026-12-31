'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Flag,
  Globe,
  Loader2,
  Lock,
  Receipt,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  formatCurrency,
  formatDate,
  getDaysOverdue,
  getTodayIsoDate,
} from '@/lib/formatters';
import {
  normalizeLocale,
  type SupportedLocale,
} from '@/lib/i18n/invoiceReminders';
import type { Invoice, LineItem } from '@/lib/types';

export type PaymentRailType = 'stripe_connect' | 'paystack' | 'manual_link';

export interface PaymentRailPlan {
  rail: PaymentRailType;
  connectionId: string | null;
  mode: 'test' | 'live';
  currency: string;
  amountMinor: number;
  accountId?: string;
  checkoutUrl?: string | null;
  publicKey?: string;
  reference?: string;
  bankInstructions?: Record<string, string | number | null | undefined>;
}

interface PayApiResponse {
  invoice?: Invoice & {
    client?: (Invoice['client'] & { preferred_locale?: string | null }) | null;
    organization?:
      | (Invoice['organization'] & { default_locale?: string | null })
      | null;
  };
  plan?: PaymentRailPlan;
  ok?: boolean;
  error?: string;
}

type LocalizedInvoice = NonNullable<PayApiResponse['invoice']>;

interface PayPageCopy {
  loading: string;
  unavailableTitle: string;
  unavailableBody: string;
  portalFallback: string;
  stripeRail: string;
  paystackRail: string;
  manualRail: string;
  invoiceRef: string;
  settledLabel: string;
  balanceDueLabel: string;
  paidOn: (date: string) => string;
  cancelled: string;
  overdueBy: (days: number, due: string) => string;
  dueOn: (date: string) => string;
  billedFrom: string;
  billedTo: string;
  issuedOn: (date: string) => string;
  breakdown: string;
  itemCol: string;
  qtyCol: string;
  unitPriceCol: string;
  totalCol: string;
  totalLabel: (currency: string) => string;
  promiseActive: (date: string) => string;
  flaggedIssue: (note: string) => string;
  paidInFull: string;
  referenceLabel: (ref: string) => string;
  cancelledBy: (org: string) => string;
  preparingCheckout: string;
  payStripe: (amount: string) => string;
  viewTransfer: (amount: string) => string;
  payNow: (amount: string) => string;
  settlementTitle: string;
  openExternal: string;
  promiseTitle: string;
  promiseDesc: string;
  commitBtn: string;
  savingBtn: string;
  issueTitle: string;
  issueDesc: (org: string) => string;
  reportIssueBtn: string;
  manualModalTitle: string;
  manualModalDesc: (org: string) => string;
  manualPlaceholder: string;
  cancelBtn: string;
  submitRefBtn: string;
  submittingBtn: string;
  issueModalTitle: string;
  issueModalDesc: string;
  issuePlaceholder: string;
  submitIssueBtn: string;
  paymentConfirmed: (ref: string) => string;
  promiseSaved: (date: string) => string;
  issueSaved: string;
}

const LOCALE_OPTIONS: ReadonlyArray<{ code: SupportedLocale; label: string }> = [
  { code: 'en', label: 'EN' },
  { code: 'af', label: 'AF' },
  { code: 'fr', label: 'FR' },
  { code: 'de', label: 'DE' },
  { code: 'es', label: 'ES' },
  { code: 'pt', label: 'PT' },
];

const PAY_PAGE_COPY: Record<SupportedLocale, PayPageCopy> = {
  en: {
    loading: 'Loading invoice breakdown...',
    unavailableTitle: 'Invoice Unavailable',
    unavailableBody:
      'This payment link is invalid or the invoice could not be retrieved.',
    portalFallback: 'Secured Multi-Rail Portal',
    stripeRail: 'Secured Stripe Connect',
    paystackRail: 'Secured Paystack Checkout',
    manualRail: 'Bank Transfer / Payment Link',
    invoiceRef: 'Invoice Reference',
    settledLabel: 'Amount Settled',
    balanceDueLabel: 'Balance Due',
    paidOn: (date) => `Paid on ${date}`,
    cancelled: 'Cancelled',
    overdueBy: (days, due) =>
      `Overdue by ${days} day${days === 1 ? '' : 's'} (Due ${due})`,
    dueOn: (date) => `Due ${date}`,
    billedFrom: 'Billed From',
    billedTo: 'Billed To',
    issuedOn: (date) => `Issued ${date}`,
    breakdown: 'Itemized Breakdown',
    itemCol: 'Item',
    qtyCol: 'Qty',
    unitPriceCol: 'Unit Price',
    totalCol: 'Total',
    totalLabel: (currency) => `Total (${currency})`,
    promiseActive: (date) =>
      `Scheduled Promise to Pay: ${date} (automated chasers paused)`,
    flaggedIssue: (note) => `Flagged Issue: ${note}`,
    paidInFull: 'Invoice Paid in Full',
    referenceLabel: (ref) => `Reference: ${ref}`,
    cancelledBy: (org) => `This invoice has been cancelled by ${org}.`,
    preparingCheckout: 'Preparing Checkout...',
    payStripe: (amount) => `Pay via Stripe · ${amount}`,
    viewTransfer: (amount) => `View Transfer Details / Log Payment · ${amount}`,
    payNow: (amount) => `Pay Now · ${amount}`,
    settlementTitle: 'Direct Settlement Instructions',
    openExternal: 'Open External Link',
    promiseTitle: 'Promise to Pay Later',
    promiseDesc: 'Commit a scheduled payment date to pause automated reminders.',
    commitBtn: 'Commit',
    savingBtn: 'Saving...',
    issueTitle: 'Discrepancy or PO Question?',
    issueDesc: (org) =>
      `Notify ${org} directly and pause reminders while reviewed.`,
    reportIssueBtn: 'Report an Issue',
    manualModalTitle: 'Submit Payment Reference',
    manualModalDesc: (org) =>
      `Completed an EFT, wire, or external checkout? Enter the reference for ${org} to reconcile.`,
    manualPlaceholder: 'Example: EFT-20261231-8841',
    cancelBtn: 'Cancel',
    submitRefBtn: 'Submit Reference',
    submittingBtn: 'Submitting...',
    issueModalTitle: 'Report an Invoice Issue',
    issueModalDesc:
      'Describe any pricing, PO, or delivery discrepancy. Automated reminders will pause while billing reviews it.',
    issuePlaceholder: 'Example: PO number missing or wrong quantity...',
    submitIssueBtn: 'Submit Issue',
    paymentConfirmed: (ref) => `Payment confirmed (Ref: ${ref}).`,
    promiseSaved: (date) =>
      `Confirmed. Automated reminders are paused until ${date}.`,
    issueSaved:
      'Issue logged and flagged for the billing team. Automated reminders are paused.',
  },
  af: {
    loading: 'Laai faktuurbesonderhede...',
    unavailableTitle: 'Faktuur nie beskikbaar nie',
    unavailableBody:
      'Hierdie betalingskakel is ongeldig of die faktuur kon nie gelaai word nie.',
    portalFallback: 'Beveiligde Betalingsportaal',
    stripeRail: 'Beveiligde Stripe Connect',
    paystackRail: 'Beveiligde Paystack-betaalpunt',
    manualRail: 'Bankoorplasing / Betalingskakel',
    invoiceRef: 'Faktuurverwysing',
    settledLabel: 'Bedrag Betaal',
    balanceDueLabel: 'Saldo Verskuldig',
    paidOn: (date) => `Betaal op ${date}`,
    cancelled: 'Gekanselleer',
    overdueBy: (days, due) =>
      `${days} dag${days === 1 ? '' : 'e'} agterstallig (Verval ${due})`,
    dueOn: (date) => `Verval ${date}`,
    billedFrom: 'Faktuur Van',
    billedTo: 'Faktuur Aan',
    issuedOn: (date) => `Uitreikingsdatum ${date}`,
    breakdown: 'Uiteensetting',
    itemCol: 'Item',
    qtyCol: 'Hvl',
    unitPriceCol: 'Eenheidsprys',
    totalCol: 'Totaal',
    totalLabel: (currency) => `Totaal (${currency})`,
    promiseActive: (date) =>
      `Belowe om te betaal op ${date} (outomatiese herinneringe onderbreek)`,
    flaggedIssue: (note) => `Probleem aangemeld: ${note}`,
    paidInFull: 'Faktuur Volledig Betaal',
    referenceLabel: (ref) => `Verwysing: ${ref}`,
    cancelledBy: (org) => `Hierdie faktuur is deur ${org} gekanselleer.`,
    preparingCheckout: 'Berei betaalpunt voor...',
    payStripe: (amount) => `Betaal via Stripe · ${amount}`,
    viewTransfer: (amount) => `Oorplasingsbesonderhede / Teken aan · ${amount}`,
    payNow: (amount) => `Betaal Nou · ${amount}`,
    settlementTitle: 'Direkte Oorplasingsinstruksies',
    openExternal: 'Maak eksterne skakel oop',
    promiseTitle: 'Belowe om later te betaal',
    promiseDesc:
      'Stel ’n betaaldatum vas om outomatiese herinneringe te onderbreek.',
    commitBtn: 'Bevestig',
    savingBtn: 'Stoor...',
    issueTitle: 'Fout of PO-vraag?',
    issueDesc: (org) =>
      `Stel ${org} in kennis en onderbreek herinneringe tydens hersiening.`,
    reportIssueBtn: 'Meld ’n Probleem',
    manualModalTitle: 'Dien Betalingsverwysing In',
    manualModalDesc: (org) =>
      `Het jy ’n EFT of oorplasing gedoen? Voer die verwysing vir ${org} in.`,
    manualPlaceholder: 'Voorbeeld: EFT-20261231-8841',
    cancelBtn: 'Kanselleer',
    submitRefBtn: 'Dien Verwysing In',
    submittingBtn: 'Dien in...',
    issueModalTitle: 'Meld ’n Faktuurprobleem',
    issueModalDesc:
      'Beskryf enige prys-, PO- of afleweringsverskil. Herinneringe word onderbreek.',
    issuePlaceholder: 'Voorbeeld: PO-nommer ontbreek...',
    submitIssueBtn: 'Dien In',
    paymentConfirmed: (ref) => `Betaling bevestig (Verw: ${ref}).`,
    promiseSaved: (date) =>
      `Bevestig. Outomatiese herinneringe is onderbreek tot ${date}.`,
    issueSaved:
      'Probleem aangeteken vir die finansiespan. Herinneringe is onderbreek.',
  },
  fr: {
    loading: 'Chargement de la facture...',
    unavailableTitle: 'Facture indisponible',
    unavailableBody:
      'Ce lien de paiement est invalide ou la facture est introuvable.',
    portalFallback: 'Portail de paiement sécurisé',
    stripeRail: 'Stripe Connect sécurisé',
    paystackRail: 'Paiement Paystack sécurisé',
    manualRail: 'Virement / Lien de paiement',
    invoiceRef: 'Référence de facture',
    settledLabel: 'Montant réglé',
    balanceDueLabel: 'Solde dû',
    paidOn: (date) => `Payée le ${date}`,
    cancelled: 'Annulée',
    overdueBy: (days, due) =>
      `En retard de ${days} jour${days === 1 ? '' : 's'} (échéance ${due})`,
    dueOn: (date) => `Échéance ${date}`,
    billedFrom: 'Émetteur',
    billedTo: 'Destinataire',
    issuedOn: (date) => `Émise le ${date}`,
    breakdown: 'Détail des lignes',
    itemCol: 'Article',
    qtyCol: 'Qté',
    unitPriceCol: 'Prix unitaire',
    totalCol: 'Total',
    totalLabel: (currency) => `Total (${currency})`,
    promiseActive: (date) =>
      `Promesse de paiement : ${date} (relances suspendues)`,
    flaggedIssue: (note) => `Problème signalé : ${note}`,
    paidInFull: 'Facture réglée intégralement',
    referenceLabel: (ref) => `Référence : ${ref}`,
    cancelledBy: (org) => `Cette facture a été annulée par ${org}.`,
    preparingCheckout: 'Préparation du paiement...',
    payStripe: (amount) => `Payer via Stripe · ${amount}`,
    viewTransfer: (amount) => `Virement / Déclarer un paiement · ${amount}`,
    payNow: (amount) => `Payer maintenant · ${amount}`,
    settlementTitle: 'Instructions de virement',
    openExternal: 'Ouvrir le lien externe',
    promiseTitle: 'Promesse de paiement',
    promiseDesc:
      'Indiquez une date de règlement pour suspendre les relances automatiques.',
    commitBtn: 'Valider',
    savingBtn: 'Enregistrement...',
    issueTitle: 'Écart ou question sur le bon de commande ?',
    issueDesc: (org) =>
      `Informez ${org} et suspendez les relances pendant l’examen.`,
    reportIssueBtn: 'Signaler un problème',
    manualModalTitle: 'Soumettre une référence de paiement',
    manualModalDesc: (org) =>
      `Virement effectué ? Saisissez la référence pour ${org}.`,
    manualPlaceholder: 'Exemple : VIR-20261231-8841',
    cancelBtn: 'Annuler',
    submitRefBtn: 'Envoyer la référence',
    submittingBtn: 'Envoi...',
    issueModalTitle: 'Signaler un problème sur la facture',
    issueModalDesc:
      'Décrivez l’écart constaté. Les relances automatiques seront suspendues.',
    issuePlaceholder: 'Exemple : numéro de bon de commande manquant...',
    submitIssueBtn: 'Envoyer',
    paymentConfirmed: (ref) => `Paiement confirmé (Réf. : ${ref}).`,
    promiseSaved: (date) =>
      `Confirmé. Les relances sont suspendues jusqu’au ${date}.`,
    issueSaved:
      'Problème enregistré pour la comptabilité. Les relances sont suspendues.',
  },
  de: {
    loading: 'Rechnung wird geladen...',
    unavailableTitle: 'Rechnung nicht verfügbar',
    unavailableBody:
      'Dieser Zahlungslink ist ungültig oder die Rechnung wurde nicht gefunden.',
    portalFallback: 'Gesichertes Zahlungsportal',
    stripeRail: 'Gesichertes Stripe Connect',
    paystackRail: 'Gesichertes Paystack-Checkout',
    manualRail: 'Überweisung / Zahlungslink',
    invoiceRef: 'Rechnungsnummer',
    settledLabel: 'Bezahlter Betrag',
    balanceDueLabel: 'Offener Betrag',
    paidOn: (date) => `Bezahlt am ${date}`,
    cancelled: 'Storniert',
    overdueBy: (days, due) =>
      `${days} Tag${days === 1 ? '' : 'e'} überfällig (Fällig ${due})`,
    dueOn: (date) => `Fällig ${date}`,
    billedFrom: 'Rechnungssteller',
    billedTo: 'Rechnungsempfänger',
    issuedOn: (date) => `Ausgestellt am ${date}`,
    breakdown: 'Positionen',
    itemCol: 'Position',
    qtyCol: 'Menge',
    unitPriceCol: 'Einzelpreis',
    totalCol: 'Gesamt',
    totalLabel: (currency) => `Gesamt (${currency})`,
    promiseActive: (date) => `Zahlungszusage: ${date} (Mahnungen pausiert)`,
    flaggedIssue: (note) => `Gemeldetes Problem: ${note}`,
    paidInFull: 'Rechnung vollständig bezahlt',
    referenceLabel: (ref) => `Referenz: ${ref}`,
    cancelledBy: (org) => `Diese Rechnung wurde von ${org} storniert.`,
    preparingCheckout: 'Checkout wird vorbereitet...',
    payStripe: (amount) => `Mit Stripe zahlen · ${amount}`,
    viewTransfer: (amount) => `Überweisungsdaten / Zahlung melden · ${amount}`,
    payNow: (amount) => `Jetzt bezahlen · ${amount}`,
    settlementTitle: 'Überweisungsdaten',
    openExternal: 'Externen Link öffnen',
    promiseTitle: 'Spätere Zahlung zusagen',
    promiseDesc: 'Legen Sie ein Zahlungsdatum fest, um Mahnungen zu pausieren.',
    commitBtn: 'Zusagen',
    savingBtn: 'Speichern...',
    issueTitle: 'Abweichung oder Rückfrage?',
    issueDesc: (org) =>
      `Informieren Sie ${org} und pausieren Sie Mahnungen während der Prüfung.`,
    reportIssueBtn: 'Problem melden',
    manualModalTitle: 'Zahlungsreferenz melden',
    manualModalDesc: (org) =>
      `Überweisung ausgeführt? Referenz für ${org} eingeben.`,
    manualPlaceholder: 'Beispiel: UE-20261231-8841',
    cancelBtn: 'Abbrechen',
    submitRefBtn: 'Referenz senden',
    submittingBtn: 'Senden...',
    issueModalTitle: 'Rechnungsproblem melden',
    issueModalDesc:
      'Beschreiben Sie die Abweichung. Mahnungen werden pausiert.',
    issuePlaceholder: 'Beispiel: Bestellnummer fehlt...',
    submitIssueBtn: 'Meldung senden',
    paymentConfirmed: (ref) => `Zahlung bestätigt (Ref.: ${ref}).`,
    promiseSaved: (date) => `Bestätigt. Mahnungen sind bis ${date} pausiert.`,
    issueSaved:
      'Problem an die Buchhaltung gemeldet. Mahnungen sind pausiert.',
  },
  es: {
    loading: 'Cargando factura...',
    unavailableTitle: 'Factura no disponible',
    unavailableBody:
      'Este enlace de pago no es válido o no se pudo recuperar la factura.',
    portalFallback: 'Portal de pago seguro',
    stripeRail: 'Stripe Connect seguro',
    paystackRail: 'Pago seguro con Paystack',
    manualRail: 'Transferencia / Enlace de pago',
    invoiceRef: 'Referencia de factura',
    settledLabel: 'Importe pagado',
    balanceDueLabel: 'Saldo pendiente',
    paidOn: (date) => `Pagada el ${date}`,
    cancelled: 'Cancelada',
    overdueBy: (days, due) =>
      `Vencida hace ${days} día${days === 1 ? '' : 's'} (vence ${due})`,
    dueOn: (date) => `Vence ${date}`,
    billedFrom: 'Emisor',
    billedTo: 'Cliente',
    issuedOn: (date) => `Emitida el ${date}`,
    breakdown: 'Desglose',
    itemCol: 'Concepto',
    qtyCol: 'Cant.',
    unitPriceCol: 'Precio unit.',
    totalCol: 'Total',
    totalLabel: (currency) => `Total (${currency})`,
    promiseActive: (date) =>
      `Compromiso de pago: ${date} (recordatorios pausados)`,
    flaggedIssue: (note) => `Incidencia reportada: ${note}`,
    paidInFull: 'Factura pagada en su totalidad',
    referenceLabel: (ref) => `Referencia: ${ref}`,
    cancelledBy: (org) => `Esta factura fue cancelada por ${org}.`,
    preparingCheckout: 'Preparando pago...',
    payStripe: (amount) => `Pagar con Stripe · ${amount}`,
    viewTransfer: (amount) => `Datos de transferencia / Registrar · ${amount}`,
    payNow: (amount) => `Pagar ahora · ${amount}`,
    settlementTitle: 'Instrucciones de transferencia',
    openExternal: 'Abrir enlace externo',
    promiseTitle: 'Prometer pago posterior',
    promiseDesc:
      'Indique una fecha programada para pausar los recordatorios automáticos.',
    commitBtn: 'Confirmar',
    savingBtn: 'Guardando...',
    issueTitle: '¿Discrepancia o consulta de OC?',
    issueDesc: (org) =>
      `Notifique a ${org} y pause los recordatorios mientras se revisa.`,
    reportIssueBtn: 'Reportar un problema',
    manualModalTitle: 'Enviar referencia de pago',
    manualModalDesc: (org) =>
      `¿Realizó una transferencia? Ingrese la referencia para ${org}.`,
    manualPlaceholder: 'Ejemplo: TRF-20261231-8841',
    cancelBtn: 'Cancelar',
    submitRefBtn: 'Enviar referencia',
    submittingBtn: 'Enviando...',
    issueModalTitle: 'Reportar problema en la factura',
    issueModalDesc:
      'Describa la discrepancia. Los recordatorios se pausarán.',
    issuePlaceholder: 'Ejemplo: falta número de orden de compra...',
    submitIssueBtn: 'Enviar reporte',
    paymentConfirmed: (ref) => `Pago confirmado (Ref.: ${ref}).`,
    promiseSaved: (date) =>
      `Confirmado. Los recordatorios están pausados hasta el ${date}.`,
    issueSaved:
      'Incidencia registrada para facturación. Recordatorios pausados.',
  },
  pt: {
    loading: 'Carregando fatura...',
    unavailableTitle: 'Fatura indisponível',
    unavailableBody:
      'Este link de pagamento é inválido ou a fatura não pôde ser carregada.',
    portalFallback: 'Portal de pagamento seguro',
    stripeRail: 'Stripe Connect seguro',
    paystackRail: 'Checkout Paystack seguro',
    manualRail: 'Transferência / Link de pagamento',
    invoiceRef: 'Referência da fatura',
    settledLabel: 'Valor pago',
    balanceDueLabel: 'Saldo em aberto',
    paidOn: (date) => `Paga em ${date}`,
    cancelled: 'Cancelada',
    overdueBy: (days, due) =>
      `Vencida há ${days} dia${days === 1 ? '' : 's'} (vence ${due})`,
    dueOn: (date) => `Vence ${date}`,
    billedFrom: 'Emitente',
    billedTo: 'Cliente',
    issuedOn: (date) => `Emitida em ${date}`,
    breakdown: 'Itens da fatura',
    itemCol: 'Item',
    qtyCol: 'Qtd',
    unitPriceCol: 'Preço unit.',
    totalCol: 'Total',
    totalLabel: (currency) => `Total (${currency})`,
    promiseActive: (date) =>
      `Promessa de pagamento: ${date} (lembretes pausados)`,
    flaggedIssue: (note) => `Problema sinalizado: ${note}`,
    paidInFull: 'Fatura paga integralmente',
    referenceLabel: (ref) => `Referência: ${ref}`,
    cancelledBy: (org) => `Esta fatura foi cancelada por ${org}.`,
    preparingCheckout: 'Preparando pagamento...',
    payStripe: (amount) => `Pagar via Stripe · ${amount}`,
    viewTransfer: (amount) => `Dados de transferência / Registrar · ${amount}`,
    payNow: (amount) => `Pagar agora · ${amount}`,
    settlementTitle: 'Instruções de transferência',
    openExternal: 'Abrir link externo',
    promiseTitle: 'Prometer pagamento futuro',
    promiseDesc:
      'Informe uma data prevista para pausar os lembretes automáticos.',
    commitBtn: 'Confirmar',
    savingBtn: 'Salvando...',
    issueTitle: 'Divergência ou dúvida de PO?',
    issueDesc: (org) =>
      `Notifique ${org} e pause os lembretes durante a análise.`,
    reportIssueBtn: 'Reportar problema',
    manualModalTitle: 'Enviar referência de pagamento',
    manualModalDesc: (org) =>
      `Fez uma transferência? Informe a referência para ${org}.`,
    manualPlaceholder: 'Exemplo: TED-20261231-8841',
    cancelBtn: 'Cancelar',
    submitRefBtn: 'Enviar referência',
    submittingBtn: 'Enviando...',
    issueModalTitle: 'Reportar problema na fatura',
    issueModalDesc:
      'Descreva a divergência. Os lembretes serão pausados.',
    issuePlaceholder: 'Exemplo: número de PO ausente...',
    submitIssueBtn: 'Enviar relato',
    paymentConfirmed: (ref) => `Pagamento confirmado (Ref.: ${ref}).`,
    promiseSaved: (date) =>
      `Confirmado. Os lembretes estão pausados até ${date}.`,
    issueSaved:
      'Problema registrado para o financeiro. Lembretes pausados.',
  },
};

const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'JPY',
  'KMF',
  'KRW',
  'MGA',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF',
]);

function normalizeCurrencyCode(raw?: string | null): string {
  const cleaned = (raw ?? 'ZAR').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(cleaned) ? cleaned : 'ZAR';
}

function toMinorUnits(amount: number, currencyCode: string): number {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const multiplier = ZERO_DECIMAL_CURRENCIES.has(currencyCode) ? 1 : 100;
  return Math.round(safeAmount * multiplier);
}

function getRailBadgeLabel(
  plan: PaymentRailPlan | null,
  copy: PayPageCopy
): string {
  if (!plan) return copy.portalFallback;
  if (plan.rail === 'stripe_connect') return copy.stripeRail;
  if (plan.rail === 'paystack') return copy.paystackRail;
  return copy.manualRail;
}

function PublicInvoicePayContent() {
  const params = useParams<{ invoiceId: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const invoiceId = params?.invoiceId?.trim();
  const langOverride = searchParams.get('lang');

  const [invoice, setInvoice] = useState<LocalizedInvoice | null>(null);
  const [paymentPlan, setPaymentPlan] = useState<PaymentRailPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [paying, setPaying] = useState(false);
  const [paymentMessage, setPaymentMessage] = useState<string | null>(null);
  const [showManualModal, setShowManualModal] = useState(false);
  const [manualRef, setManualRef] = useState('');
  const [savingManual, setSavingManual] = useState(false);

  const [promiseDate, setPromiseDate] = useState('');
  const [savingPromise, setSavingPromise] = useState(false);
  const [promiseSavedMsg, setPromiseSavedMsg] = useState<string | null>(null);

  const [showIssueModal, setShowIssueModal] = useState(false);
  const [disputeNote, setDisputeNote] = useState('');
  const [savingDispute, setSavingDispute] = useState(false);
  const [disputeSavedMsg, setDisputeSavedMsg] = useState<string | null>(null);

  const activeLocale: SupportedLocale = normalizeLocale(
    langOverride ||
      invoice?.client?.preferred_locale ||
      invoice?.organization?.default_locale ||
      'en'
  );
  const copy = PAY_PAGE_COPY[activeLocale];

  const handleSelectLocale = useCallback(
    (nextLocale: SupportedLocale) => {
      const nextParams = new URLSearchParams(searchParams.toString());
      nextParams.set('lang', nextLocale);
      router.replace(`?${nextParams.toString()}`, { scroll: false });
    },
    [router, searchParams]
  );

  const loadInvoice = useCallback(async () => {
    if (!invoiceId) return;
    setLoading(true);
    setError(null);

    try {
      const res = await fetch(`/api/pay/${encodeURIComponent(invoiceId)}`, {
        cache: 'no-store',
      });
      const json = (await res.json()) as PayApiResponse;

      if (!res.ok || !json.invoice) {
        setError(json.error || 'Invoice not found.');
        return;
      }

      setInvoice(json.invoice);
      setPaymentPlan(json.plan ?? null);
      setPromiseDate(json.invoice.promised_pay_date || '');
      setDisputeNote(json.invoice.dispute_note || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load invoice.');
    } finally {
      setLoading(false);
    }
  }, [invoiceId]);

  useEffect(() => {
    void loadInvoice();
  }, [loadInvoice]);

  useEffect(() => {
    if (!showIssueModal && !showManualModal) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setShowIssueModal(false);
        setShowManualModal(false);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showIssueModal, showManualModal]);

  async function confirmPaymentOnServer(
    provider: PaymentRailType,
    reference: string,
    connectionId: string | null
  ) {
    if (!invoice) return false;

    const confirmRes = await fetch(
      `/api/pay/${encodeURIComponent(invoice.id)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'confirm_payment',
          provider,
          connection_id: connectionId,
          reference,
        }),
      }
    );
    const confirmJson = (await confirmRes.json()) as PayApiResponse;
    if (!confirmRes.ok) {
      setError(
        confirmJson.error ||
          'Payment was submitted; webhook reconciliation is still pending.'
      );
      return false;
    }

    setPaymentMessage(copy.paymentConfirmed(reference));
    await loadInvoice();
    return true;
  }

  async function startPaystackCheckout(
    currentInvoice: LocalizedInvoice,
    plan: PaymentRailPlan
  ) {
    const currencyCode = normalizeCurrencyCode(currentInvoice.currency);
    const publicKey =
      plan.publicKey?.trim() ||
      process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY?.trim();

    if (!publicKey || publicKey.includes('your_paystack_public_key')) {
      setError(
        'No Paystack public key is configured for this workspace. Use bank transfer or contact billing.'
      );
      setPaying(false);
      return;
    }

    const resetTimer = window.setTimeout(() => {
      setPaying(false);
    }, 60000);

    try {
      const PaystackPop = (await import('@paystack/inline-js')).default;
      const paystack = new PaystackPop();

      const safeInvNum = currentInvoice.invoice_number.replace(
        /[^a-zA-Z0-9.-]/g,
        ''
      );
      const reference = plan.reference || `IF-${safeInvNum}-${Date.now()}`;
      const amountInMinorUnits =
        plan.amountMinor > 0
          ? plan.amountMinor
          : toMinorUnits(Number(currentInvoice.amount), currencyCode);

      paystack.newTransaction({
        key: publicKey,
        email: currentInvoice.client?.email?.trim() || 'billing@invoiceflow.app',
        amount: amountInMinorUnits,
        currency: currencyCode,
        reference,
        metadata: {
          invoice_id: currentInvoice.id,
          invoice_number: currentInvoice.invoice_number,
          connection_id: plan.connectionId,
          locale: activeLocale,
          custom_fields: [
            {
              display_name: 'Invoice Number',
              variable_name: 'invoice_number',
              value: currentInvoice.invoice_number,
            },
          ],
        },
        onSuccess: async (transaction) => {
          window.clearTimeout(resetTimer);
          const finalRef = transaction.reference || reference;
          try {
            await confirmPaymentOnServer('paystack', finalRef, plan.connectionId);
          } finally {
            setPaying(false);
          }
        },
        onCancel: () => {
          window.clearTimeout(resetTimer);
          setPaying(false);
        },
        onError: (err) => {
          window.clearTimeout(resetTimer);
          setError(err.message || 'Paystack checkout encountered an error.');
          setPaying(false);
        },
      });
    } catch (err) {
      window.clearTimeout(resetTimer);
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to initialize Paystack checkout.'
      );
      setPaying(false);
    }
  }

  async function handlePayNow() {
    if (!invoice) return;

    setError(null);
    setPaymentMessage(null);
    setPaying(true);

    try {
      const initRes = await fetch(
        `/api/pay/${encodeURIComponent(invoice.id)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'initiate_payment' }),
        }
      );
      const initJson = (await initRes.json()) as PayApiResponse;
      const plan = initJson.plan ?? paymentPlan;

      if (!initRes.ok || !plan) {
        setError(initJson.error || 'Unable to initialize payment rail.');
        setPaying(false);
        return;
      }

      setPaymentPlan(plan);

      if (plan.rail === 'stripe_connect') {
        if (!plan.checkoutUrl) {
          setError(
            'Stripe Connect checkout link is unavailable for this invoice.'
          );
          setPaying(false);
          return;
        }
        window.location.assign(plan.checkoutUrl);
        return;
      }

      if (plan.rail === 'paystack') {
        await startPaystackCheckout(invoice, plan);
        return;
      }

      if (plan.checkoutUrl) {
        window.open(plan.checkoutUrl, '_blank', 'noopener,noreferrer');
      }
      setShowManualModal(true);
      setPaying(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to start payment.'
      );
      setPaying(false);
    }
  }

  async function handleManualSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!invoice || !manualRef.trim()) return;

    setSavingManual(true);
    setError(null);

    try {
      const ok = await confirmPaymentOnServer(
        'manual_link',
        manualRef.trim(),
        paymentPlan?.connectionId ?? null
      );
      if (ok) {
        setShowManualModal(false);
        setManualRef('');
      }
    } finally {
      setSavingManual(false);
    }
  }

  async function handlePromiseSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!invoice || !promiseDate) return;

    setSavingPromise(true);
    setPromiseSavedMsg(null);
    setError(null);

    try {
      const res = await fetch(`/api/pay/${encodeURIComponent(invoice.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'promise_to_pay',
          promised_pay_date: promiseDate,
        }),
      });
      const json = (await res.json()) as PayApiResponse;

      if (!res.ok) {
        setError(json.error || 'Could not save payment commitment.');
        return;
      }

      setPromiseSavedMsg(copy.promiseSaved(formatDate(promiseDate)));
      await loadInvoice();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error.');
    } finally {
      setSavingPromise(false);
    }
  }

  async function handleIssueSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!invoice || !disputeNote.trim()) return;

    setSavingDispute(true);
    setDisputeSavedMsg(null);
    setError(null);

    try {
      const res = await fetch(`/api/pay/${encodeURIComponent(invoice.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'report_issue',
          dispute_note: disputeNote.trim(),
        }),
      });
      const json = (await res.json()) as PayApiResponse;

      if (!res.ok) {
        setError(json.error || 'Could not submit issue report.');
        return;
      }

      setDisputeSavedMsg(copy.issueSaved);
      setShowIssueModal(false);
      await loadInvoice();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error.');
    } finally {
      setSavingDispute(false);
    }
  }

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center px-4">
        <div className="glass-panel flex items-center gap-3 rounded-xl px-5 py-4 text-sm text-slate-300">
          <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
          <span>{copy.loading}</span>
        </div>
      </main>
    );
  }

  if (!invoice) {
    return (
      <main className="flex min-h-screen items-center justify-center px-4">
        <div className="glass-panel max-w-md rounded-2xl p-8 text-center">
          <AlertTriangle className="mx-auto mb-3 h-8 w-8 text-amber-400" />
          <h1 className="text-lg font-semibold text-slate-100">
            {copy.unavailableTitle}
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-slate-400">
            {error || copy.unavailableBody}
          </p>
        </div>
      </main>
    );
  }

  const currencyCode = normalizeCurrencyCode(invoice.currency);
  const formattedAmount = formatCurrency(Number(invoice.amount), currencyCode);
  const lineItems: LineItem[] =
    Array.isArray(invoice.line_items) && invoice.line_items.length > 0
      ? invoice.line_items
      : [
          {
            description: invoice.description,
            quantity: 1,
            unit_price: Number(invoice.amount),
          },
        ];

  const isPaid = invoice.status === 'paid';
  const isCancelled = invoice.status === 'cancelled';
  const daysOver = getDaysOverdue(invoice.due_date);
  const activeRail = paymentPlan?.rail ?? 'paystack';
  const bankEntries = Object.entries(paymentPlan?.bankInstructions ?? {}).filter(
    ([, v]) => v !== null && v !== undefined && String(v).trim() !== ''
  );

  return (
    <main className="mx-auto min-h-screen max-w-3xl px-4 py-10 sm:px-6">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 text-sm font-semibold text-slate-200">
          <Receipt className="h-4 w-4 text-emerald-400" />
          <span>{invoice.organization?.name || 'InvoiceFlow Billing'}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-400">
          <div className="flex items-center gap-1.5">
            <Lock className="h-3.5 w-3.5 text-emerald-400" />
            <span>{getRailBadgeLabel(paymentPlan, copy)}</span>
          </div>

          <div
            role="group"
            aria-label="Language"
            className="flex items-center gap-0.5 rounded-lg border border-slate-800 bg-slate-950/70 p-0.5"
          >
            <Globe className="mx-1.5 h-3 w-3 text-slate-500" />
            {LOCALE_OPTIONS.map((opt) => {
              const isActive = activeLocale === opt.code;
              return (
                <button
                  key={opt.code}
                  type="button"
                  onClick={() => handleSelectLocale(opt.code)}
                  aria-pressed={isActive}
                  className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold transition-colors ${
                    isActive
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-5 flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {paymentMessage && (
        <div className="mb-5 flex items-center gap-2.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
          <span>{paymentMessage}</span>
        </div>
      )}

      {promiseSavedMsg && (
        <div className="mb-5 flex items-center gap-2.5 rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-xs text-sky-200">
          <CalendarClock className="h-4 w-4 shrink-0 text-sky-400" />
          <span>{promiseSavedMsg}</span>
        </div>
      )}

      {disputeSavedMsg && (
        <div className="mb-5 flex items-center gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
          <Flag className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <span>{disputeSavedMsg}</span>
        </div>
      )}

      <article className="glass-panel overflow-hidden rounded-2xl shadow-2xl shadow-black/40">
        <div className="flex flex-col justify-between gap-4 border-b border-slate-800/80 px-6 py-6 sm:flex-row sm:items-start">
          <div>
            <p className="text-xs font-medium text-slate-400">
              {copy.invoiceRef}
            </p>
            <h1 className="mt-1 font-mono text-2xl font-bold text-slate-50">
              {invoice.invoice_number}
            </h1>
            <p className="mt-1 text-sm text-slate-300">{invoice.description}</p>
          </div>

          <div className="text-left sm:text-right">
            <p className="text-xs font-medium text-slate-400">
              {isPaid ? copy.settledLabel : copy.balanceDueLabel}
            </p>
            <div className="mt-1 font-mono text-3xl font-bold tabular-nums text-slate-50">
              {formattedAmount}
            </div>
            <div className="mt-1.5 text-xs">
              {isPaid ? (
                <span className="inline-flex items-center gap-1 font-semibold text-emerald-400">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {copy.paidOn(formatDate(invoice.paid_at))}
                </span>
              ) : isCancelled ? (
                <span className="font-semibold text-slate-400">
                  {copy.cancelled}
                </span>
              ) : daysOver > 0 ? (
                <span className="font-mono font-semibold tabular-nums text-rose-400">
                  {copy.overdueBy(daysOver, formatDate(invoice.due_date))}
                </span>
              ) : (
                <span className="font-mono tabular-nums text-slate-300">
                  {copy.dueOn(formatDate(invoice.due_date))}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 border-b border-slate-800/80 bg-slate-950/40 px-6 py-5 sm:grid-cols-2">
          <div>
            <p className="text-xs font-medium text-slate-500">
              {copy.billedFrom}
            </p>
            <p className="mt-1 text-sm font-semibold text-slate-100">
              {invoice.organization?.name || 'Vendor'}
            </p>
            {invoice.organization?.contact_email && (
              <p className="text-xs text-slate-400">
                {invoice.organization.contact_email}
              </p>
            )}
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">
              {copy.billedTo}
            </p>
            <p className="mt-1 text-sm font-semibold text-slate-100">
              {invoice.client?.name}
              {invoice.client?.company ? ` — ${invoice.client.company}` : ''}
            </p>
            <p className="text-xs text-slate-400">{invoice.client?.email}</p>
            <p className="mt-1 font-mono text-[11px] tabular-nums text-slate-500">
              {copy.issuedOn(formatDate(invoice.issue_date))}
            </p>
          </div>
        </div>

        <div className="px-6 py-5">
          <h2 className="mb-3 text-xs font-semibold text-slate-400">
            {copy.breakdown}
          </h2>
          <div className="overflow-hidden rounded-xl border border-slate-800/80">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800/80 bg-slate-950/60 text-slate-400">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{copy.itemCol}</th>
                  <th className="px-4 py-2.5 text-right font-medium">
                    {copy.qtyCol}
                  </th>
                  <th className="px-4 py-2.5 text-right font-medium">
                    {copy.unitPriceCol}
                  </th>
                  <th className="px-4 py-2.5 text-right font-medium">
                    {copy.totalCol}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {lineItems.map((item, idx) => (
                  <tr key={`${item.description}-${idx}`}>
                    <td className="px-4 py-3 text-slate-200">
                      {item.description}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-300">
                      {item.quantity}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-300">
                      {formatCurrency(Number(item.unit_price), currencyCode)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-slate-100">
                      {formatCurrency(
                        Number(item.quantity) * Number(item.unit_price),
                        currencyCode
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t border-slate-800 bg-slate-950/70">
                <tr>
                  <td
                    colSpan={3}
                    className="px-4 py-3 text-right font-semibold text-slate-300"
                  >
                    {copy.totalLabel(currencyCode)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-sm font-bold tabular-nums text-emerald-400">
                    {formattedAmount}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>

        {!isPaid && (invoice.promised_pay_date || invoice.dispute_note) && (
          <div className="space-y-2 border-t border-slate-800/80 bg-slate-950/30 px-6 py-4 text-xs">
            {invoice.promised_pay_date && (
              <div className="flex items-center gap-2 text-sky-300">
                <CalendarClock className="h-4 w-4 shrink-0" />
                <span>
                  {copy.promiseActive(formatDate(invoice.promised_pay_date))}
                </span>
              </div>
            )}
            {invoice.dispute_note && (
              <div className="flex items-start gap-2 text-amber-300">
                <Flag className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{copy.flaggedIssue(invoice.dispute_note)}</span>
              </div>
            )}
          </div>
        )}

        <div className="border-t border-slate-800/80 bg-slate-950/60 px-6 py-6">
          {isPaid ? (
            <div className="flex flex-col items-center justify-between gap-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-5 sm:flex-row">
              <div className="flex items-center gap-3">
                <CheckCircle2 className="h-6 w-6 shrink-0 text-emerald-400" />
                <div>
                  <p className="text-sm font-semibold text-emerald-100">
                    {copy.paidInFull}
                  </p>
                  <p className="font-mono text-xs text-emerald-300/80">
                    {copy.referenceLabel(
                      invoice.paystack_reference || 'Recorded Offline'
                    )}
                  </p>
                </div>
              </div>
              <span className="font-mono text-xs tabular-nums text-emerald-200">
                {formatDate(invoice.paid_at)}
              </span>
            </div>
          ) : isCancelled ? (
            <p className="text-center text-xs text-slate-400">
              {copy.cancelledBy(invoice.organization?.name || 'the vendor')}
            </p>
          ) : (
            <div className="space-y-5">
              <button
                type="button"
                disabled={paying}
                onClick={handlePayNow}
                className="flex w-full items-center justify-center gap-2.5 rounded-xl bg-emerald-500 px-6 py-3.5 text-sm font-bold text-slate-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {paying ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : activeRail === 'manual_link' ? (
                  <Building2 className="h-4 w-4" />
                ) : (
                  <CreditCard className="h-4 w-4" />
                )}
                <span>
                  {paying
                    ? copy.preparingCheckout
                    : activeRail === 'stripe_connect'
                      ? copy.payStripe(formattedAmount)
                      : activeRail === 'manual_link'
                        ? copy.viewTransfer(formattedAmount)
                        : copy.payNow(formattedAmount)}
                </span>
              </button>

              {activeRail === 'manual_link' &&
                (paymentPlan?.checkoutUrl || bankEntries.length > 0) && (
                  <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-200">
                        {copy.settlementTitle}
                      </span>
                      {paymentPlan?.checkoutUrl && (
                        <a
                          href={paymentPlan.checkoutUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-medium text-emerald-400 hover:text-emerald-300"
                        >
                          <span>{copy.openExternal}</span>
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                    {bankEntries.length > 0 && (
                      <dl className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {bankEntries.map(([key, value]) => (
                          <div
                            key={key}
                            className="rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2"
                          >
                            <dt className="text-[11px] capitalize text-slate-500">
                              {key.replaceAll('_', ' ')}
                            </dt>
                            <dd className="mt-0.5 font-mono text-slate-200">
                              {String(value)}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </div>
                )}

              <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-2">
                <form
                  onSubmit={handlePromiseSubmit}
                  className="rounded-xl border border-slate-800 bg-slate-900/50 p-4"
                >
                  <label
                    htmlFor="promise-date"
                    className="flex items-center gap-1.5 text-xs font-semibold text-slate-200"
                  >
                    <CalendarClock className="h-3.5 w-3.5 text-sky-400" />
                    <span>{copy.promiseTitle}</span>
                  </label>
                  <p className="mt-1 text-[11px] text-slate-400">
                    {copy.promiseDesc}
                  </p>
                  <div className="mt-3 flex gap-2">
                    <input
                      id="promise-date"
                      type="date"
                      min={getTodayIsoDate()}
                      required
                      value={promiseDate}
                      onChange={(e) => setPromiseDate(e.target.value)}
                      className="w-full rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-500/60 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={savingPromise || !promiseDate}
                      className="whitespace-nowrap rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-100 transition-colors hover:bg-slate-700 disabled:opacity-50"
                    >
                      {savingPromise ? copy.savingBtn : copy.commitBtn}
                    </button>
                  </div>
                </form>

                <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-900/50 p-4">
                  <div>
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                      <Flag className="h-3.5 w-3.5 text-amber-400" />
                      <span>{copy.issueTitle}</span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-400">
                      {copy.issueDesc(
                        invoice.organization?.name || 'billing'
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowIssueModal(true)}
                    className="mt-3 w-full rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-semibold text-slate-200 transition-colors hover:bg-slate-700"
                  >
                    {copy.reportIssueBtn}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </article>

      {showManualModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="manual-payment-title"
        >
          <div className="glass-panel w-full max-w-md rounded-2xl bg-slate-950/95 p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2
                id="manual-payment-title"
                className="text-base font-semibold text-slate-50"
              >
                {copy.manualModalTitle}
              </h2>
              <button
                type="button"
                onClick={() => setShowManualModal(false)}
                aria-label={copy.cancelBtn}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              {copy.manualModalDesc(invoice.organization?.name || 'billing')}
            </p>
            <form onSubmit={handleManualSubmit} className="mt-4 space-y-4">
              <input
                type="text"
                required
                minLength={3}
                value={manualRef}
                onChange={(e) => setManualRef(e.target.value)}
                placeholder={copy.manualPlaceholder}
                className="w-full rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2.5 font-mono text-xs text-slate-100 placeholder:text-slate-600 focus:border-emerald-500/60 focus:outline-none"
              />
              <div className="flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowManualModal(false)}
                  className="rounded-xl border border-slate-800 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800/60"
                >
                  {copy.cancelBtn}
                </button>
                <button
                  type="submit"
                  disabled={savingManual || manualRef.trim().length < 3}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  {savingManual && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  <span>
                    {savingManual ? copy.submittingBtn : copy.submitRefBtn}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showIssueModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="issue-modal-title"
        >
          <div className="glass-panel w-full max-w-md rounded-2xl bg-slate-950/95 p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2
                id="issue-modal-title"
                className="text-base font-semibold text-slate-50"
              >
                {copy.issueModalTitle}
              </h2>
              <button
                type="button"
                onClick={() => setShowIssueModal(false)}
                aria-label={copy.cancelBtn}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1 text-xs text-slate-400">{copy.issueModalDesc}</p>
            <form onSubmit={handleIssueSubmit} className="mt-4 space-y-4">
              <textarea
                required
                rows={4}
                value={disputeNote}
                onChange={(e) => setDisputeNote(e.target.value)}
                placeholder={copy.issuePlaceholder}
                className="w-full rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2.5 text-xs text-slate-100 placeholder:text-slate-600 focus:border-amber-500/60 focus:outline-none"
              />
              <div className="flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowIssueModal(false)}
                  className="rounded-xl border border-slate-800 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800/60"
                >
                  {copy.cancelBtn}
                </button>
                <button
                  type="submit"
                  disabled={savingDispute || !disputeNote.trim()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
                >
                  {savingDispute && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  <span>
                    {savingDispute ? copy.submittingBtn : copy.submitIssueBtn}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </main>
  );
}

export default function PublicInvoicePayPage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center px-4">
          <div className="glass-panel flex items-center gap-3 rounded-xl px-5 py-4 text-sm text-slate-300">
            <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
            <span>Loading invoice breakdown...</span>
          </div>
        </main>
      }
    >
      <PublicInvoicePayContent />
    </Suspense>
  );
}