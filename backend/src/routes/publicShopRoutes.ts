import { Router } from "express";
import { Shop } from "../models/Shop.js";
import { ok } from "../utils/http.js";

const router = Router();

router.get("/shops/:publicShopCode", async (req, res, next) => {
  try {
    const shop = await Shop.findOne({ publicShopCode: req.params.publicShopCode })
      .select("shopName logo address city state phone pricing publicShopCode isActive")
      .lean();

    if (!shop) {
      return res.status(404).json({ success: false, message: "Shop not found" });
    }

    return ok(res, { shop });
  } catch (error) {
    return next(error);
  }
});

export default router;