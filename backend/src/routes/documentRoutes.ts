import { Router } from "express";
import multer from "multer";
import { Shop } from "../models/Shop.js";
import { saveDocument, maxDocumentSize } from "../services/documentService.js";
import { ok } from "../utils/http.js";
import { env } from "../config/env.js";
import {
  AggregateMemoryStorage,
  createUploadConcurrencyGate,
  createUploadRequestSizeGuard,
} from "../middleware/uploadProtection.js";

const router = Router();
const upload = multer({
  storage: new AggregateMemoryStorage(env.MAX_UPLOAD_REQUEST_BYTES, maxDocumentSize),
  limits: {
    fileSize: maxDocumentSize,
    files: env.MAX_FILES_PER_ORDER,
    fields: 0,
    parts: env.MAX_FILES_PER_ORDER,
    fieldNameSize: 32,
  },
});
const limitConcurrentUploads = createUploadConcurrencyGate(env.MAX_CONCURRENT_UPLOADS);
const guardUploadRequestSize = createUploadRequestSizeGuard(env.MAX_UPLOAD_REQUEST_BYTES);

router.post(
  "/shops/:publicShopCode/documents",
  limitConcurrentUploads,
  guardUploadRequestSize,
  upload.fields([
    { name: "document", maxCount: env.MAX_FILES_PER_ORDER },
    { name: "documents", maxCount: env.MAX_FILES_PER_ORDER },
  ]),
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

      const fields = req.files as Record<string, Express.Multer.File[]> | undefined;
      const files = [ ...(fields?.document ?? []), ...(fields?.documents ?? []) ];

      if (files.length === 0)
        return res
          .status(400)
          .json({ success: false, message: "Choose at least one document to upload" });

      if (files.length > env.MAX_FILES_PER_ORDER)
        return res
          .status(400)
          .json({ success: false, message: `You can upload up to ${env.MAX_FILES_PER_ORDER} documents in one order` });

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
