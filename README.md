<div align="center">
  <img width="1200" height="475" alt="InvoiceFlow Banner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />

  <h1>InvoiceFlow</h1>
  <p><strong>Automated accounts receivable, escalation chasing, and Paystack billing for modern businesses</strong></p>

  <p>
    <a href="https://invoiceflow.wisorainnovations.com">
      <img src="https://img.shields.io/badge/Live%20App-invoiceflow.wisorainnovations.com-10b981?style=for-the-badge" alt="Live App" />
    </a>
    <img src="https://img.shields.io/badge/Build-Passing-22c55e?style=for-the-badge&logo=vercel&logoColor=white" alt="Build Passing" />
    <img src="https://img.shields.io/badge/Payments-Paystack%20(ZAR)-0ea5e9?style=for-the-badge" alt="Paystack ZAR" />
    <img src="https://img.shields.io/badge/Database-Supabase-3ecf8e?style=for-the-badge&logo=supabase&logoColor=white" alt="Supabase" />
    <img src="https://img.shields.io/badge/Email-Resend-111827?style=for-the-badge" alt="Resend" />
  </p>
</div>

---

## Live App & Links

* **Production App:** [https://invoiceflow.wisorainnovations.com](https://invoiceflow.wisorainnovations.com)
* **AI Studio Project:** [https://ai.studio/apps/63a32204-4f62-4260-b6aa-b22d4bcec906](https://ai.studio/apps/63a32204-4f62-4260-b6aa-b22d4bcec906)

---

## Overview

InvoiceFlow helps businesses track receivables, send manual or automated payment reminders, import invoices in bulk via CSV, accept invoice payments, and manage recurring **Starter**, **Growth**, and **Scale** subscriptions in **ZAR** via Paystack.

### Key Features
* **Receivables Dashboard:** Track total outstanding balances, overdue invoices, monthly collections, and 14-day cash forecasts.
* **Manual & Automated Chasing:** Dispatch email reminders via Resend, generate WhatsApp chase links, pause chasing for promised pay dates or disputes, and inspect the reminder audit log.
* **Bulk CSV Import & Hosted Payment Links:** Import clients and invoices in batches and share payment links (`/pay/[invoiceId]`).
* **Tiered Subscription Billing & Quota Enforcement:** Manage monthly and annual Paystack plans (`Starter`, `Growth`, `Scale`) with UI status verification and server-side quota/feature enforcement.

---

## Run Locally

**Prerequisites:** Node.js (v18+ recommended)

1. Install dependencies:
   ```bash
   npm install

   Configure your environment variables in .env.local (Supabase URL/keys, Paystack public/secret & plan codes, Resend API key, and app/cron secrets).

Start the development server:

npm run dev

npm run build

