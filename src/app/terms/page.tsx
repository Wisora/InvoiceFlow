import Link from 'next/link';
import { Receipt } from 'lucide-react';
import { SiteFooter } from '@/components/SiteFooter';

export default function TermsPage() {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-slate-800/80 bg-slate-950/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-6 py-4">
          <Link
            href="/"
            className="flex items-center gap-2 text-base font-bold text-slate-50"
          >
            <Receipt className="h-4 w-4 text-emerald-400" />
            <span>InvoiceFlow</span>
          </Link>
          <Link
            href="/dashboard"
            className="text-xs font-medium text-slate-400 transition-colors hover:text-slate-100"
          >
            Back to Workspace
          </Link>
        </div>
      </header>

      <main className="mx-auto w-full max-w-4xl flex-1 space-y-6 px-6 py-12 text-sm leading-relaxed text-slate-300">
        <div>
          <p className="font-mono text-xs text-emerald-400">LEGAL · TERMS OF SERVICE</p>
          <h1 className="mt-1 text-3xl font-bold text-slate-50">
            Terms &amp; Conditions
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            Operated by Wisora Innovations · Contact:{' '}
            <a
              href="mailto:contact@wisorainnovations.com"
              className="text-emerald-400 hover:underline"
            >
              contact@wisorainnovations.com
            </a>
          </p>
        </div>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-slate-100">1. Service Scope</h2>
          <p>
            InvoiceFlow provides software tools for creating invoices, sharing hosted payment links, tracking client payment history, and sending manual or scheduled payment reminders. Wisora Innovations does not act as a bank, escrow agent, or legal collection agency.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-slate-100">2. Subscriptions &amp; Billing</h2>
          <p>
            Paid workspace subscriptions are billed in advance on a monthly or annual basis via Paystack in supported currencies (such as ZAR or USD). Plan quotas—including active invoice limits and features—apply according to your active tier.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-slate-100">3. User Responsibility &amp; Acceptable Use</h2>
          <p>
            You are solely responsible for the accuracy of your invoices, tax/VAT compliance, client contact permissions, and lawful use of automated email and WhatsApp reminders. You must not use InvoiceFlow to send spam, deceptive notices, or unlawful communications.
          </p>
        </section>

        <section className="space-y-2">
          <h2 className="text-base font-semibold text-slate-100">4. Availability &amp; Liability</h2>
          <p>
            Services are provided on an &ldquo;as is&rdquo; and &ldquo;as available&rdquo; basis. To the maximum extent permitted by applicable law, Wisora Innovations is not liable for indirect or consequential damages, missed third-party deliveries, or payment delays caused by external payment gateways or email/messaging providers.
          </p>
        </section>
      </main>

      <SiteFooter compact />
    </div>
  );
}