import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { env } from "../config/env.js";
import { Document } from "../models/Document.js";
import { Order } from "../models/Order.js";
import { Shop } from "../models/Shop.js";
import { calculateOrderPrice } from "./pricingService.js";

type OrderDocumentInput = {
  id: string;
  accessToken: string;
};

type CreateOrderInput = {
  documentId?: string;
  documentIds?: string[];
  accessToken?: string;
  documents?: OrderDocumentInput[];
  customerSessionId: string;
  customerName?: string;
  customerPhone?: string;
  printMode?: "OFFLINE" | "ONLINE";
  idempotencyKey?: string;
  printOptions: {
    colour: boolean;
    paperSize: "A4" | "A3";
    doubleSided: boolean;
    copies: number;
  };
};

export class OrderCapacityError extends Error {
  constructor() {
    super("Shop is currently handling its maximum number of active tokenized orders. Please contact the shopkeeper.");
    this.name = "OrderCapacityError";
  }
}

export class IdempotencyConflictError extends Error {
  constructor() {
    super("This order request key was already used with different order details. Please start a new order.");
    this.name = "IdempotencyConflictError";
  }
}

function isActiveTokenConflict(error: unknown) {
  if (typeof error !== "object" || error === null || !("code" in error) || error.code !== 11000) return false;
  const keyPattern = "keyPattern" in error ? error.keyPattern : undefined;
  if (typeof keyPattern === "object" && keyPattern !== null) {
    return "displayToken" in keyPattern && "shopId" in keyPattern;
  }
  return "message" in error && String(error.message).includes("uniq_active_display_token_per_shop");
}

const tokenHash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

