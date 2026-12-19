"use client";

import { ArrowLeft, CheckCircle2, Clock3, Search, Store } from "lucide-react";
import Link from "next/link";
import {
  FormEvent,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "next/navigation";
import { ApiError, api } from "../../lib/api";

type TrackedOrder = {
  orderNumber: string;
  shopName: string;
  status: string;
  totalPages?: number;
  estimatedPrice: number;
  finalPrice?: number;
  printOptions: {
    colour: boolean;
    paperSize: string;
    doubleSided: boolean;
    copies: number;
  };
  statusHistory: { status: string; changedAt: string }[];
  updatedAt: string;
};
const statusSteps = ["PENDING", "ACCEPTED", "PRINTING", "READY", "COMPLETED"];

export default function TrackPage() {
  return (
    <Suspense
      fallback={
        <main className="min-h-screen p-8 text-center text-slate-600">
          Loading order tracking…
        </main>
      }
    >
      <TrackPageContent />
    </Suspense>
  );
}

function TrackPageContent() {
  const searchParams = useSearchParams();
  const [orderNumber, setOrderNumber] = useState("");
  const [trackingToken, setTrackingToken] = useState("");
  const [order, setOrder] = useState<TrackedOrder | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const lookupInFlight = useRef(false);

  useEffect(() => {
    let linkedOrderNumber = searchParams.get("orderNumber");
    let linkedToken = searchParams.get("trackingToken");
    if (!linkedOrderNumber || !linkedToken) {
      try {
        const raw = sessionStorage.getItem("shopqr-tracking-session");
        if (raw) {
          const session = JSON.parse(raw) as {
            orderNumber?: string;
            trackingToken?: string;
          };
          linkedOrderNumber = session.orderNumber ?? null;
          linkedToken = session.trackingToken ?? null;
        }
      } catch {
        linkedOrderNumber = null;
        linkedToken = null;
      }
    }
    if (linkedOrderNumber) setOrderNumber(linkedOrderNumber);
    if (linkedToken) setTrackingToken(linkedToken);
    if (linkedOrderNumber && linkedToken && !lookupInFlight.current) {
      lookupInFlight.current = true;
      void api<{ order: TrackedOrder }>(
        `/public/orders/${encodeURIComponent(linkedOrderNumber)}?trackingToken=${encodeURIComponent(linkedToken)}`,
      )
        .then((value) => setOrder(value.order))
        .catch(() => undefined)
        .finally(() => {
          lookupInFlight.current = false;
        });
    }
  }, [searchParams]);

  const findOrder = useCallback(
    async (event?: FormEvent) => {
      event?.preventDefault();
      if (lookupInFlight.current) return;
      lookupInFlight.current = true;
      setError("");
      setLoading(true);
      try {
        const value = await api<{ order: TrackedOrder }>(
          `/public/orders/${encodeURIComponent(orderNumber.trim())}?trackingToken=${encodeURIComponent(trackingToken.trim())}`,
        );
        setOrder(value.order);
      } catch (cause) {
        setOrder(null);
        setError(
          cause instanceof ApiError
            ? cause.message
            : "Could not find this order",
        );
      } finally {
        lookupInFlight.current = false;
        setLoading(false);
      }
    },
    [orderNumber, trackingToken],
  );

  useEffect(() => {
    if (!order) return;
    const timer = window.setInterval(() => void findOrder(), 15000);
    return () => window.clearInterval(timer);
  }, [order, findOrder]);

  return (
    <main className="min-h-screen px-5 py-8 sm:px-8">
      <div className="mx-auto max-w-xl">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-sm font-semibold text-indigo-700"
        >
          <ArrowLeft size={16} />
          ShopQR
        </Link>
        <section className="mt-8 rounded-3xl bg-indigo-700 p-6 text-white sm:p-8">
          <Search size={28} aria-hidden="true" />
          <h1 className="mt-4 text-3xl font-bold">Track your print order</h1>
          <p className="mt-2 text-indigo-100">
            Use the order number and tracking token from your confirmation.
          </p>
          <form onSubmit={findOrder} className="mt-6 space-y-3">
            <input
              value={orderNumber}
              onChange={(event) => setOrderNumber(event.target.value)}
              placeholder="Order number, e.g. A0123456"
              required
              className="border-0"
            />
            <input
              value={trackingToken}
              onChange={(event) => setTrackingToken(event.target.value)}
              placeholder="Tracking token"
              required
              className="border-0 font-mono"
            />
            <button
              disabled={loading}
              className="w-full rounded-xl bg-white px-4 py-3 font-semibold text-indigo-700 disabled:opacity-60"
            >
              {loading ? "Checking…" : "Check status"}
            </button>
          </form>
        </section>
        {error && (
          <p
            role="alert"
            className="mt-5 rounded-xl bg-red-50 p-4 text-sm text-red-700"
          >
            {error}
          </p>
        )}
        {order && (
          <section className="mt-5 rounded-2xl border bg-white p-5 shadow-sm">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-sm text-slate-500">
                  Order #{order.orderNumber}
                </p>
                <h2 className="mt-1 text-xl font-bold">{order.shopName}</h2>
              </div>
              <Store className="text-indigo-600" size={24} />
            </div>
            <div className="mt-6 space-y-3">
              {statusSteps.map((step, index) => {
                const event = order.statusHistory.find(
                  (entry) => entry.status === step,
                );
                return (
                  <div key={step} className="flex items-center gap-3">
                    <CheckCircle2
                      size={20}
                      className={
                        statusSteps.indexOf(order.status) >= index
                          ? "text-emerald-600"
                          : "text-slate-300"
                      }
                      aria-hidden="true"
                    />
                    <div>
                      <span
                        className={
                          statusSteps.indexOf(order.status) >= index
                            ? "font-semibold text-slate-900"
                            : "text-slate-400"
                        }
                      >
                        {step}
                      </span>
                      {event && (
                        <p className="text-xs text-slate-400">
                          {new Date(event.changedAt).toLocaleString()}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="mt-6 grid grid-cols-2 gap-3 border-t pt-4 text-sm">
              <p className="text-slate-500">
                Print options
                <br />
                <strong className="text-slate-900">
                  {order.printOptions.colour ? "Colour" : "B&W"},{" "}
                  {order.printOptions.paperSize}, {order.printOptions.copies}{" "}
                  {order.printOptions.copies === 1 ? "copy" : "copies"}
                </strong>
              </p>
              <p className="text-right text-slate-500">
                {order.finalPrice !== undefined
                  ? "Final price"
                  : "Awaiting confirmation"}
                <br />
                <strong className="text-slate-900">
                  ₹{(order.finalPrice ?? order.estimatedPrice).toFixed(2)}
                </strong>
              </p>
            </div>
            <p className="mt-4 flex items-center gap-2 text-xs text-slate-500">
              <Clock3 size={14} />
              Status refreshes automatically
            </p>
          </section>
        )}
      </div>
    </main>
  );
}
