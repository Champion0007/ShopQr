import { app } from "./app.js";
import mongoose from "mongoose";
import { connectDatabase } from "./config/database.js";
import { env } from "./config/env.js";
import { cleanupExpiredDocuments } from "./services/documentCleanup.js";

let cleanupRunning = false;
let cleanupTask: Promise<void> | undefined;
let cleanupTimer: ReturnType<typeof setInterval> | undefined;
let server: ReturnType<typeof app.listen> | undefined;

const runCleanup = () => {
  if (cleanupRunning) {
    console.info("Expired document cleanup skipped because a run is already active");
    return;
  }
  cleanupRunning = true;
  cleanupTask = (async () => {
    try {
      await cleanupExpiredDocuments();
    } catch (error) {
      const rawCode = error instanceof Error ? error.name : "CLEANUP_ERROR";
      const code = /^[A-Za-z0-9_-]{1,48}$/.test(rawCode) ? rawCode : "CLEANUP_ERROR";
      console.error(JSON.stringify({
        event: "document_cleanup_worker_failed",
        severity: "error",
        code,
        action: "Check database/storage connectivity and retry the cleanup job",
      }));
    } finally {
      cleanupRunning = false;
    }
  })();
};

const startCleanupScheduler = () => {
  const intervalMs = Math.max(60_000, env.DOCUMENT_CLEANUP_INTERVAL_HOURS * 60 * 60 * 1000);
  runCleanup();
  cleanupTimer = setInterval(runCleanup, intervalMs);
  console.info(`Document cleanup scheduler started with ${intervalMs / 1000 / 60} minute interval`);
};

const shutdown = async () => {
  if (cleanupTimer) clearInterval(cleanupTimer);
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  if (cleanupTask) await cleanupTask;
  await mongoose.disconnect();
  process.exit(0);
};
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());

connectDatabase()
  .then(() => {
    console.info("MongoDB connected successfully");
    startCleanupScheduler();
    server = app.listen(env.PORT, () => console.info(`ShopQR API listening at http://localhost:${env.PORT}`));
  })
  .catch((error: unknown) => {
    console.error("MongoDB connection failed", error);
    process.exit(1);
  });
