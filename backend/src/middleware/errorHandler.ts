import type { ErrorRequestHandler } from "express";
import multer from "multer";
import { ZodError } from "zod";
import { IdempotencyConflictError, OrderCapacityError } from "../services/orderService.js";

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof OrderCapacityError) {
    return res.status(409).json({ success: false, message: error.message });
  }
  if (error instanceof IdempotencyConflictError) {
    return res.status(409).json({ success: false, message: error.message });
  }
  if (error instanceof multer.MulterError) {
    return res.status(400).json({
      success: false,
      message: error.code === "LIMIT_FILE_SIZE" ? "Document must be smaller than 10 MB" : "Upload exactly one document",
    });
  }

  if (error instanceof ZodError) {
    return res.status(400).json({
      success: false,
      message: error.issues[0]?.message ?? "Invalid request",
    });
  }

  const message = error instanceof Error ? error.message : "Something went wrong";
  const expected = [
    "Invalid email or password",
    "An account with this email already exists",
    "You already have a shop profile",
    "Only valid PDF, JPG, JPEG, and PNG files are accepted",
    "Document must be smaller than 10 MB",
    "Choose a document to upload",
    "Shop not found or unavailable",
    "Document not found or expired",
    "Could not allocate an order number",
    "Invalid document path",
  ].includes(message);

  if (!expected) {
    console.error("Unhandled request error:", error);
  }

  return res.status(expected ? 400 : 500).json({
    success: false,
    message: expected ? message : "Internal server error",
  });
};
