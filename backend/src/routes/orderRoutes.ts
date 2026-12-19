import { Router } from "express";
import { z } from "zod";
import { createOrder } from "../services/orderService.js";
import { createHash } from "node:crypto";
import { Order } from "../models/Order.js";
import { Shop } from "../models/Shop.js";
import { ok } from "../utils/http.js";
import { env } from "../config/env.js";

const router = Router();
const orderSchema = z.object({
  documentId: z.string().min(1).optional(),
  documentIds: z.array(z.string().min(1)).max(env.MAX_FILES_PER_ORDER).optional(),
  accessToken: z.string().min(1).optional(),
  documents: z.array(
    z.object({
      id: z.string().min(1),
      accessToken: z.string().min(1),
    }),
  ).max(env.MAX_FILES_PER_ORDER).optional(),
  customerSessionId: z.string().min(16).max(100),
  customerName: z.string().trim().min(2).max(100).optional(),
  customerPhone: z
    .string()
    .trim()
    .regex(/^[0-9+() -]{7,20}$/)
    .optional(),
  printMode: z.enum(["OFFLINE", "ONLINE"]).optional(),
  idempotencyKey: z.guid().optional(),
  printOptions: z.object({
    colour: z.boolean(),
    paperSize: z.enum(["A4", "A3"]),
    doubleSided: z.boolean(),
    copies: z.coerce.number().int().min(1).max(Number(process.env.MAX_COPIES_PER_ORDER ?? 99)),
  }),
}).superRefine((order, context) => {
  if ((order.documentId || order.documentIds?.length) && !order.accessToken) {
    context.addIssue({
      code: "custom",
      path: ["accessToken"],
      message: "A document access token is required",
    });
  }
});

router.post("/shops/:publicShopCode/orders", async (req, res, next) => {
  try {
    return ok(
      res,
      {
        order: await createOrder(
          req.params.publicShopCode,
          orderSchema.parse(req.body),
        ),
      },
      201,
    );
  } catch (error) {
    return next(error);
  }
});

router.get("/orders/:orderNumber", async (req, res, next) => {
  try {
    const trackingToken = z.string().min(1).parse(req.query.trackingToken);
    const order = await Order.findOne({
      orderNumber: req.params.orderNumber,
      trackingTokenHash: createHash("sha256")
        .update(trackingToken)
        .digest("hex"),
      printMode: { $ne: "OFFLINE" },
    })
      .select(
        "shopId orderNumber status totalPages estimatedPrice finalPrice printOptions statusHistory createdAt updatedAt",
      )
      .lean();
    if (!order)
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });
    const shop = await Shop.findById(order.shopId).select("shopName").lean();
    return ok(res, {
      order: {
        orderNumber: order.orderNumber,
        shopName: shop?.shopName ?? "Print shop",
        status: order.status,
        totalPages: order.totalPages,
        estimatedPrice: order.estimatedPrice,
        finalPrice: order.finalPrice,
        printOptions: order.printOptions,
        statusHistory: order.statusHistory,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
      },
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/orders/:orderNumber/confirmation", async (req, res, next) => {
  try {
    const { confirmationToken } = z.object({ confirmationToken: z.guid() }).parse(req.body);
    const order = await Order.findOne({
      orderNumber: req.params.orderNumber,
      confirmationTokenHash: createHash("sha256").update(confirmationToken).digest("hex"),
    })
      .select("shopId orderNumber displayToken printMode createdAt")
      .lean();
    if (!order || !order.displayToken || !order.printMode) {
      return res.status(404).json({ success: false, message: "Order confirmation not found" });
    }
    const shop = await Shop.findById(order.shopId).select("shopName publicShopCode").lean();
    return ok(res, {
      order: {
        orderNumber: order.orderNumber,
        displayToken: order.displayToken,
        printMode: order.printMode,
        createdAt: order.createdAt,
        shopName: shop?.shopName ?? "Print shop",
        publicShopCode: shop?.publicShopCode,
      },
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
