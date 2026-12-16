import { Router } from "express";
import { z } from "zod";
import { requireShopkeeper } from "../middleware/auth.js";
import { Document } from "../models/Document.js";
import { Order } from "../models/Order.js";
import { Shop } from "../models/Shop.js";
import { storageService } from "../services/storage.js";
import { ok } from "../utils/http.js";
import { requireCsrf } from "../middleware/csrf.js";
import { env } from "../config/env.js";

const router = Router();
const statusSchema = z.object({
  status: z.enum(["ACCEPTED", "PRINTING", "READY", "COMPLETED", "CANCELLED"]),
});
const finalPriceSchema = z.object({
  finalPrice: z.union([z.number(), z.string()]).refine((value) => {
    const numericValue = typeof value === "string" ? Number(value) : value;
    return Number.isFinite(numericValue) && numericValue >= 0 && numericValue <= 10000000;
  }, { message: "Final price must be a valid amount between 0 and 10000000" }).transform((value) => Number(value)),
});
const statuses = [
  "PENDING",
  "ACCEPTED",
  "PRINTING",
  "READY",
  "COMPLETED",
] as const;
const lockedStatuses = new Set(["READY", "COMPLETED"]);

router.use(requireShopkeeper);
router.use(requireCsrf);

router.get("/me/orders", async (req, res, next) => {
  try {
    const shop = await Shop.findOne({ ownerId: req.auth!.userId })
      .select("_id")
      .lean();
    if (!shop)
      return res.status(404).json({
        success: false,
        message: "Create your shop before viewing orders",
      });
    const orders = await Order.find({ shopId: shop._id })
      .select(
        "orderNumber status customerName customerPhone totalPages estimatedPrice finalPrice printOptions documentId documentIds documents printMode displayToken createdAt trackingTokenHash",
      )
      .sort({ createdAt: -1 })
      .limit(100)
      .populate({
        path: "documents documentIds",
        select: "originalName mimeType size pageCount",
      })
      .lean();
    const safeOrders = orders.map((order) => {
      const populatedDocuments = (
        (Array.isArray(order.documents) && order.documents.length > 0
          ? order.documents
          : Array.isArray(order.documentIds)
            ? order.documentIds
            : order.documentId
              ? [order.documentId]
              : []) as unknown[]
      ).filter(
        (
          entry,
        ): entry is {
          _id?: string;
          originalName: string;
          mimeType?: string;
          size?: number;
          pageCount?: number;
        } => {
          if (typeof entry !== "object" || entry === null) return false;
          return (
            "originalName" in entry &&
            typeof (entry as { originalName?: unknown }).originalName ===
              "string"
          );
        },
      );
      const documents = populatedDocuments.map((entry) => ({
        id: (entry as { _id?: string })._id,
        originalName: entry.originalName,
        mimeType: entry.mimeType,
        size: entry.size,
        pageCount: entry.pageCount,
      }));
      const safeOrder: {
        orderNumber: string;
        status: string;
        customerName?: string;
        customerPhone?: string;
        totalPages?: number;
        estimatedPrice: number;
        finalPrice?: number;
        printMode?: string;
        displayToken?: string;
        createdAt?: Date;
        printOptions: unknown;
        document: {
          id?: string;
          originalName: string;
          mimeType?: string;
          size?: number;
          pageCount?: number;
        } | null;
        documents?: Array<{
          originalName: string;
          mimeType?: string;
          size?: number;
          pageCount?: number;
          id?: string;
        }>;
      } = {
        orderNumber: order.orderNumber,
        status: order.status,
        customerName: order.customerName ?? undefined,
        customerPhone: order.customerPhone ?? undefined,
        totalPages: order.totalPages,
        estimatedPrice: order.estimatedPrice,
        finalPrice: order.finalPrice ?? undefined,
        printMode: order.printMode ?? (order.trackingTokenHash ? "ONLINE" : undefined) ?? undefined,
        displayToken: order.displayToken ?? undefined,
        createdAt: order.createdAt,
        printOptions: order.printOptions,
        document: documents[0]
          ? {
              id: documents[0].id,
              originalName: documents[0].originalName,
              size: documents[0].size,
              pageCount: documents[0].pageCount,
            }
          : null,
      };
      if (documents.length > 1) {
        safeOrder.documents = documents;
      }
      return safeOrder;
    });
    return ok(res, { orders: safeOrders });
  } catch (error) {
    return next(error);
  }
});

