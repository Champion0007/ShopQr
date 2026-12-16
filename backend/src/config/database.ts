import mongoose from "mongoose";
import { ensureDocumentStorageIndexes } from "../models/Document.js";
import { ensureOrderIndexes } from "../models/Order.js";
import { env } from "./env.js";

export const connectDatabase = async () => {
  await mongoose.connect(env.MONGODB_URI);
  await ensureDocumentStorageIndexes();
  await ensureOrderIndexes();
};
