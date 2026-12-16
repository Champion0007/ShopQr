import { Router } from "express";
import { z } from "zod";
import { requireShopkeeper } from "../middleware/auth.js";
import { Shop } from "../models/Shop.js";
import { createShop, getShopQr } from "../services/shopService.js";
import { ok } from "../utils/http.js";
import { requireCsrf } from "../middleware/csrf.js";
const router = Router();
const shopSchema = z.object({
  shopName: z.string().trim().min(2).max(120),
  ownerName: z.string().trim().min(2).max(100),
  phone: z
    .string()
    .trim()
    .regex(/^[0-9+() -]{7,20}$/),
  address: z.string().trim().min(5).max(250),
  city: z.string().trim().min(2).max(80),
  state: z.string().trim().min(2).max(80),
  pincode: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z -]{4,10}$/),
  pricing: z.object({
    blackWhitePerPage: z.coerce.number().min(0),
    colourPerPage: z.coerce.number().min(0),
  }),
});
router.use(requireShopkeeper);
router.use(requireCsrf);
router.post("/", async (req, res, next) => {
  try {
    const shop = await createShop(req.auth!.userId, shopSchema.parse(req.body));
    ok(res, { shop }, 201);
  } catch (error) {
    next(error);
  }
});
router.get("/me", async (req, res, next) => {
  try {
    const shop = await Shop.findOne({ ownerId: req.auth!.userId });
    ok(res, { shop });
  } catch (error) {
    next(error);
  }
});
router.get("/me/qr", async (req, res, next) => {
  try {
    const shop = await Shop.findOne({ ownerId: req.auth!.userId });
    if (!shop)
      return res
        .status(404)
        .json({
          success: false,
          message: "Create your shop before generating its QR code",
        });
    return ok(res, { qr: await getShopQr(shop.publicShopCode) });
  } catch (error) {
    return next(error);
  }
});
export default router;