async function sendDocumentResponse(
  res: import("express").Response,
  document: {
    originalName: string;
    mimeType: string;
    storageKey?: string | null;
    storageName?: string | null;
  },
  disposition: "attachment" | "inline",
) {
  const storageKey = document.storageKey ?? document.storageName;
  if (!storageKey) {
    return res
      .status(404)
      .json({ success: false, message: "Document not found or expired" });
  }

  const file = await storageService.readBuffer(storageKey);
  res.setHeader("Content-Type", document.mimeType);
  res.setHeader(
    "Content-Disposition",
    `${disposition}; filename="${document.originalName}"`,
  );
  res.setHeader("Cache-Control", "private, no-store");
  return res.send(file);
}

router.get("/me/orders/:orderNumber/document", async (req, res, next) => {
  try {
    const shop = await Shop.findOne({ ownerId: req.auth!.userId })
      .select("_id")
      .lean();
    if (!shop)
      return res
        .status(404)
        .json({ success: false, message: "Shop not found" });
    const order = await Order.findOne({
      orderNumber: req.params.orderNumber,
      shopId: shop._id,
    })
      .select("documentId documentIds documents")
      .lean();
    if (!order)
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    const documentIds =
      Array.isArray(order.documents) && order.documents.length > 0
        ? order.documents
        : Array.isArray(order.documentIds) && order.documentIds.length > 0
          ? order.documentIds
          : order.documentId
            ? [order.documentId]
            : [];
    const document =
      documentIds.length > 0
        ? await Document.findOne({
            _id: documentIds[0],
            shopId: shop._id,
            expiresAt: { $gt: new Date() },
          })
            .select("storageKey storageName originalName mimeType")
            .lean()
        : null;
    if (!document)
      return res
        .status(404)
        .json({ success: false, message: "Document not found or expired" });

    return sendDocumentResponse(res, document, "attachment");
  } catch (error) {
    return next(error);
  }
});

router.get("/me/orders/:orderNumber/document/print", async (req, res, next) => {
  try {
    const shop = await Shop.findOne({ ownerId: req.auth!.userId })
      .select("_id")
      .lean();
    if (!shop)
      return res
        .status(404)
        .json({ success: false, message: "Shop not found" });
    const order = await Order.findOne({
      orderNumber: req.params.orderNumber,
      shopId: shop._id,
    })
      .select("documentId documentIds documents")
      .lean();
    if (!order)
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    const documentIds =
      Array.isArray(order.documents) && order.documents.length > 0
        ? order.documents
        : Array.isArray(order.documentIds) && order.documentIds.length > 0
          ? order.documentIds
          : order.documentId
            ? [order.documentId]
            : [];
    const document =
      documentIds.length > 0
        ? await Document.findOne({
            _id: documentIds[0],
            shopId: shop._id,
            expiresAt: { $gt: new Date() },
          })
            .select("storageKey storageName originalName mimeType")
            .lean()
        : null;
    if (!document)
      return res
        .status(404)
        .json({ success: false, message: "Document not found or expired" });

    return sendDocumentResponse(res, document, "inline");
  } catch (error) {
    return next(error);
  }
});

router.get(
  "/me/orders/:orderNumber/documents/:documentId",
  async (req, res, next) => {
    try {
      const shop = await Shop.findOne({ ownerId: req.auth!.userId })
        .select("_id")
        .lean();
      if (!shop) {
        return res
          .status(404)
          .json({ success: false, message: "Shop not found" });
      }

      const order = await Order.findOne({
        orderNumber: req.params.orderNumber,
        shopId: shop._id,
      })
        .select("documentId documentIds documents")
        .lean();

      if (!order) {
        return res
          .status(404)
          .json({ success: false, message: "Order not found" });
      }

      const linkedDocumentIds =
        Array.isArray(order.documents) && order.documents.length > 0
          ? order.documents
          : Array.isArray(order.documentIds) && order.documentIds.length > 0
            ? order.documentIds
            : order.documentId
              ? [order.documentId]
              : [];

      const isAuthorizedDocument = linkedDocumentIds.some(
        (documentId) => String(documentId) === String(req.params.documentId),
      );
      if (!isAuthorizedDocument) {
        return res
          .status(403)
          .json({
            success: false,
            message: "Document not associated with this order",
          });
      }

      const document = await Document.findOne({
        _id: req.params.documentId,
        shopId: shop._id,
        expiresAt: { $gt: new Date() },
      })
        .select("storageKey storageName originalName mimeType")
        .lean();

      if (!document) {
        return res
          .status(404)
          .json({ success: false, message: "Document not found or expired" });
      }

      return sendDocumentResponse(res, document, "attachment");
    } catch (error) {
      return next(error);
    }
  },
);

