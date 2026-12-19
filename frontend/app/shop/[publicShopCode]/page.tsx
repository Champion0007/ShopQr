"use client";

import {
  Clock3,
  Eye,
  FileImage,
  FileText,
  MapPin,
  Paperclip,
  Phone,
  Plus,
  Printer,
  Store,
  X,
} from "lucide-react";
import Image from "next/image";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../../../lib/api";

type Shop = {
  shopName: string;
  logo?: string;
  address: string;
  city: string;
  state: string;
  phone: string;
  isActive: boolean;
  pricing: {
    blackWhitePerPage: number;
    colourPerPage: number;
  };
};

type UploadedDocument = {
  id: string;
  originalName: string;
  accessToken: string;
  mimeType: string;
  size: number;
  pageCount?: number;
  previewUrl?: string;
};

const MAX_FILES_PER_ORDER = 10;
const ACCEPTED_FILE_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
];

export default function PublicShopPage() {
  const { publicShopCode } = useParams<{ publicShopCode: string }>();
  const [shop, setShop] = useState<Shop | null>(null);
  const [error, setError] = useState("");
  const [uploadError, setUploadError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [documents, setDocuments] = useState<UploadedDocument[]>([]);
  const [colour, setColour] = useState(false);
  const [paperSize, setPaperSize] = useState<"A4" | "A3">("A4");
  const [doubleSided, setDoubleSided] = useState(false);
  const [copies, setCopies] = useState(1);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [printMode, setPrintMode] = useState<"OFFLINE" | "ONLINE">("OFFLINE");
  const [orderError, setOrderError] = useState("");
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [orderSubmitted, setOrderSubmitted] = useState(false);
  const idempotencyRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api<{ shop: Shop }>(`/public/shops/${encodeURIComponent(publicShopCode)}`)
      .then((value) => setShop(value.shop))
      .catch((cause) => {
        setError(
          cause instanceof ApiError
            ? cause.message
            : "Unable to load this shop",
        );
      });
  }, [publicShopCode]);

  useEffect(() => {
    return () => {
      documents.forEach((document) => {
        if (document.previewUrl) URL.revokeObjectURL(document.previewUrl);
      });
    };
  }, [documents]);

  const groupedDocuments = useMemo(() => {
    const pdfDocuments: UploadedDocument[] = [];
    const imageDocuments: UploadedDocument[] = [];

    documents.forEach((document) => {
      if (document.mimeType === "application/pdf") pdfDocuments.push(document);
      else imageDocuments.push(document);
    });

    return { pdfDocuments, imageDocuments };
  }, [documents]);

  const pageRate = colour ? shop?.pricing.colourPerPage ?? 0 : shop?.pricing.blackWhitePerPage ?? 0;
  const totalPages = documents.reduce((sum, document) => sum + (document.pageCount ?? 1), 0);
  const estimate = totalPages * pageRate * copies;

  async function handleFileSelection(fileList: FileList | null) {
    const validFiles = Array.from(fileList ?? []).filter((file) => {
      if (!ACCEPTED_FILE_TYPES.includes(file.type)) return false;
      if (file.size <= 0 || file.size > 10 * 1024 * 1024) return false;
      return true;
    });

    if (validFiles.length === 0) {
      setUploadError("Only valid PDF, JPG, JPEG, and PNG files up to 10 MB are accepted.");
      return;
    }

    if (documents.length + validFiles.length > MAX_FILES_PER_ORDER) {
      setUploadError(`You can upload up to ${MAX_FILES_PER_ORDER} documents in one order.`);
      return;
    }

    setUploadError("");
    setUploading(true);

    try {
      const uploaded = await Promise.all(
        validFiles.map(async (file) => {
          const form = new FormData();
          form.append("document", file);

          const result = await api<{
            document?: { id: string; originalName: string; accessToken: string; pageCount?: number };
            documents?: Array<{ id: string; originalName: string; accessToken: string; pageCount?: number }>;
          }>(`/public/shops/${encodeURIComponent(publicShopCode)}/documents`, {
            method: "POST",
            body: form,
          });

          const uploadedDocument = result.documents?.[0] ?? result.document;
          if (!uploadedDocument) {
            throw new Error("Upload did not return a valid document reference");
          }

          return {
            id: uploadedDocument.id,
            originalName: uploadedDocument.originalName,
            accessToken: uploadedDocument.accessToken,
            mimeType: file.type,
            size: file.size,
            pageCount: uploadedDocument.pageCount ?? 1,
            previewUrl: file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined,
          } satisfies UploadedDocument;
        }),
      );

      setDocuments((current) => [...current, ...uploaded]);
      setOrderError("");
    } catch (cause) {
      setUploadError(
        cause instanceof ApiError ? cause.message : "Could not upload one or more documents",
      );
    } finally {
      setUploading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  function removeDocument(documentId: string) {
    setDocuments((current) => {
      const match = current.find((entry) => entry.id === documentId);
      if (match?.previewUrl) URL.revokeObjectURL(match.previewUrl);
      return current.filter((entry) => entry.id !== documentId);
    });
  }

  async function submitOrder() {
    if (documents.length === 0) {
      setOrderError("Add at least one document before placing the order.");
      return;
    }

    setOrderError("");
    setCreatingOrder(true);

    try {
      const sessionKey = "shopqr-customer-session";
      const sessionId = localStorage.getItem(sessionKey) ?? crypto.randomUUID();
      localStorage.setItem(sessionKey, sessionId);

      const orderPayload = {
        documents: documents.map((document) => ({
          id: document.id,
          accessToken: document.accessToken,
        })),
        customerSessionId: sessionId,
        customerName: customerName || undefined,
        customerPhone: customerPhone || undefined,
        printMode,
        printOptions: { colour, paperSize, doubleSided, copies },
      };
      const fingerprint = JSON.stringify(orderPayload);
      if (!idempotencyRef.current || idempotencyRef.current.fingerprint !== fingerprint) {
        idempotencyRef.current = { fingerprint, key: crypto.randomUUID() };
      }
      const result = await api<{ order: {
        orderNumber: string;
        displayToken: string;
        printMode: "OFFLINE" | "ONLINE";
        confirmationToken: string;
        trackingToken?: string;
      } }>(
        `/public/shops/${encodeURIComponent(publicShopCode)}/orders`,
        {
          method: "POST",
          body: JSON.stringify({ ...orderPayload, idempotencyKey: idempotencyRef.current.key }),
        },
      );

      idempotencyRef.current = null;
      setOrderSubmitted(true);
      try {
        sessionStorage.setItem("shopqr-order-confirmation", JSON.stringify({
          orderNumber: result.order.orderNumber,
          confirmationToken: result.order.confirmationToken,
          ...(result.order.trackingToken ? { trackingToken: result.order.trackingToken } : {}),
        }));
      } catch {
        setOrderError(`Order ${result.order.orderNumber} was created with token ${result.order.displayToken}, but this browser could not save the confirmation. Do not submit again; please keep the token and contact the shopkeeper if needed.`);
        return;
      }
      window.location.assign("/order/success");
    } catch (cause) {
      setOrderError(cause instanceof ApiError ? cause.message : "Could not create order");
    } finally {
      setCreatingOrder(false);
    }
  }

  if (error) {
    return (
      <EmptyState
        title={error === "Shop not found" ? "Shop not found" : "Could not load shop"}
        message={error}
      />
    );
  }

  if (!shop) {
    return (
      <main className="min-h-screen px-5 py-8">
        <div className="mx-auto max-w-xl animate-pulse space-y-4">
          <div className="h-6 w-24 rounded bg-slate-200" />
          <div className="h-36 rounded-3xl bg-slate-200" />
          <div className="h-32 rounded-2xl bg-slate-200" />
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen px-5 py-8 sm:px-8">
      <div className="mx-auto max-w-xl">
        <header className="flex items-center gap-2 text-sm font-semibold tracking-wide text-indigo-700">
          <Store size={18} aria-hidden="true" /> ShopQR
        </header>

        <section className="mt-8 rounded-3xl bg-indigo-700 p-6 text-white shadow-lg sm:p-8">
          <div className="flex items-start gap-4">
            {shop.logo ? (
              <Image src={shop.logo} alt="" width={64} height={64} unoptimized className="h-16 w-16 rounded-2xl bg-white object-cover" />
            ) : (
              <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-2xl bg-white/15">
                <Printer size={28} aria-hidden="true" />
              </div>
            )}
            <div>
              <p className="text-sm font-medium text-indigo-200">Digital printing services</p>
              <h1 className="mt-1 text-3xl font-bold tracking-tight">{shop.shopName}</h1>
            </div>
          </div>
          <div className="mt-7 flex items-start gap-3 text-indigo-100">
            <MapPin size={19} className="mt-0.5 shrink-0" aria-hidden="true" />
            <p>{shop.address}, {shop.city}, {shop.state}</p>
          </div>
          <div className="mt-3 flex items-center gap-3 text-indigo-100">
            <Phone size={18} aria-hidden="true" />
            <a href={`tel:${shop.phone}`} className="underline-offset-4 hover:underline">
              {shop.phone}
            </a>
          </div>
        </section>

        {!shop.isActive ? null : (
          <fieldset className="mt-5 rounded-2xl border bg-white p-5 shadow-sm">
            <legend className="px-2 text-sm font-semibold">How will you receive your print?</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <ModeOption active={printMode === "OFFLINE"} onClick={() => setPrintMode("OFFLINE")} title="OFFLINE · At shop" description="Show your short token at the counter." />
              <ModeOption active={printMode === "ONLINE"} onClick={() => setPrintMode("ONLINE")} title="ONLINE · Remote order" description="Track your order securely from anywhere." />
            </div>
          </fieldset>
        )}

        {!shop.isActive ? (
          <section className="mt-5 flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-900">
            <Clock3 className="mt-0.5 shrink-0" size={20} aria-hidden="true" />
            <div>
              <h2 className="font-semibold">This shop is currently unavailable.</h2>
              <p className="mt-1 text-sm">Please try again later.</p>
            </div>
          </section>
        ) : (
          <section className="mt-5 rounded-2xl border bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-semibold">Upload your documents</h2>
                <p className="mt-1 text-sm text-slate-600">Select multiple files to print together.</p>
              </div>
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
                {documents.length}/{MAX_FILES_PER_ORDER}
              </span>
            </div>

            <input
              ref={fileInput}
              type="file"
              accept="application/pdf,image/jpeg,image/png"
              multiple
              className="sr-only"
              onChange={(event) => void handleFileSelection(event.target.files)}
            />

            <button
              type="button"
              disabled={uploading || documents.length >= MAX_FILES_PER_ORDER}
              onClick={() => fileInput.current?.click()}
              className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 font-semibold text-white transition hover:bg-indigo-700 disabled:cursor-wait disabled:opacity-60"
            >
              <Plus size={18} aria-hidden="true" />
              {uploading ? "Uploading…" : documents.length > 0 ? "Add more files" : "Upload documents"}
            </button>

            {uploadError && <p role="alert" className="mt-3 text-sm text-red-700">{uploadError}</p>}

            {documents.length > 0 && (
              <div className="mt-6 space-y-5">
                <h3 className="text-base font-semibold">Uploaded Documents ({documents.length})</h3>

                {groupedDocuments.pdfDocuments.length > 0 && (
                  <div>
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">PDF Documents</p>
                    <div className="space-y-3">
                      {groupedDocuments.pdfDocuments.map((document) => (
                        <DocumentRow
                          key={document.id}
                          document={document}
                          onPreview={() => {
                            if (document.previewUrl) {
                              window.open(document.previewUrl, "_blank", "noopener,noreferrer");
                              return;
                            }
                            const previewWindow = window.open("", "_blank", "noopener,noreferrer");
                            previewWindow?.document.write(`<title>${document.originalName}</title><p>PDF preview is not available yet.</p>`);
                          }}
                          onRemove={() => removeDocument(document.id)}
                        />
                      ))}
                    </div>
                  </div>
                )}

                {groupedDocuments.imageDocuments.length > 0 && (
                  <div>
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Images</p>
                    <div className="space-y-3">
                      {groupedDocuments.imageDocuments.map((document) => (
                        <DocumentRow
                          key={document.id}
                          document={document}
                          onPreview={() => {
                            if (document.previewUrl) {
                              window.open(document.previewUrl, "_blank", "noopener,noreferrer");
                            }
                          }}
                          onRemove={() => removeDocument(document.id)}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {documents.length > 0 && (
          <section className="mt-5 rounded-2xl border bg-white p-5 shadow-sm">
            <div className="flex items-center gap-2 text-indigo-700">
              <Paperclip size={18} aria-hidden="true" />
              <h2 className="text-lg font-semibold">Order summary</h2>
            </div>
            <p className="mt-2 text-sm text-slate-600">Documents: {documents.length} files</p>
            <p className="mt-1 text-sm text-slate-600">Total pages: {totalPages}</p>

            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <OptionButton active={!colour} onClick={() => setColour(false)}>B&W</OptionButton>
              <OptionButton active={colour} onClick={() => setColour(true)}>Colour</OptionButton>
            </div>

            <fieldset className="mt-5">
              <legend className="text-sm font-semibold">Paper size</legend>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <OptionButton active={paperSize === "A4"} onClick={() => setPaperSize("A4")}>A4</OptionButton>
                <OptionButton active={paperSize === "A3"} onClick={() => setPaperSize("A3")}>A3</OptionButton>
              </div>
            </fieldset>

            <label className="mt-5 flex cursor-pointer items-center justify-between rounded-xl border p-3">
              <span>
                <span className="block text-sm font-semibold">Double-sided</span>
                <span className="block text-xs text-slate-500">Print on both sides</span>
              </span>
              <input
                type="checkbox"
                checked={doubleSided}
                onChange={(event) => setDoubleSided(event.target.checked)}
                className="h-5 w-5 accent-indigo-600"
              />
            </label>

            <label className="mt-5 block text-sm font-semibold" htmlFor="copies">
              Copies
              <input
                id="copies"
                type="number"
                min="1"
                max="99"
                value={copies}
                onChange={(event) => setCopies(Math.min(99, Math.max(1, Number(event.target.value) || 1)))}
                className="mt-2"
              />
            </label>

            <div className="mt-5 rounded-xl bg-slate-50 p-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm text-slate-500">Estimated total</p>
                  <p className="mt-1 text-2xl font-bold">₹{estimate.toFixed(2)}</p>
                </div>
                <p className="text-right text-xs text-slate-500">Printing options apply to all selected documents.</p>
              </div>
              <p className="mt-3 text-xs text-slate-500">Paper size and single/double-side do not change the price.</p>
            </div>

            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <label className="text-sm font-semibold" htmlFor="customer-name">
                Name (optional)
                <input
                  id="customer-name"
                  value={customerName}
                  onChange={(event) => setCustomerName(event.target.value)}
                  className="mt-2"
                />
              </label>
              <label className="text-sm font-semibold" htmlFor="customer-phone">
                Phone (optional)
                <input
                  id="customer-phone"
                  type="tel"
                  value={customerPhone}
                  onChange={(event) => setCustomerPhone(event.target.value)}
                  className="mt-2"
                />
              </label>
            </div>

            <button
              type="button"
              disabled={creatingOrder || orderSubmitted}
              onClick={() => void submitOrder()}
              className="mt-5 w-full rounded-xl bg-indigo-600 px-4 py-3 font-semibold text-white hover:bg-indigo-700 disabled:cursor-wait disabled:opacity-60"
            >
              {creatingOrder ? "Creating order…" : orderSubmitted ? "Order created" : "Place order"}
            </button>

            {orderError && <p role="alert" className="mt-3 text-sm text-red-700">{orderError}</p>}

          </section>
        )}

        <section className="mt-5 rounded-2xl border bg-white p-5 shadow-sm">
          <h2 className="font-semibold">Printing information</h2>
          <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
            <Price label="B&W / page" value={shop.pricing.blackWhitePerPage} />
            <Price label="Colour / page" value={shop.pricing.colourPerPage} />
          </div>
        </section>

        <p className="py-8 text-center text-xs text-slate-400">Powered by ShopQR</p>
      </div>
    </main>
  );
}

function DocumentRow({
  document,
  onPreview,
  onRemove,
}: {
  document: UploadedDocument;
  onPreview: () => void;
  onRemove: () => void;
}) {
  const isPdf = document.mimeType === "application/pdf";
  const fileSizeLabel = `${(document.size / 1024).toFixed(document.size >= 1024 * 1024 ? 1 : 0)}${document.size >= 1024 * 1024 ? " MB" : " KB"}`;

  return (
    <div className="flex items-center gap-3 rounded-xl border bg-slate-50 p-3">
      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white text-indigo-600">
        {isPdf ? <FileText size={20} aria-hidden="true" /> : <FileImage size={20} aria-hidden="true" />}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-slate-800">{document.originalName}</p>
        <p className="mt-1 text-xs text-slate-500">{fileSizeLabel}</p>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onPreview}
          className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold text-slate-700"
        >
          <Eye size={14} aria-hidden="true" /> Preview
        </button>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${document.originalName}`}
          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-red-200 text-red-600"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function Price({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl bg-slate-50 p-3">
      <p className="text-slate-500">{label}</p>
      <p className="mt-1 font-semibold">₹{value}</p>
    </div>
  );
}

function OptionButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-xl border px-3 py-2.5 text-sm font-semibold ${active ? "border-indigo-600 bg-indigo-50 text-indigo-700" : "text-slate-600 hover:bg-slate-50"}`}
    >
      {children}
    </button>
  );
}

function ModeOption({ active, onClick, title, description }: { active: boolean; onClick: () => void; title: string; description: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-xl border p-3 text-left ${active ? "border-indigo-600 bg-indigo-50" : "hover:bg-slate-50"}`}
    >
      <span className="block font-semibold text-slate-900">{title}</span>
      <span className="mt-1 block text-xs text-slate-600">{description}</span>
    </button>
  );
}

function EmptyState({ title, message }: { title: string; message: string }) {
  return (
    <main className="flex min-h-screen items-center justify-center px-5">
      <section className="w-full max-w-md rounded-3xl border bg-white p-8 text-center shadow-sm">
        <Store className="mx-auto text-indigo-600" size={30} aria-hidden="true" />
        <h1 className="mt-5 text-2xl font-bold">{title}</h1>
        <p className="mt-2 text-slate-600">{message}</p>
      </section>
    </main>
  );
}
