import { Document } from "../models/Document.js";
import { storageService } from "./storage.js";
import { randomUUID } from "node:crypto";
import type { StorageAdapter } from "./storage.js";
import { env } from "../config/env.js";

export type ExpiredDocumentCleanupResult = {
  deletedDocuments: number;
  deletedObjects: number;
  missingObjects: number;
  failedDocuments: number;
  retries: number;
  discoveredDocuments: number;
  errors: string[];
};

const leaseMs = 10 * 60 * 1000;
const batchSize = 100;

function safeErrorCode(error: unknown) {
  if (typeof error !== "object" || error === null) return "CLEANUP_ERROR";
  const item = error as { code?: unknown; name?: unknown };
  const value = typeof item.code === "string" ? item.code : typeof item.name === "string" ? item.name : "CLEANUP_ERROR";
  return /^[A-Za-z0-9_-]{1,48}$/.test(value) ? value : "CLEANUP_ERROR";
}

export async function cleanupExpiredDocuments(storage: StorageAdapter = storageService): Promise<ExpiredDocumentCleanupResult> {
  const startedAt = Date.now();
  console.info("Expired document cleanup started");
  const result: ExpiredDocumentCleanupResult = {
    deletedDocuments: 0,
    deletedObjects: 0,
    missingObjects: 0,
    failedDocuments: 0,
    retries: 0,
    discoveredDocuments: 0,
    errors: [],
  };

  const now = new Date();
  const candidates = await Document.find({ expiresAt: { $lte: now } })
    .sort({ expiresAt: 1 })
    .limit(batchSize)
    .select("_id cleanupAttempts")
    .lean();
  result.discoveredDocuments = candidates.length;

  for (const candidate of candidates) {
    const leaseToken = randomUUID();
    const claimed = await Document.findOneAndUpdate(
      {
        _id: candidate._id,
        expiresAt: { $lte: now },
        $or: [
          { cleanupLeaseUntil: { $exists: false } },
          { cleanupLeaseUntil: null },
          { cleanupLeaseUntil: { $lte: now } },
        ],
      },
      {
        $set: { cleanupLeaseUntil: new Date(Date.now() + leaseMs), cleanupLeaseToken: leaseToken, cleanupLastAttemptAt: now },
        $inc: { cleanupAttempts: 1 },
      },
      { returnDocument: "after" },
    ).select("_id storageKey storageProvider cleanupAttempts").lean();
    if (!claimed) continue;
    if ((claimed.cleanupAttempts ?? 1) > 1) result.retries += 1;

    let renewalInProgress = false;
    const leaseHeartbeat = setInterval(() => {
      if (renewalInProgress) return;
      renewalInProgress = true;
      void Document.updateOne(
        { _id: claimed._id, cleanupLeaseToken: leaseToken },
        { $set: { cleanupLeaseUntil: new Date(Date.now() + leaseMs) } },
      ).catch((error: unknown) => {
        console.error("Expired document cleanup lease renewal failed", safeErrorCode(error));
      }).finally(() => {
        renewalInProgress = false;
      });
    }, leaseMs / 3);
    leaseHeartbeat.unref();

    try {
      if (typeof claimed.storageKey !== "string" ||
          !claimed.storageKey.startsWith("documents/") ||
          claimed.storageKey.includes("..") || claimed.storageKey.includes("\\")) {
        throw Object.assign(new Error("Invalid storage key"), { code: "INVALID_STORAGE_KEY" });
      }
      if (claimed.storageProvider !== env.STORAGE_PROVIDER) {
        throw Object.assign(new Error("Storage provider mismatch"), { code: "STORAGE_PROVIDER_MISMATCH" });
      }

      const deleted = await storage.delete(claimed.storageKey);
      if (deleted) result.deletedObjects += 1;
      else result.missingObjects += 1;

      const deletedDocument = await Document.deleteOne({ _id: claimed._id, cleanupLeaseToken: leaseToken });
      if (deletedDocument.deletedCount === 1) {
        result.deletedDocuments += 1;
      }
    } catch (error) {
      result.failedDocuments += 1;
      const code = safeErrorCode(error);
      result.errors.push(code);
      console.error("Expired document cleanup item failed", { code });
    } finally {
      clearInterval(leaseHeartbeat);
    }
  }

  console.info("Expired document cleanup completed", {
    discoveredDocuments: result.discoveredDocuments,
    deletedObjects: result.deletedObjects,
    missingObjects: result.missingObjects,
    deletedDocuments: result.deletedDocuments,
    failedDocuments: result.failedDocuments,
    retries: result.retries,
    durationMs: Date.now() - startedAt,
  });
  return result;
}
