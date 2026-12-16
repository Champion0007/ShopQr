"use client";

import { Check, FileText, Printer, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../lib/api";

type DocumentRef = {
  id?: string;
  originalName: string;
  mimeType?: string;
  size?: number;
  pageCount?: number;
};

type Order = {
  orderNumber: string;
  status: string;
  printMode?: "OFFLINE" | "ONLINE";
  displayToken?: string;
  createdAt?: string;
  customerName?: string;
  customerPhone?: string;
  estimatedPrice: number;
  finalPrice?: number;
  printOptions: { colour: boolean; paperSize: "A4" | "A3"; doubleSided: boolean; copies: number };
  document: DocumentRef | null;
  documents?: DocumentRef[];
};

export function OrdersPanel() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [updating, setUpdating] = useState("");
  const [printing, setPrinting] = useState("");

  async function loadOrders() {
    try {
      setError("");
      const value = await api<{ orders: Order[] }>("/shops/me/orders");
      setOrders(value.orders);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load orders");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadOrders();
    const timer = window.setInterval(() => void loadOrders(), 10000);
    return () => window.clearInterval(timer);
  }, []);

  async function updateStatus(orderNumber: string, status: string) {
    setUpdating(orderNumber);
    try {
      await api(`/shops/me/orders/${encodeURIComponent(orderNumber)}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      await loadOrders();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update order");
    } finally {
      setUpdating("");
    }
  }

  async function updateFinalPrice(orderNumber: string, finalPrice: number) {
    setUpdating(orderNumber);
    try {
      await api(`/shops/me/orders/${encodeURIComponent(orderNumber)}/final-price`, {
        method: "PATCH",
        body: JSON.stringify({ finalPrice }),
      });
      await loadOrders();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update final price");
    } finally {
      setUpdating("");
    }
  }

  async function print(order: Order, document?: DocumentRef) {
    const targetDocument = document ?? order.document;
    const printPath = targetDocument?.id
      ? `/shops/me/orders/${encodeURIComponent(order.orderNumber)}/documents/${encodeURIComponent(targetDocument.id)}/print`
      : `/shops/me/orders/${encodeURIComponent(order.orderNumber)}/document/print`;
    const fullUrl = `${process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:5000/api"}${printPath}`;
    setPrinting(`${order.orderNumber}:${targetDocument?.id ?? "single"}`);

    try {
      const popup = window.open(fullUrl, "_blank", "noopener,noreferrer");
      if (!popup) {
        throw new Error("Your browser blocked the print popup.");
      }

      const triggerPrint = () => {
        try {
          popup.focus();
          popup.print();
        } catch {
          // The browser may block immediate print calls; the viewer still opens.
        }
      };

      if (popup.document.readyState === "complete") {
        triggerPrint();
      } else {
        popup.addEventListener("load", triggerPrint, { once: true });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open the print preview");
    } finally {
      setPrinting("");
    }
  }

  return (
    <section className="rounded-2xl border bg-white p-5 shadow-sm">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">Order inbox</h2>
          <p className="mt-1 text-sm text-slate-600">New orders refresh automatically.</p>
        </div>
        <button
          type="button"
          onClick={() => void loadOrders()}
          className="inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium text-slate-600"
        >
          <RefreshCw size={16} />
          Refresh
        </button>
      </div>

      {error && (
        <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      )}

      {loading ? (
        <p className="mt-6 text-sm text-slate-500">Loading orders…</p>
      ) : orders.length === 0 ? (
        <div className="mt-6 rounded-xl bg-slate-50 p-6 text-center">
          <FileText className="mx-auto text-slate-400" size={28} />
          <p className="mt-2 font-medium">No orders yet</p>
          <p className="mt-1 text-sm text-slate-500">Orders placed by customers will appear here.</p>
        </div>
      ) : (
        <div className="mt-5 space-y-3">
          {orders.map((order) => (
            <OrderCard
              key={order.orderNumber}
              order={order}
              updating={updating === order.orderNumber}
              printing={printing.startsWith(`${order.orderNumber}:`)}
              onUpdate={updateStatus}
              onConfirmFinalPrice={updateFinalPrice}
              onPrint={print}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function OrderCard({
  order,
  updating,
  printing,
  onUpdate,
  onConfirmFinalPrice,
  onPrint,
}: {
  order: Order;
  updating: boolean;
  printing: boolean;
  onUpdate: (orderNumber: string, status: string) => Promise<void>;
  onConfirmFinalPrice: (orderNumber: string, finalPrice: number) => Promise<void>;
  onPrint: (order: Order, document?: DocumentRef) => Promise<void>;
}) {
  const nextStatus =
    order.status === "PENDING"
      ? "ACCEPTED"
      : order.status === "ACCEPTED"
        ? "PRINTING"
        : order.status === "PRINTING"
          ? "READY"
          : order.status === "READY"
            ? "COMPLETED"
            : "";
  const documents = order.documents && order.documents.length > 0 ? order.documents : order.document ? [order.document] : [];
  const hasFinalPrice = typeof order.finalPrice === "number";
  const displayedPrice = hasFinalPrice ? order.finalPrice! : order.estimatedPrice;

  return (
    <article className="rounded-xl border p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-semibold">#{order.orderNumber}</p>
          <p className="mt-1 text-sm font-semibold text-indigo-700">
            {order.displayToken ? `Token: ${order.displayToken}` : "Token: —"}
            <span className="ml-3 text-slate-600">Mode: {order.printMode ?? "LEGACY"}</span>
          </p>
          {order.createdAt && <p className="mt-1 text-xs text-slate-500">Created: {new Date(order.createdAt).toLocaleString()}</p>}
          <div className="mt-1 flex items-center gap-2 text-sm text-slate-600">
            <FileText size={15} />
            <span>
              {documents.length > 0 ? `${documents.length} document${documents.length > 1 ? "s" : ""}` : "Document unavailable"}
            </span>
          </div>
        </div>
        <span className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700">{order.status}</span>
      </div>

      <div className="mt-4 grid gap-2 text-sm text-slate-600 sm:grid-cols-4">
        <span>{order.printOptions.colour ? "Colour" : "B&W"}</span>
        <span>{order.printOptions.paperSize}</span>
        <span>{order.printOptions.doubleSided ? "Double-sided" : "Single-sided"}</span>
        <span>
          {order.printOptions.copies} {order.printOptions.copies === 1 ? "copy" : "copies"}
        </span>
      </div>

      {documents.length > 0 && (
        <div className="mt-4 space-y-2 rounded-xl bg-slate-50 p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Documents</p>
          {documents.map((document) => (
            <div
              key={document.id ?? document.originalName}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-white px-3 py-2"
            >
              <span className="min-w-0 truncate text-sm text-slate-700">{document.originalName}</span>
              <button
                type="button"
                disabled={printing || !document.id}
                onClick={() => void onPrint(order, document)}
                className="inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-semibold text-slate-700 disabled:opacity-60"
              >
                <Printer size={14} />
                {printing ? "Opening…" : "Print now"}
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-3">
        <div className="text-sm">
          <div className="font-medium text-slate-600">
            {hasFinalPrice ? "Final price" : "Awaiting confirmation"}
          </div>
          <span className="font-semibold text-slate-900">₹{displayedPrice.toFixed(2)}</span>
          {order.customerName && <span className="ml-3 text-slate-500">{order.customerName}</span>}
          {order.customerPhone && (
            <a href={`tel:${order.customerPhone}`} className="ml-3 text-slate-500 underline">
              {order.customerPhone}
            </a>
          )}
        </div>

        <div className="flex items-center gap-2">
          {!hasFinalPrice && order.status !== "READY" && order.status !== "COMPLETED" && (
            <button
              type="button"
              disabled={updating}
              onClick={() => void onConfirmFinalPrice(order.orderNumber, order.estimatedPrice)}
              className="inline-flex items-center gap-2 rounded-lg border border-emerald-700 bg-emerald-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60"
            >
              {updating ? "Updating…" : "Confirm estimated"}
            </button>
          )}
          {nextStatus && (
            <button
              type="button"
              disabled={updating}
              onClick={() => void onUpdate(order.orderNumber, nextStatus)}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60"
            >
              {updating ? "Updating…" : `Mark ${nextStatus}`}
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
