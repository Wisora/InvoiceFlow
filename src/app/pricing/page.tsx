"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { isSupabaseConfigured, supabase } from "@/lib/supabaseClient";
import { PricingSection } from "@/components/PricingSection";
import type { PlanTier } from "@/lib/paystack-plans";

export default function PricingPage() {
  const [userEmail, setUserEmail] = useState("");
  const [organizationId, setOrganizationId] = useState("");
  const [currentTier, setCurrentTier] = useState<PlanTier | null>(null);

  useEffect(() => {
    let active = true;

    async function loadBillingContext() {
      if (!isSupabaseConfigured) return;

      const { data: sessionData } = await supabase.auth.getSession();
      const user = sessionData.session?.user;
      if (!user || !active) return;

      setUserEmail(user.email ?? "");

      const { data: org } = await supabase
        .from("organizations")
        .select("id, plan_tier")
        .eq("owner_id", user.id)
        .limit(1)
        .maybeSingle();

      if (org && active) {
        setOrganizationId(org.id);
        setCurrentTier((org.plan_tier as PlanTier | null) ?? null);
      }
    }

    loadBillingContext();
    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="min-h-screen bg-slate-50">
      <div className="mx-auto max-w-6xl px-4 pt-6 sm:px-6 lg:px-8">
        <Link
          href="/dashboard"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Dashboard</span>
        </Link>
      </div>

      <PricingSection
        userEmail={userEmail}
        organizationId={organizationId}
        currentTier={currentTier}
      />
    </main>
  );
}