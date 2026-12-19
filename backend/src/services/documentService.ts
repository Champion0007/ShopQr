import { createHash, randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { env } from "../config/env.js";
import { Document } from "../models/Document.js";
import { storageService } from "./storage.js";

type AllowedMimeType = "application/pdf" | "image/jpeg" | "image/png";
const allowedTypes = new Set<AllowedMimeType>([
  "application/pdf",
  "image/jpeg",
  "image/png",
]);
export const maxDocumentSize = 10 * 1024 * 1024;

function isAllowedMimeType(mimeType: string): mimeType is AllowedMimeType {
  return allowedTypes.has(mimeType as AllowedMimeType);
}

function hasValidSignature(buffer: Buffer, mimeType: string) {
  if (mimeType === "application/pdf") return buffer.subarray(0, 5).toString() === "%PDF-";
  if (mimeType === "image/png") return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  return buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
}

async function estimatePageCount(file: { buffer: Buffer; mimetype: string }) {
  if (file.mimetype === "application/pdf") {
    try {
      const pdf = await PDFDocument.load(file.buffer, { ignoreEncryption: true });
      const pageCount = pdf.getPageCount();
      if (!Number.isInteger(pageCount) || pageCount < 1) {
        throw new Error("Invalid PDF page count");
      }
      return pageCount;
    } catch (error) {
      throw new Error("PDF could not be parsed safely. Please upload a valid PDF file.");
    }
  }

  return 1;
}

export async function saveDocument(shopId: string, file: { buffer?: Buffer; originalname?: string; mimetype?: string; size?: number }) {
  if (!file || !Buffer.isBuffer(file.buffer) || typeof file.originalname !== "string" || typeof file.mimetype !== "string") {
    throw new Error("Only valid PDF, JPG, JPEG, and PNG files are accepted");
  }
  if (!isAllowedMimeType(file.mimetype) || !hasValidSignature(file.buffer, file.mimetype)) {
    throw new Error("Only valid PDF, JPG, JPEG, and PNG files are accepted");
  }
  if (typeof file.size !== "number" || file.size < 1 || file.size > maxDocumentSize) throw new Error("Document must be smaller than 10 MB");

  const accessToken = randomUUID();
  const storageKey = `documents/${shopId}/${randomUUID()}.${file.mimetype === "application/pdf" ? "pdf" : file.mimetype === "image/png" ? "png" : "jpg"}`;
  const expiresAt = new Date(Date.now() + env.DOCUMENT_RETENTION_HOURS * 60 * 60 * 1000);
  const pageCount = await estimatePageCount({ buffer: file.buffer, mimetype: file.mimetype });

  try {
    await storageService.upload({
      key: storageKey,
      buffer: file.buffer,
      contentType: file.mimetype,
    });

    const document = await Document.create({
      shopId,
      storageKey,
      storageProvider: env.STORAGE_PROVIDER,
      originalName: file.originalname.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 180),
      mimeType: file.mimetype,
      size: file.size,
      pageCount,
      accessTokenHash: createHash("sha256").update(accessToken).digest("hex"),
      expiresAt,
    });

    return {
      id: document.id,
      originalName: document.originalName,
      mimeType: document.mimeType,
      size: document.size,
      expiresAt: document.expiresAt,
      pageCount: document.pageCount,
      accessToken,
    };
  } catch (error) {
    try {
      await storageService.delete(storageKey);
    } catch (cleanupError) {
      const rawCode = typeof cleanupError === "object" && cleanupError !== null && "code" in cleanupError
        ? cleanupError.code
        : cleanupError instanceof Error ? cleanupError.name : "STORAGE_DELETE_FAILED";
      const code = typeof rawCode === "string" && /^[A-Za-z0-9_-]{1,48}$/.test(rawCode)
        ? rawCode
        : "STORAGE_DELETE_FAILED";
      console.error(JSON.stringify({
        event: "document_upload_orphan_cleanup_failed",
        severity: "error",
        code,
        action: "Find and remove the untracked object after verifying its upload attempt",
      }));
    }
    throw error;
  }
}

export async function getSignedDocumentDownloadUrl(documentId: string, shopId: string) {
  const document = await Document.findOne({
    _id: documentId,
    shopId,
    expiresAt: { $gt: new Date() },
  }).select("storageKey").lean();

  if (!document || !document.storageKey) {
    throw new Error("Document not found or expired");
  }

  return storageService.getSignedDownloadUrl(document.storageKey, {
    expiresInSeconds: env.DOCUMENT_DOWNLOAD_URL_TTL_SECONDS,
  });
}
