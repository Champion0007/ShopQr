import "dotenv/config";
import { z } from "zod";

const rawEnvSchema = z.object({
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
  STORAGE_PROVIDER: z.enum(["local", "s3"]).optional(),
  DOCUMENT_RETENTION_HOURS: z.coerce.number().default(24),
  DOCUMENT_CLEANUP_INTERVAL_HOURS: z.coerce.number().positive().max(1).default(1),
  DOCUMENT_DOWNLOAD_URL_TTL_SECONDS: z.coerce.number().int().min(1).max(604800).default(60),
  MAX_FILES_PER_ORDER: z.coerce.number().int().min(1).max(10).default(10),
  MAX_UPLOAD_REQUEST_BYTES: z.coerce.number().int().min(10 * 1024 * 1024).max(50 * 1024 * 1024).default(25 * 1024 * 1024),
  MAX_CONCURRENT_UPLOADS: z.coerce.number().int().min(1).max(2).default(2),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(2).optional(),
  MAX_COPIES_PER_ORDER: z.coerce.number().int().min(1).default(99),
  DISPLAY_TOKEN_COOLDOWN_MINUTES: z.coerce.number().int().min(0).default(30),
  S3_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().min(1).optional(),
  S3_BUCKET: z.string().min(1).optional(),
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
}).superRefine((settings, context) => {
  if (settings.NODE_ENV === "production") {
    if (settings.STORAGE_PROVIDER !== "s3") {
      context.addIssue({ code: "custom", path: ["STORAGE_PROVIDER"], message: "Production requires S3-compatible storage" });
    }
    if (settings.TRUST_PROXY_HOPS !== 2) {
      context.addIssue({ code: "custom", path: ["TRUST_PROXY_HOPS"], message: "Production on Render requires TRUST_PROXY_HOPS=2" });
    }
    if (settings.S3_ENDPOINT && new URL(settings.S3_ENDPOINT).protocol !== "https:") {
      context.addIssue({ code: "custom", path: ["S3_ENDPOINT"], message: "Production S3 endpoint must use HTTPS" });
    }
  }
  if (Boolean(settings.S3_ACCESS_KEY_ID) !== Boolean(settings.S3_SECRET_ACCESS_KEY)) {
    context.addIssue({ code: "custom", path: ["S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"], message: "Provide both S3 credentials or use the instance role" });
  }
  if (settings.STORAGE_PROVIDER === "s3" && (!settings.S3_BUCKET || !settings.S3_REGION)) {
    context.addIssue({ code: "custom", path: ["S3_BUCKET", "S3_REGION"], message: "S3 storage requires a bucket and region" });
  }
});

export const envSchema = rawEnvSchema.transform((settings) => ({
  ...settings,
  STORAGE_PROVIDER: settings.STORAGE_PROVIDER ?? "local",
  TRUST_PROXY_HOPS: settings.TRUST_PROXY_HOPS ?? 0,
}));

const parsedEnvironment = envSchema.safeParse(process.env);
if (!parsedEnvironment.success) {
  const invalidSettings = [...new Set(parsedEnvironment.error.issues.flatMap((issue) => issue.path.map(String)))].sort();
  throw new Error(`Invalid environment configuration: ${invalidSettings.join(", ") || "check required settings"}`);
}

export const env = parsedEnvironment.data;
