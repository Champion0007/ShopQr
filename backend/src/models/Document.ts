import { Schema, model, type InferSchemaType } from "mongoose";
import { env } from "../config/env.js";
import { isValidDocumentStorageKey } from "../services/storage.js";

const documentSchema = new Schema(
  {
    shopId: {
      type: Schema.Types.ObjectId,
      ref: "Shop",
      required: true,
      index: true,
    },
    storageKey: {
      type: String,
      required: true,
      unique: true,
      sparse: true,
      index: true,
    },
    storageProvider: { type: String, enum: ["local", "s3"], required: true, default: env.STORAGE_PROVIDER },
    storageName: { type: String, sparse: true },
    originalName: { type: String, required: true, maxlength: 180 },
    mimeType: {
      type: String,
      enum: ["application/pdf", "image/jpeg", "image/png"],
      required: true,
    },
    size: { type: Number, required: true, min: 1 },
    pageCount: { type: Number, default: 1, min: 1 },
    accessTokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    cleanupAttempts: { type: Number, default: 0, min: 0 },
    cleanupLastErrorCode: { type: String, maxlength: 48 },
    cleanupLastErrorAt: { type: Date },
    cleanupLastAttemptAt: { type: Date },
    cleanupLeaseUntil: { type: Date },
    cleanupLeaseToken: { type: String },
  },
  { timestamps: true },
);

documentSchema.index({ expiresAt: 1 });

export async function ensureDocumentStorageIndexes(documentModel: typeof Document = Document) {
  await documentModel.createCollection().catch((error: unknown) => {
    if (typeof error !== "object" || error === null || !("code" in error) || error.code !== 48) {
      throw error;
    }
  });
  const documentIndexes = await documentModel.collection.indexes();
  for (const index of documentIndexes) {
    const expiryIndex = index.key?.expiresAt === 1 && index.expireAfterSeconds !== undefined;
    if (expiryIndex && index.name) {
      await documentModel.collection.dropIndex(index.name);
    }
  }
  const expiryIndexes = await documentModel.collection.indexes();
  if (!expiryIndexes.some((index) => index.key?.expiresAt === 1)) {
    await documentModel.collection.createIndex({ expiresAt: 1 }, { name: "expiresAt_1" });
  }

  const indexInfo = await documentModel.collection.indexInformation();

  if (indexInfo.storageName_1) {
    await documentModel.collection.dropIndex("storageName_1").catch(() => undefined);
  }

  const storageKeyIndex = indexInfo.storageKey_1;
  if (!storageKeyIndex) {
    await documentModel.collection.createIndex(
      { storageKey: 1 },
      { unique: true, sparse: true },
    );
  } else {
    const existingIndexes = await documentModel.collection.indexes();
    const currentStorageKeyIndex = existingIndexes.find(
      (index) => index.name === "storageKey_1",
    );
    if (
      currentStorageKeyIndex &&
      (!currentStorageKeyIndex.unique || !currentStorageKeyIndex.sparse)
    ) {
      await documentModel.collection
        .dropIndex("storageKey_1")
        .catch(() => undefined);
      await documentModel.collection.createIndex(
        { storageKey: 1 },
        { unique: true, sparse: true },
      );
    }
  }

  const legacyStorageNameDocs = await documentModel.find({
    $or: [{ storageKey: { $exists: false } }, { storageKey: null }],
    storageName: { $exists: true, $ne: null },
  })
    .select("_id shopId storageName")
    .lean();

  for (const document of legacyStorageNameDocs) {
    if (!isValidDocumentStorageKey(document.storageName) ||
        !document.storageName.startsWith(`documents/${String(document.shopId)}/`)) {
      console.error(JSON.stringify({
        event: "document_storage_legacy_key_requires_manual_repair",
        severity: "error",
        documentId: String(document._id),
        code: "INVALID_STORAGE_KEY",
        action: "Verify the legacy storage mapping before manually repairing this record",
      }));
      continue;
    }
    try {
      await documentModel.updateOne(
        { _id: document._id },
        {
          $set: { storageKey: document.storageName },
          $unset: { storageName: "" },
        },
      );
    } catch (error) {
      const rawCode = typeof error === "object" && error !== null && "code" in error
        ? error.code
        : error instanceof Error ? error.name : "LEGACY_STORAGE_MIGRATION_FAILED";
      const code = typeof rawCode === "string" && /^[A-Za-z0-9_-]{1,48}$/.test(rawCode)
        ? rawCode
        : "LEGACY_STORAGE_MIGRATION_FAILED";
      console.error(JSON.stringify({
        event: "document_storage_legacy_migration_failed",
        severity: "error",
        documentId: String(document._id),
        code,
      }));
    }
  }

  await documentModel.updateMany(
    { storageName: null },
    { $unset: { storageName: "" } },
  ).catch(() => undefined);

  await documentModel.updateMany(
    { storageProvider: { $exists: false } },
    { $set: { storageProvider: env.STORAGE_PROVIDER } },
  );
}

export type DocumentRecord = InferSchemaType<typeof documentSchema>;
export const Document = model("Document", documentSchema);
