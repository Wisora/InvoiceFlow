"use client";

import { useEffect, useState } from "react";

interface SubscriptionStatusBannerProps {
  statusParam: string | null;
  planTier: string | null | undefined;
  subscriptionStatus: string | null | undefined;
  billingInterval: string | null | undefined;
  onRefresh: () => Promise<void> | void;
  onClearStatusParam: () => void;
}

export function SubscriptionStatusBanner({
  statusParam,
  planTier,
  subscriptionStatus,
  billingInterval,
  onRefresh,
  onClearStatusParam,
}: SubscriptionStatusBannerProps) {
  const [isRefreshing, setIsRefreshing] = useState(false);

  const isActive = subscriptionStatus === "active" && Boolean(planTier);
  const isVerifying = statusParam === "verifying" && !isActive;

  useEffect(() => {
    if (isActive && statusParam === "verifying") {
      onClearStatusParam();
    }
  }, [isActive, statusParam, onClearStatusParam]);

  // Brief automatic poll (up to 4 checks over ~8s) only while returning with ?status=verifying
  useEffect(() => {
    if (!isVerifying) return;

    let attempts = 0;
    const maxAttempts = 4;

    const timer = setInterval(async () => {
      attempts += 1;
      await onRefresh();
      if (attempts >= maxAttempts) {
        clearInterval(timer);
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [isVerifying, onRefresh]);

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setIsRefreshing(false);
    }
  };

  if (isActive && statusParam === "verifying") {
    return (
      <div
        role="status"
        className="mb-6 flex items-center justify-between gap-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200"
      >
        <div>
          <span className="font-semibold text-emerald-100">Subscription active:</span>{" "}
          Your <span className="capitalize">{planTier}</span>{" "}
          {billingInterval ? `(${billingInterval})` : ""} plan is now enabled for this workspace.
        </div>
        <button
          type="button"
          onClick={onClearStatusParam}
          className="text-xs font-medium text-emerald-200 underline hover:text-white"
        >
          Dismiss
        </button>
      </div>
    );
  }

  if (isVerifying) {
    return (
      <div
        role="status"
        className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100"
      >
        <div className="flex items-center gap-3">
          <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-amber-400" />
          <div>
            <p className="font-semibold">Confirming your Paystack subscription...</p>
            <p className="text-xs text-amber-200/80">
              Payment received or completing—waiting for the Paystack webhook to update your workspace plan.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleManualRefresh}
          disabled={isRefreshing}
          className="rounded-lg border border-amber-400/40 bg-amber-400/15 px-3 py-1.5 text-xs font-medium text-amber-100 hover:bg-amber-400/25 disabled:opacity-50"
        >
          {isRefreshing ? "Checking..." : "Refresh Status"}
        </button>
      </div>
    );
  }

  if (subscriptionStatus === "past_due") {
    return (
      <div
        role="alert"
        className="mb-6 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-100"
      >
        <span className="font-semibold">Renewal payment past due:</span> Update your payment method or retry checkout to keep full access to your{" "}
        <span className="capitalize">{planTier || "current"}</span> features.
      </div>
    );
  }

  return null;
}