import { Schema, model, type InferSchemaType } from "mongoose";

const statusHistorySchema = new Schema(
  {
    status: {
      type: String,
      enum: [
        "PENDING",
        "ACCEPTED",
        "PRINTING",
        "READY",
        "COMPLETED",
        "CANCELLED",
      ],
      required: true,
    },
    changedAt: { type: Date, required: true, default: Date.now },
  },
  { _id: false },
);

const orderSchema = new Schema(
  {
    orderNumber: { type: String, required: true, unique: true, index: true },
    trackingTokenHash: { type: String, unique: true, sparse: true },
    confirmationTokenHash: { type: String, unique: true, sparse: true },
    idempotencyKeyHash: { type: String, unique: true, sparse: true },
    idempotencyPayloadHash: { type: String },
    printMode: { type: String, enum: ["OFFLINE", "ONLINE"] },
    displayToken: { type: String, match: /^\d{3}$/ },
    tokenReserved: { type: Boolean },
    tokenReusableAt: { type: Date },
    shopId: {
      type: Schema.Types.ObjectId,
      ref: "Shop",
      required: true,
      index: true,
    },
    documentId: {
      type: Schema.Types.ObjectId,
      ref: "Document",
      description:
        "Legacy single-document reference for backward compatibility",
    },
    documentIds: [
      {
        type: Schema.Types.ObjectId,
        ref: "Document",
        default: [],
      },
    ],
    documents: [
      {
        type: Schema.Types.ObjectId,
        ref: "Document",
        default: [],
      },
    ],
    customerSessionId: { type: String, required: true, index: true },
    customerName: { type: String, trim: true, maxlength: 100 },
    customerPhone: { type: String, trim: true, maxlength: 20 },
    printOptions: {
      colour: { type: Boolean, required: true },
      paperSize: { type: String, enum: ["A4", "A3"], required: true },
      doubleSided: { type: Boolean, required: true },
      copies: { type: Number, required: true, min: 1, max: 99 },
    },
    totalPages: { type: Number, required: true, min: 1 },
    estimatedPrice: { type: Number, required: true, min: 0 },
    finalPrice: { type: Number, min: 0 },
    status: {
      type: String,
      enum: [
        "PENDING",
        "ACCEPTED",
        "PRINTING",
        "READY",
        "COMPLETED",
        "CANCELLED",
      ],
      default: "PENDING",
      index: true,
    },
    statusHistory: {
      type: [statusHistorySchema],
      default: () => [{ status: "PENDING" }],
    },
  },
  { timestamps: true, autoIndex: false },
);

orderSchema.index(
  { shopId: 1, displayToken: 1 },
  {
    name: "uniq_active_display_token_per_shop",
    unique: true,
    partialFilterExpression: { tokenReserved: true },
  },
);

export type OrderDocument = InferSchemaType<typeof orderSchema>;
export const Order = model("Order", orderSchema);

export async function ensureOrderIndexes() {
  await Order.createCollection().catch((error: unknown) => {
    if (typeof error !== "object" || error === null || !("code" in error) || error.code !== 48) {
      throw error;
    }
  });
  const indexes = await Order.collection.indexes();
  const trackingIndex = indexes.find(
    (index) => index.name === "trackingTokenHash_1",
  );
  if (trackingIndex && !trackingIndex.sparse) {
    await Order.collection.dropIndex("trackingTokenHash_1").catch(() => undefined);
  }
  await Order.collection.createIndex(
    { trackingTokenHash: 1 },
    { name: "trackingTokenHash_1", unique: true, sparse: true },
  );
  await Order.collection.createIndex(
    { confirmationTokenHash: 1 },
    { name: "confirmationTokenHash_1", unique: true, sparse: true },
  );
  await Order.collection.createIndex(
    { idempotencyKeyHash: 1 },
    { name: "idempotencyKeyHash_1", unique: true, sparse: true },
  );
  await Order.collection.createIndex(
    { shopId: 1, displayToken: 1 },
    {
      name: "uniq_active_display_token_per_shop",
      unique: true,
      partialFilterExpression: { tokenReserved: true },
    },
  );
}
