"use client";

import { Check, Copy, Store } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "../../../lib/api";

type Confirmation = {
  orderNumber: string;
  displayToken: string;
  printMode: "OFFLINE" | "ONLINE";
  createdAt: string;
  shopName: string;
  publicShopCode: string;
};
type PendingConfirmation = {
  orderNumber: string;
  confirmationToken: string;
  trackingToken?: string;
};

export default function OrderSuccessPage() {
  const router = useRouter();
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [trackingToken, setTrackingToken] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const raw = sessionStorage.getItem("shopqr-order-confirmation");
    if (!raw) {
      setError("Order confirmation is unavailable in this browser session.");
      return;
    }

    let pending: PendingConfirmation;
    try {
      pending = JSON.parse(raw) as PendingConfirmation;
    } catch {
      setError("Order confirmation could not be read. Return to the shop to start again.");
      return;
    }
    if (!pending.orderNumber || !pending.confirmationToken) {
      setError("Order confirmation is incomplete. Return to the shop to start again.");
      return;
    }

    if (pending.trackingToken) setTrackingToken(pending.trackingToken);
    void api<{ order: Confirmation }>(
      `/public/orders/${encodeURIComponent(pending.orderNumber)}/confirmation`,
      {
        method: "POST",
        body: JSON.stringify({ confirmationToken: pending.confirmationToken }),
      },
    )
      .then(({ order }) => {
        if (!/^\d{3}$/.test(order.displayToken) || !["OFFLINE", "ONLINE"].includes(order.printMode)) {
          throw new Error("Order confirmation data is invalid.");
        }
        setConfirmation(order);
      })
      .catch((cause) => setError(cause instanceof Error ? cause.message : "Could not load order confirmation"));
  }, []);

  async function copyToken() {
    if (!confirmation) return;
    try {
      await navigator.clipboard.writeText(confirmation.displayToken);
      setCopied(true);
    } catch {
      setError("Could not copy the token. You can still read it from this page.");
    }
  }

  function trackOrder() {
    if (!confirmation || !trackingToken) return;
    sessionStorage.setItem("shopqr-tracking-session", JSON.stringify({
      orderNumber: confirmation.orderNumber,
      trackingToken,
    }));
    router.push("/track");
  }

  return (
    <main className="min-h-screen px-5 py-10 sm:px-8">
      <section className="mx-auto max-w-lg rounded-3xl border bg-white p-7 text-center shadow-sm sm:p-10">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50 text-emerald-700">
          <Check size={28} aria-hidden="true" />
        </div>
        {confirmation ? (
          <>
            <h1 className="mt-5 text-2xl font-bold text-slate-900">Order placed successfully!</h1>
            <p className="mt-2 text-slate-600">{confirmation.shopName}</p>
            <p className="mt-1 text-xs text-slate-500">Order #{confirmation.orderNumber} · {new Date(confirmation.createdAt).toLocaleString()}</p>
            <p className="mt-7 text-sm font-medium text-slate-600">Your customer display token</p>
            <p className="mt-2 rounded-2xl bg-indigo-50 py-5 font-mono text-6xl font-bold tracking-[0.2em] text-indigo-700" aria-label={`Token ${confirmation.displayToken}`}>
              {confirmation.displayToken}
            </p>
            <p className="mt-4 text-slate-700">
              {confirmation.printMode === "OFFLINE"
                ? "Please show this token at the counter."
                : "Your order is in the shop’s queue. Keep this token for reference."}
            </p>
            <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
              <button type="button" onClick={() => void copyToken()} className="inline-flex items-center justify-center gap-2 rounded-xl border px-4 py-3 font-semibold text-slate-700">
                <Copy size={17} aria-hidden="true" />{copied ? "Copied" : "Copy token"}
              </button>
              {confirmation.printMode === "ONLINE" && trackingToken && (
                <button type="button" onClick={trackOrder} className="rounded-xl bg-emerald-600 px-4 py-3 font-semibold text-white">
                  Track Order
                </button>
              )}
            </div>
            <Link href={`/shop/${encodeURIComponent(confirmation.publicShopCode)}`} className="mt-5 inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 font-semibold text-white">
              <Store size={17} aria-hidden="true" />Back to shop
            </Link>
          </>
        ) : error ? (
          <div className="mt-5">
            <h1 className="text-2xl font-bold text-slate-900">Order confirmation unavailable</h1>
            <p role="alert" className="rounded-xl bg-amber-50 p-4 text-sm text-amber-900">{error}</p>
            <Link href="/" className="mt-5 inline-block rounded-xl bg-indigo-600 px-4 py-3 font-semibold text-white">Return to ShopQR</Link>
          </div>
        ) : (
          <p className="mt-5 text-slate-600">Verifying your order confirmation…</p>
        )}
      </section>
    </main>
  );
}