function stableUuid(purpose: string, key: string) {
  const bytes = createHmac("sha256", env.JWT_SECRET)
    .update(`shopqr:${purpose}:${key}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function isDuplicateKey(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === 11000;
}

function responseForOrder(order: {
  orderNumber: string;
  displayToken: string;
  printMode: "OFFLINE" | "ONLINE";
  status: string;
  totalPages: number;
  estimatedPrice: number;
  printOptions: unknown;
  createdAt: Date;
}, confirmationToken: string, trackingToken?: string) {
  return {
    orderNumber: order.orderNumber,
    displayToken: order.displayToken,
    printMode: order.printMode,
    confirmationToken,
    ...(trackingToken ? { trackingToken } : {}),
    status: order.status,
    totalPages: order.totalPages,
    estimatedPrice: order.estimatedPrice,
    printOptions: order.printOptions,
    createdAt: order.createdAt,
  };
}

async function createOrderNumber() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const number = `A${String(randomBytes(4).readUInt32BE(0) % 10000000).padStart(7, "0")}`;
    if (!(await Order.exists({ orderNumber: number }))) return number;
  }
  throw new Error("Could not allocate an order number");
}

export async function createOrder(
  publicShopCode: string,
  input: CreateOrderInput,
) {
  const shop = await Shop.findOne({ publicShopCode, isActive: true })
    .select("_id pricing")
    .lean();
  if (!shop) throw new Error("Shop not found or unavailable");

  const documentRefs = Array.isArray(input.documents)
    ? input.documents
    : Array.isArray(input.documentIds)
      ? input.documentIds.map((id) => ({ id, accessToken: input.accessToken ?? "" }))
      : input.documentId && input.accessToken
        ? [{ id: input.documentId, accessToken: input.accessToken }]
        : [];

  if (documentRefs.length === 0) {
    throw new Error("At least one document is required");
  }
  if (documentRefs.length > Number(process.env.MAX_FILES_PER_ORDER ?? 10)) {
    throw new Error(`You can upload up to ${Number(process.env.MAX_FILES_PER_ORDER ?? 10)} documents in one order`);
  }

  const printMode = input.printMode ?? "OFFLINE";
  const payloadHash = tokenHash(JSON.stringify({
    documents: documentRefs,
    customerSessionId: input.customerSessionId,
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    printMode,
    printOptions: input.printOptions,
  }));
  const idempotencyKeyHash = input.idempotencyKey
    ? tokenHash(input.idempotencyKey)
    : undefined;
  if (idempotencyKeyHash) {
    const priorOrder = await Order.findOne({ idempotencyKeyHash }).lean();
    if (priorOrder) {
      if (priorOrder.idempotencyPayloadHash !== payloadHash) throw new IdempotencyConflictError();
      const confirmationToken = stableUuid("confirmation", input.idempotencyKey!);
      const trackingToken = printMode === "ONLINE"
        ? stableUuid("tracking", input.idempotencyKey!)
        : undefined;
      return responseForOrder(
        priorOrder as Parameters<typeof responseForOrder>[0],
        confirmationToken,
        trackingToken,
      );
    }
  }

  const uniqueDocumentIds = new Set<string>();
  const matchedDocuments = await Promise.all(
    documentRefs.map(async ({ id, accessToken }) => {
      if (!id) throw new Error("Document reference is invalid");

      const document = await Document.findOne({
        _id: id,
        shopId: shop._id,
        expiresAt: { $gt: new Date() },
        ...(accessToken ? { accessTokenHash: tokenHash(accessToken) } : {}),
      })
        .select("_id pageCount")
        .lean();

      if (!document) throw new Error("Document not found or expired");
      if (uniqueDocumentIds.has(String(document._id))) {
        throw new Error("Duplicate document reference detected");
      }
      uniqueDocumentIds.add(String(document._id));
      return document;
    }),
  );

  if (matchedDocuments.length === 0) {
    throw new Error("Document not found or expired");
  }

  const priceBreakdown = calculateOrderPrice({
    documents: matchedDocuments,
    printOptions: input.printOptions,
    shopPricing: shop.pricing,
  });

  const trackingToken = printMode === "ONLINE"
    ? input.idempotencyKey
      ? stableUuid("tracking", input.idempotencyKey)
      : randomUUID()
    : undefined;
  const confirmationToken = input.idempotencyKey
    ? stableUuid("confirmation", input.idempotencyKey)
    : randomUUID();
  const documentIds = matchedDocuments.map((document) => document._id);

  const unavailableOrders = await Order.find({
    shopId: shop._id,
    $or: [
      { tokenReserved: true },
      { tokenReusableAt: { $gt: new Date() } },
    ],
  })
    .select("displayToken")
    .lean();
  const unavailable = new Set(
    unavailableOrders
      .map((order) => order.displayToken)
      .filter((value): value is string => typeof value === "string"),
  );
  const candidates = Array.from({ length: 999 }, (_value, index) =>
    String(index + 1).padStart(3, "0"),
  ).filter((token) => !unavailable.has(token));

  for (const displayToken of candidates) {
    try {
      const order = await Order.create({
        orderNumber: await createOrderNumber(),
        ...(trackingToken ? { trackingTokenHash: tokenHash(trackingToken) } : {}),
        confirmationTokenHash: tokenHash(confirmationToken),
        ...(idempotencyKeyHash ? { idempotencyKeyHash, idempotencyPayloadHash: payloadHash } : {}),
        printMode,
        displayToken,
        tokenReserved: true,
        shopId: shop._id,
        documentId: documentIds[0],
        documentIds,
        documents: documentIds,
        customerSessionId: input.customerSessionId,
        customerName: input.customerName,
        customerPhone: input.customerPhone,
        printOptions: input.printOptions,
        totalPages: priceBreakdown.totalPages,
        estimatedPrice: priceBreakdown.estimatedPrice,
        status: "PENDING",
      });
      return responseForOrder({
        orderNumber: order.orderNumber,
        displayToken,
        printMode,
        status: order.status,
        totalPages: order.totalPages,
        estimatedPrice: order.estimatedPrice,
        printOptions: order.printOptions,
        createdAt: order.createdAt,
      }, confirmationToken, trackingToken);
    } catch (error) {
      if (isActiveTokenConflict(error)) {
        unavailable.add(displayToken);
        continue;
      }
      if (idempotencyKeyHash && isDuplicateKey(error)) {
        const priorOrder = await Order.findOne({ idempotencyKeyHash }).lean();
        if (priorOrder) {
          if (priorOrder.idempotencyPayloadHash !== payloadHash) throw new IdempotencyConflictError();
          const confirmation = stableUuid("confirmation", input.idempotencyKey!);
          const tracking = printMode === "ONLINE"
            ? stableUuid("tracking", input.idempotencyKey!)
            : undefined;
          return responseForOrder(
            priorOrder as Parameters<typeof responseForOrder>[0],
            confirmation,
            tracking,
          );
        }
      }
      throw error;
    }
  }

  throw new OrderCapacityError();
}
