import { Router } from "express";
import multer from "multer";
import { Shop } from "../models/Shop.js";
import { saveDocument, maxDocumentSize } from "../services/documentService.js";
import { ok } from "../utils/http.js";

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxDocumentSize, files: Number(process.env.MAX_FILES_PER_ORDER ?? 10) },
});

router.post(
  "/shops/:publicShopCode/documents",
  upload.any(),
  async (req, res, next) => {
    try {
      const shop = await Shop.findOne({
        publicShopCode: req.params.publicShopCode,
        isActive: true,
      })
        .select("_id")
        .lean();
      if (!shop)
        return res
          .status(404)
          .json({ success: false, message: "Shop not found or unavailable" });

      const files = Array.isArray(req.files)
        ? req.files
            .filter((file): file is Express.Multer.File => Boolean(file))
            .filter((file) => file.fieldname === "document" || file.fieldname === "documents")
        : [];

      if (files.length === 0)
        return res
          .status(400)
          .json({ success: false, message: "Choose at least one document to upload" });

      if (files.length > Number(process.env.MAX_FILES_PER_ORDER ?? 10))
        return res
          .status(400)
          .json({ success: false, message: `You can upload up to ${Number(process.env.MAX_FILES_PER_ORDER ?? 10)} documents in one order` });

      const savedDocuments = await Promise.all(
        files.map((file) => saveDocument(shop._id.toString(), file)),
      );

      const response = savedDocuments.length === 1
        ? { document: savedDocuments[0], documents: savedDocuments }
        : { documents: savedDocuments };

      return ok(res, response, 201);
    } catch (error) {
      return next(error);
    }
  },
);

export default router;
