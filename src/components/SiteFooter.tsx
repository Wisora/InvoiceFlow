'use client';

import Link from 'next/link';
import { Receipt } from 'lucide-react';

interface SiteFooterProps {
  compact?: boolean;
}

export function SiteFooter({ compact = false }: SiteFooterProps) {
  const year = new Date().getFullYear();

  if (compact) {
    return (
      <footer className="border-t border-slate-800/70 bg-slate-950/70 py-5 text-xs text-slate-500">
        <div className="mx-auto flex max-w-5xl flex-col items-center justify-between gap-3 px-6 sm:flex-row">
          <div className="flex items-center gap-2">
            <Receipt className="h-3.5 w-3.5 text-emerald-400" />
            <span>
              Powered by{' '}
              <Link
                href="/"
                className="font-medium text-slate-300 transition-colors hover:text-emerald-400"
              >
                InvoiceFlow
              </Link>{' '}
              · Built by{' '}
              <a
                href="https://wisorainnovations.com"
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-slate-300 transition-colors hover:text-emerald-400"
              >
                Wisora Innovations
              </a>
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-4 font-mono text-[11px] text-slate-400">
            <Link href="/terms" className="transition-colors hover:text-emerald-400">
              Terms
            </Link>
            <Link href="/privacy" className="transition-colors hover:text-emerald-400">
              Privacy
            </Link>
            <Link href="/refund" className="transition-colors hover:text-emerald-400">
              Refunds
            </Link>
          </div>
        </div>
      </footer>
    );
  }

  return (
    <footer className="border-t border-slate-800/80 bg-slate-950/90 py-10 text-xs text-slate-400">
      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-6">
        <div className="flex flex-col justify-between gap-6 md:flex-row md:items-center">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2 text-sm font-bold text-slate-100">
              <Receipt className="h-4 w-4 text-emerald-400" />
              <span>InvoiceFlow</span>
              <span className="font-normal text-slate-500">
                — © {year} Wisora Innovations. All rights reserved.
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Automated accounts receivable, hosted Paystack checkout, and client payment tracking.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-6 font-mono text-xs text-slate-400">
            <a
              href="https://wisorainnovations.com"
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-emerald-400"
            >
              Wisora Innovations
            </a>
            <a
              href="https://dunningengine.wisorainnovations.com"
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-emerald-400"
            >
              Dunning Engine
            </a>
            <a
              href="mailto:contact@wisorainnovations.com"
              className="transition-colors hover:text-emerald-400"
            >
              contact@wisorainnovations.com
            </a>
          </div>
        </div>

        <div className="flex flex-col items-center justify-between gap-4 border-t border-slate-800/60 pt-6 font-mono text-[11px] text-slate-500 sm:flex-row">
          <div className="flex flex-wrap justify-center gap-6 sm:justify-start">
            <Link href="/terms" className="transition-colors hover:text-emerald-400">
              Terms &amp; Conditions
            </Link>
            <Link href="/privacy" className="transition-colors hover:text-emerald-400">
              Privacy Policy
            </Link>
            <Link href="/refund" className="transition-colors hover:text-emerald-400">
              Refund &amp; Cancellation Policy
            </Link>
          </div>
          <span>ZAR &amp; USD · Powered by Paystack &amp; Supabase</span>
        </div>
      </div>
    </footer>
  );
}