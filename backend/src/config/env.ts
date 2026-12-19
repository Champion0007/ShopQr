import "dotenv/config";
import { z } from "zod";

export const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  PORT: z.coerce.number().default(5000),
  MONGODB_URI: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  JWT_EXPIRES_IN: z.string().default("7d"),
  JWT_ISSUER: z.string().min(1).optional(),
  JWT_AUDIENCE: z.string().min(1).optional(),
  COOKIE_SAME_SITE: z.enum(["lax", "strict", "none"]).default("lax"),
  COOKIE_DOMAIN: z.string().min(1).optional(),
  FRONTEND_URL: z.string().url(),
  NEXT_PUBLIC_APP_URL: z.string().url(),
  UPLOAD_DIR: z.string().default("private-uploads"),
  STORAGE_PROVIDER: z.enum(["local", "s3"]).default("local"),
  DOCUMENT_RETENTION_HOURS: z.coerce.number().default(24),
  DOCUMENT_CLEANUP_INTERVAL_HOURS: z.coerce.number().default(6),
  DOCUMENT_DOWNLOAD_URL_TTL_SECONDS: z.coerce.number().default(60),
  MAX_FILES_PER_ORDER: z.coerce.number().default(10),
  MAX_COPIES_PER_ORDER: z.coerce.number().int().min(1).default(99),
  DISPLAY_TOKEN_COOLDOWN_MINUTES: z.coerce.number().int().min(0).default(30),
  S3_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().min(1).optional(),
  S3_BUCKET: z.string().min(1).optional(),
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
});
export const env = envSchema.parse(process.env);