router.get(
  "/me/orders/:orderNumber/documents/:documentId/print",
  async (req, res, next) => {
    try {
      const shop = await Shop.findOne({ ownerId: req.auth!.userId })
        .select("_id")
        .lean();
      if (!shop) {
        return res
          .status(404)
          .json({ success: false, message: "Shop not found" });
      }

      const order = await Order.findOne({
        orderNumber: req.params.orderNumber,
        shopId: shop._id,
      })
        .select("documentId documentIds documents")
        .lean();

      if (!order) {
        return res
          .status(404)
          .json({ success: false, message: "Order not found" });
      }

      const linkedDocumentIds =
        Array.isArray(order.documents) && order.documents.length > 0
          ? order.documents
          : Array.isArray(order.documentIds) && order.documentIds.length > 0
            ? order.documentIds
            : order.documentId
              ? [order.documentId]
              : [];

      const isAuthorizedDocument = linkedDocumentIds.some(
        (documentId) => String(documentId) === String(req.params.documentId),
      );
      if (!isAuthorizedDocument) {
        return res
          .status(403)
          .json({
            success: false,
            message: "Document not associated with this order",
          });
      }

      const document = await Document.findOne({
        _id: req.params.documentId,
        shopId: shop._id,
        expiresAt: { $gt: new Date() },
      })
        .select("storageKey storageName originalName mimeType")
        .lean();

      if (!document) {
        return res
          .status(404)
          .json({ success: false, message: "Document not found or expired" });
      }

      return sendDocumentResponse(res, document, "inline");
    } catch (error) {
      return next(error);
    }
  },
);

router.patch("/me/orders/:orderNumber/final-price", async (req, res, next) => {
  try {
    const { finalPrice } = finalPriceSchema.parse(req.body);
    const shop = await Shop.findOne({ ownerId: req.auth!.userId })
      .select("_id")
      .lean();
    if (!shop)
      return res
        .status(404)
        .json({ success: false, message: "Shop not found" });

    const order = await Order.findOne({
      orderNumber: req.params.orderNumber,
      shopId: shop._id,
    });
    if (!order)
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    if (order.status === "CANCELLED" || order.status === "COMPLETED")
      return res
        .status(400)
        .json({
          success: false,
          message: "This order can no longer be updated",
        });
    if (lockedStatuses.has(order.status))
      return res
        .status(400)
        .json({
          success: false,
          message: "Final price is locked for this order status",
        });

    order.finalPrice = finalPrice;
    await order.save();
    return ok(res, {
      order: {
        orderNumber: order.orderNumber,
        finalPrice: order.finalPrice,
        estimatedPrice: order.estimatedPrice,
        updatedAt: order.updatedAt,
      },
    });
  } catch (error) {
    return next(error);
  }
});

router.patch("/me/orders/:orderNumber/status", async (req, res, next) => {
  try {
    const { status } = statusSchema.parse(req.body);
    const shop = await Shop.findOne({ ownerId: req.auth!.userId })
      .select("_id")
      .lean();
    if (!shop)
      return res
        .status(404)
        .json({ success: false, message: "Shop not found" });
    const order = await Order.findOne({
      orderNumber: req.params.orderNumber,
      shopId: shop._id,
    });
    if (!order)
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    if (order.status === "CANCELLED" || order.status === "COMPLETED")
      return res.status(400).json({
        success: false,
        message: "This order can no longer be updated",
      });
    if (
      status !== "CANCELLED" &&
      statuses.indexOf(status) <=
        statuses.indexOf(order.status as (typeof statuses)[number])
    )
      return res
        .status(400)
        .json({ success: false, message: "Order status must move forward" });
    order.status = status;
    if (status === "COMPLETED" || status === "CANCELLED") {
      order.tokenReserved = false;
      order.tokenReusableAt = new Date(
        Date.now() + env.DISPLAY_TOKEN_COOLDOWN_MINUTES * 60 * 1000,
      );
    }
    order.statusHistory.push({ status, changedAt: new Date() });
    await order.save();
    return ok(res, {
      order: {
        orderNumber: order.orderNumber,
        status: order.status,
        updatedAt: order.updatedAt,
      },
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
