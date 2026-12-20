import request from "supertest";
import express from "express";
import rateLimit from "express-rate-limit";
import { Readable } from "node:stream";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { Shop } from "../src/models/Shop.js";
import { Order, ensureOrderIndexes } from "../src/models/Order.js";
import {
  Document,
  ensureDocumentStorageIndexes,
} from "../src/models/Document.js";
import jwt from "jsonwebtoken";
import { envSchema } from "../src/config/env.js";
import { verifyToken } from "../src/services/authService.js";
import { cleanupExpiredDocuments } from "../src/services/documentCleanup.js";
import {
  storageService,
  type StorageAdapter,
} from "../src/services/storage.js";
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { S3StorageAdapter } from "../src/services/storage.js";
import { isValidDocumentStorageKey } from "../src/services/storage.js";
import { configureTrustedProxyHops } from "../src/middleware/proxyConfig.js";
import { cookieSecurityOptions } from "../src/middleware/cookiePolicy.js";
import {
  AggregateMemoryStorage,
  AggregateUploadSizeError,
  createUploadConcurrencyGate,
  createUploadRequestSizeGuard,
  PerFileUploadSizeError,
} from "../src/middleware/uploadProtection.js";

let mongo: MongoMemoryServer;
let app: import("express").Express;

describe("proxy and upload resource guards", () => {
  it("uses matching Secure and SameSite policy for session and CSRF cookies", () => {
    expect(cookieSecurityOptions("test", "lax")).toEqual({ sameSite: "lax", secure: false });
    expect(cookieSecurityOptions("production", "lax")).toEqual({ sameSite: "lax", secure: true });
    expect(cookieSecurityOptions("production", "none")).toEqual({ sameSite: "none", secure: true });
    expect(cookieSecurityOptions("development", "none")).toEqual({ sameSite: "none", secure: true });
  });

  it("keeps credentialed CORS restricted to the configured frontend origin", async () => {
    const allowed = await request(app)
      .options("/api/auth/csrf")
      .set("Origin", "http://localhost:3000")
      .set("Access-Control-Request-Method", "GET")
      .expect(204);
    expect(allowed.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    expect(allowed.headers["access-control-allow-credentials"]).toBe("true");

    const rejected = await request(app)
      .options("/api/auth/csrf")
      .set("Origin", "https://evil.example")
      .set("Access-Control-Request-Method", "GET")
      .expect(204);
    expect(rejected.headers["access-control-allow-origin"]).toBe("http://localhost:3000");
    expect(rejected.headers["access-control-allow-origin"]).not.toBe("https://evil.example");
    expect(rejected.headers["access-control-allow-origin"]).not.toBe("*");
  });

  it("accepts only generated document-key shapes for cleanup", () => {
    expect(isValidDocumentStorageKey("documents/507f1f77bcf86cd799439011/00000000-0000-4000-8000-000000000001.pdf")).toBe(true);
    expect(isValidDocumentStorageKey("documents/507f1f77bcf86cd799439011/../../outside.pdf")).toBe(false);
    expect(isValidDocumentStorageKey("legacy/file.pdf")).toBe(false);
  });

  it("uses the trusted Render client IP chain for rate-limit keys", async () => {
    const proxyApp = express();
    configureTrustedProxyHops(proxyApp, 2);
    proxyApp.use(rateLimit({ windowMs: 60_000, limit: 1, standardHeaders: false, legacyHeaders: false }));
    proxyApp.get("/client-ip", (req, res) => res.json({ ip: req.ip }));

    const firstClientChain = "198.51.100.99, 203.0.113.10, 192.0.2.1";
    const secondClientChain = "198.51.100.99, 203.0.113.11, 192.0.2.1";
    const first = await request(proxyApp)
      .get("/client-ip")
      .set("X-Forwarded-For", firstClientChain)
      .expect(200);
    expect(first.body.ip).toBe("203.0.113.10");
    await request(proxyApp)
      .get("/client-ip")
      .set("X-Forwarded-For", secondClientChain)
      .expect(200);
    await request(proxyApp)
      .get("/client-ip")
      .set("X-Forwarded-For", firstClientChain)
      .expect(429);
  });

  it("caps concurrent upload requests and releases capacity when responses finish", async () => {
    const gatedApp = express();
    let markStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    gatedApp.post("/upload", createUploadConcurrencyGate(1), (_req, res) => {
      markStarted();
      setTimeout(() => res.sendStatus(204), 50);
    });

    const firstRequest = request(gatedApp).post("/upload").send({ ok: true }).expect(204);
    const firstResponse = firstRequest.then((response) => response);
    await started;
    await request(gatedApp).post("/upload").send({ ok: true }).expect(503);
    await firstResponse;
    await request(gatedApp).post("/upload").send({ ok: true }).expect(204);
  });

  it("enforces per-request and per-file byte budgets while streaming", async () => {
    const guard = createUploadRequestSizeGuard(100);
    let nextCalled = false;
    let statusCode = 0;
    let responseBody: unknown;
    const req = { get: () => "101" } as unknown as import("express").Request;
    const res = {
      status(code: number) { statusCode = code; return this; },
      json(body: unknown) { responseBody = body; return this; },
    } as unknown as import("express").Response;
    guard(req, res, () => { nextCalled = true; });
    expect(nextCalled).toBe(false);
    expect(statusCode).toBe(413);
    expect(responseBody).toMatchObject({ success: false });

    const storage = new AggregateMemoryStorage(10, 8);
    const fakeRequest = {} as import("express").Request;
    const handle = (bytes: number) => new Promise<unknown>((resolve) => {
      storage._handleFile(fakeRequest, {
        stream: Readable.from([Buffer.alloc(bytes)]),
      } as Express.Multer.File, (error, _info) => resolve(error));
    });
    await expect(handle(9)).resolves.toBeInstanceOf(PerFileUploadSizeError);
    const aggregateStorage = new AggregateMemoryStorage(10, 8);
    const first = await new Promise<unknown>((resolve) => {
      aggregateStorage._handleFile(fakeRequest, {
        stream: Readable.from([Buffer.alloc(6)]),
      } as Express.Multer.File, (error) => resolve(error));
    });
    expect(first).toBeUndefined();
    await expect(new Promise<unknown>((resolve) => {
      aggregateStorage._handleFile(fakeRequest, {
        stream: Readable.from([Buffer.alloc(5)]),
      } as Express.Multer.File, (error) => resolve(error));
    })).resolves.toBeInstanceOf(AggregateUploadSizeError);
  });

  it("keeps S3 objects private and signs bounded GET URLs", async () => {
    const commands: unknown[] = [];
    const client = new S3Client({
      region: "us-east-1",
      credentials: { accessKeyId: "test-access-key", secretAccessKey: "test-secret-key" },
    });
    const recordingClient = {
      send: async (command: unknown) => { commands.push(command); return {}; },
    } as unknown as S3Client;
    const uploadAdapter = new S3StorageAdapter(recordingClient, "private-test-bucket");
    const signingAdapter = new S3StorageAdapter(client, "private-test-bucket");
    await uploadAdapter.upload({
      key: "documents/507f1f77bcf86cd799439011/00000000-0000-4000-8000-000000000001.pdf",
      buffer: Buffer.from("private test"),
      contentType: "application/pdf",
    });
    expect(commands[0]).toBeInstanceOf(PutObjectCommand);
    expect((commands[0] as PutObjectCommand).input.ACL).toBe("private");

    const signed = await signingAdapter.getSignedDownloadUrl(
      "documents/507f1f77bcf86cd799439011/00000000-0000-4000-8000-000000000001.pdf",
      { expiresInSeconds: 60 },
    );
    expect(signed).toContain("X-Amz-Expires=60");
    expect(signed).toContain("X-Amz-SignedHeaders=host");
    await expect(signingAdapter.getSignedDownloadUrl("key", { expiresInSeconds: 604801 })).rejects.toThrow(/lifetime/);
    client.destroy();
  });
});

async function createPdfBuffer(pageCount: number) {
  const pdf = await PDFDocument.create();
  for (let index = 0; index < pageCount; index += 1) {
    pdf.addPage();
  }
  return Buffer.from(await pdf.save());
}

function documentStorageKey(shopId: unknown, suffix: string) {
  return `documents/${String(shopId)}/00000000-0000-4000-8000-${suffix}.pdf`;
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();

  process.env.NODE_ENV = "test";
  process.env.MONGODB_URI = mongo.getUri();
  process.env.JWT_SECRET = "test-secret-that-is-long-enough-for-validation";
  process.env.FRONTEND_URL = "http://localhost:3000";
  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  process.env.MAX_COPIES_PER_ORDER = "99";
  process.env.DISPLAY_TOKEN_COOLDOWN_MINUTES = "30";
  process.env.UPLOAD_DIR = "D:/ShopQR/.test-uploads";

  ({ app } = await import("../src/app.js"));

  await mongoose.connect(process.env.MONGODB_URI);
  await ensureOrderIndexes();
  await ensureDocumentStorageIndexes();
}, 600000);

afterAll(async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }

  if (mongo) {
    await mongo.stop();
  }
});
describe("shopkeeper onboarding", () => {
  const credentials = {
    name: "Asha Sharma",
    email: "  Asha@Example.com  ",
    password: "secure-password-123",
  };
  let publicShopCode = "";
  let csrfToken = "";
  let shopkeeperAgent: ReturnType<typeof request.agent>;
  it("preserves environment defaults for omitted variables", () => {
    const parsed = envSchema.parse({
      MONGODB_URI: "mongodb://localhost/shopqr-test",
      JWT_SECRET: "test-secret-that-is-long-enough-for-validation",
      FRONTEND_URL: "http://localhost:3000",
      NEXT_PUBLIC_APP_URL: "http://localhost:3000",
    });

    expect(parsed).toMatchObject({
      NODE_ENV: "development",
      PORT: 5000,
      JWT_EXPIRES_IN: "7d",
      COOKIE_SAME_SITE: "lax",
      UPLOAD_DIR: "private-uploads",
      STORAGE_PROVIDER: "local",
      DOCUMENT_RETENTION_HOURS: 24,
      DOCUMENT_CLEANUP_INTERVAL_HOURS: 1,
      DOCUMENT_DOWNLOAD_URL_TTL_SECONDS: 60,
      MAX_FILES_PER_ORDER: 10,
      MAX_UPLOAD_REQUEST_BYTES: 25 * 1024 * 1024,
      MAX_CONCURRENT_UPLOADS: 2,
      TRUST_PROXY_HOPS: 0,
      MAX_COPIES_PER_ORDER: 99,
      DISPLAY_TOKEN_COOLDOWN_MINUTES: 30,
    });
  });
  it("requires explicit private object storage and Render proxy settings in production", () => {
    const required = {
      NODE_ENV: "production",
      MONGODB_URI: "mongodb://localhost/shopqr-test",
      JWT_SECRET: "test-secret-that-is-long-enough-for-validation",
      FRONTEND_URL: "https://shop.example.test",
      NEXT_PUBLIC_APP_URL: "https://shop.example.test",
    };
    expect(() => envSchema.parse(required)).toThrow(/STORAGE_PROVIDER/);
    expect(() => envSchema.parse({
      ...required,
      STORAGE_PROVIDER: "s3",
      S3_BUCKET: "private-documents",
      S3_REGION: "us-east-1",
      TRUST_PROXY_HOPS: "2",
    })).not.toThrow();
    expect(() => envSchema.parse({
      ...required,
      STORAGE_PROVIDER: "local",
      TRUST_PROXY_HOPS: "2",
    })).toThrow(/STORAGE_PROVIDER/);
  });
  it("registers, authenticates, creates a shop and generates a private session QR", async () => {
    const agent = request.agent(app);
    shopkeeperAgent = agent;
    const registration = await agent
      .post("/api/auth/register")
      .send(credentials)
      .expect(201);
    expect(registration.body.data.user.email).toBe("asha@example.com");
    const sessionCookie = (registration.headers["set-cookie"] as string[])
      .find((cookie) => cookie.startsWith("shopqr_token="));
    expect(sessionCookie).toContain("SameSite=Lax");
    expect(sessionCookie).toContain("HttpOnly");
    expect(sessionCookie).not.toContain("Secure");
    await agent.get("/api/auth/me").expect(200);
    const csrf = await agent.get("/api/auth/csrf").expect(200);
    csrfToken = csrf.body.data.csrfToken;
    const csrfCookie = (csrf.headers["set-cookie"] as string[])
      .find((cookie) => cookie.startsWith("shopqr_csrf="));
    expect(csrfCookie).toContain("SameSite=Lax");
    expect(csrfCookie).not.toContain("HttpOnly");
    expect(csrfCookie).not.toContain("Secure");
    const shopInput = {
      shopName: "Asha Print Hub",
      ownerName: "Asha Sharma",
      phone: "9876543210",
      address: "12 College Road",
      city: "Lucknow",
      state: "Uttar Pradesh",
      pincode: "226001",
      pricing: { blackWhitePerPage: 2, colourPerPage: 10 },
    };
    await agent
      .post("/api/shops")
      .send(shopInput)
      .set("Origin", "http://localhost:3000")
      .expect(403);
    const invalidPricing = await agent
      .post("/api/shops")
      .send({
        ...shopInput,
        pricing: { blackWhitePerPage: -1, colourPerPage: 10 },
      })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", csrfToken)
      .expect(400);
    expect(invalidPricing.body).toMatchObject({
      success: false,
      message: expect.any(String),
    });
    const shop = await agent
      .post("/api/shops")
      .send(shopInput)
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", csrfToken)
      .expect(201);
    expect(shop.body.data.shop.publicShopCode).toMatch(/^[A-Z2-9]{9}$/);
    publicShopCode = shop.body.data.shop.publicShopCode;
    const qr = await agent.get("/api/shops/me/qr").expect(200);
    expect(qr.body.data.qr.url).toContain(
      `/shop/${shop.body.data.shop.publicShopCode}`,
    );
    expect(qr.body.data.qr.dataUrl).toMatch(/^data:image\/png;base64,/);
  });
  it("serves an allowlisted public shop page and handles missing shops", async () => {
    const response = await request(app)
      .get(`/api/public/shops/${publicShopCode}`)
      .expect(200);
    expect(response.body.data.shop).toMatchObject({
      shopName: "Asha Print Hub",
      city: "Lucknow",
      isActive: true,
    });
    expect(response.body.data.shop).not.toHaveProperty("ownerId");
    expect(response.body.data.shop).not.toHaveProperty("__v");
    await request(app).get("/api/public/shops/UNKNOWN99").expect(404);
  });
  it("accepts supported documents and rejects invalid file signatures", async () => {
    const upload = await request(app)
      .post(`/api/public/shops/${publicShopCode}/documents`)
      .attach("document", await createPdfBuffer(1), {
        filename: "assignment.pdf",
        contentType: "application/pdf",
      })
      .expect(201);
    expect(upload.body.data.document.originalName).toBe("assignment.pdf");
    expect(upload.body.data.document.accessToken).toEqual(expect.any(String));
    expect(upload.body.data.document.storageName).toBeUndefined();

    const secondUpload = await request(app)
      .post(`/api/public/shops/${publicShopCode}/documents`)
      .attach("document", await createPdfBuffer(1), {
        filename: "assignment-2.pdf",
        contentType: "application/pdf",
      })
      .expect(201);
    expect(secondUpload.body.data.document.originalName).toBe(
      "assignment-2.pdf",
    );
    expect(secondUpload.body.data.document.id).not.toBe(
      upload.body.data.document.id,
    );

    for (const copies of [0, 100]) {
      const invalidCopies = await request(app)
        .post(`/api/public/shops/${publicShopCode}/orders`)
        .send({
          documentId: upload.body.data.document.id,
          accessToken: upload.body.data.document.accessToken,
          customerSessionId: "customer-session-123456",
          printOptions: {
            colour: false,
            paperSize: "A4",
            doubleSided: false,
            copies,
          },
        })
        .expect(400);
      expect(invalidCopies.body).toMatchObject({
        success: false,
        message: expect.any(String),
      });
    }

    const order = await request(app)
      .post(`/api/public/shops/${publicShopCode}/orders`)
      .send({
        documentId: upload.body.data.document.id,
        accessToken: upload.body.data.document.accessToken,
        customerSessionId: "customer-session-123456",
        customerName: "Riya",
        customerPhone: "9876543210",
        printMode: "ONLINE",
        printOptions: {
          colour: false,
          paperSize: "A4",
          doubleSided: false,
          copies: 2,
        },
      })
      .expect(201);
    expect(order.body.data.order.orderNumber).toMatch(/^A\d{7}$/);
    expect(order.body.data.order.trackingToken).toEqual(expect.any(String));
    expect(order.body.data.order).toMatchObject({
      displayToken: "001",
      printMode: "ONLINE",
    });
    expect(order.body.data.order.confirmationToken).toEqual(expect.any(String));
    expect(order.body.data.order.estimatedPrice).toBe(4);
    const tracked = await request(app)
      .get(`/api/public/orders/${order.body.data.order.orderNumber}`)
      .query({ trackingToken: order.body.data.order.trackingToken })
      .expect(200);
    expect(tracked.body.data.order).toMatchObject({
      orderNumber: order.body.data.order.orderNumber,
      status: "PENDING",
      shopName: "Asha Print Hub",
    });
    expect(tracked.body.data.order.statusHistory).toEqual([
      expect.objectContaining({ status: "PENDING" }),
    ]);
    expect(tracked.body.data.order).not.toHaveProperty("trackingToken");
    expect(tracked.body.data.order).not.toHaveProperty("documentId");
    await request(app)
      .get(`/api/public/orders/${order.body.data.order.orderNumber}`)
      .query({ trackingToken: "wrong-token" })
      .expect(404);
    const missingTrackingToken = await request(app)
      .get(`/api/public/orders/${order.body.data.order.orderNumber}`)
      .expect(400);
    expect(missingTrackingToken.body).toMatchObject({
      success: false,
      message: expect.any(String),
    });
    await request(app)
      .post(`/api/public/orders/${order.body.data.order.orderNumber}/confirmation`)
      .send({ confirmationToken: "00000000-0000-0000-0000-000000000000" })
      .expect(404);
    await request(app)
      .post(`/api/public/orders/${order.body.data.order.orderNumber}/confirmation`)
      .send({ confirmationToken: "not-a-guid" })
      .expect(400);
    await request(app)
      .post("/api/public/shops/UNKNOWN99/orders")
      .send({
        documentId: upload.body.data.document.id,
        accessToken: upload.body.data.document.accessToken,
        customerSessionId: "customer-session-123456",
        idempotencyKey: "00000000-0000-0000-0000-000000000000",
        printOptions: {
          colour: false,
          paperSize: "A4",
          doubleSided: false,
          copies: 1,
        },
      })
      .expect(400, { success: false, message: "Shop not found or unavailable" });

    await request(app).get("/api/shops/me/orders").expect(401);
    const shopkeeper = request.agent(app);
    await shopkeeper
      .post("/api/auth/login")
      .send({ email: credentials.email, password: credentials.password })
      .expect(200);
    const shopkeeperCsrf = await shopkeeper.get("/api/auth/csrf").expect(200);
    const inbox = await shopkeeper.get("/api/shops/me/orders").expect(200);
    expect(inbox.body.data.orders[0]).toMatchObject({
      orderNumber: order.body.data.order.orderNumber,
      status: "PENDING",
      document: { originalName: "assignment.pdf" },
    });
    expect(inbox.body.data.orders[0]).not.toHaveProperty("trackingTokenHash");
    expect(inbox.body.data.orders[0]).not.toHaveProperty("customerSessionId");
    expect(inbox.body.data.orders[0]).not.toHaveProperty("shopId");
    expect(inbox.body.data.orders[0]).not.toHaveProperty("documentId");
    expect(inbox.body.data.orders[0]).not.toHaveProperty("document.mimeType");
    expect(Object.keys(inbox.body.data.orders[0]).sort()).toEqual([
      "createdAt",
      "customerName",
      "customerPhone",
      "displayToken",
      "document",
      "estimatedPrice",
      "orderNumber",
      "printMode",
      "printOptions",
      "status",
      "totalPages",
    ]);
    await request(app)
      .get(`/api/shops/me/orders/${order.body.data.order.orderNumber}/document`)
      .expect(401);
    const download = await shopkeeper
      .get(`/api/shops/me/orders/${order.body.data.order.orderNumber}/document`)
      .expect(200);
    expect(download.headers["content-type"]).toContain("application/pdf");
    expect(download.headers["content-disposition"]).toContain("assignment.pdf");
    expect(download.headers["cache-control"]).toContain("private");
    expect(download.body.toString()).toContain("%PDF-1.7");
    const print = await shopkeeper
      .get(
        `/api/shops/me/orders/${order.body.data.order.orderNumber}/document/print`,
      )
      .expect(200);
    expect(print.headers["content-type"]).toContain("application/pdf");
    expect(print.headers["content-disposition"]).toContain("inline");
    expect(print.headers["content-disposition"]).not.toContain("attachment");
    expect(print.headers["cache-control"]).toContain("private");
    expect(print.body.toString()).toContain("%PDF-1.7");
    await shopkeeper
      .patch(`/api/shops/me/orders/${order.body.data.order.orderNumber}/status`)
      .send({ status: "ACCEPTED" })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", shopkeeperCsrf.body.data.csrfToken)
      .expect(200);
    expect(
      (await shopkeeper.get("/api/shops/me/orders")).body.data.orders[0].status,
    ).toBe("ACCEPTED");
    const invalidStatus = await shopkeeper
      .patch(`/api/shops/me/orders/${order.body.data.order.orderNumber}/status`)
      .send({ status: "NOT_A_STATUS" })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", shopkeeperCsrf.body.data.csrfToken)
      .expect(400);
    expect(invalidStatus.body).toMatchObject({
      success: false,
      message: expect.any(String),
    });
    const updatedTracking = await request(app)
      .get(`/api/public/orders/${order.body.data.order.orderNumber}`)
      .query({ trackingToken: order.body.data.order.trackingToken })
      .expect(200);
    expect(updatedTracking.body.data.order.statusHistory).toEqual([
      expect.objectContaining({ status: "PENDING" }),
      expect.objectContaining({ status: "ACCEPTED" }),
    ]);

    await request(app)
      .post(`/api/public/shops/${publicShopCode}/orders`)
      .send({
        documentId: upload.body.data.document.id,
        accessToken: "wrong-token",
        customerSessionId: "customer-session-123456",
        printOptions: {
          colour: false,
          paperSize: "A4",
          doubleSided: false,
          copies: 1,
        },
      })
      .expect(400);

    await request(app)
      .post(`/api/public/shops/${publicShopCode}/documents`)
      .attach("document", Buffer.from("not really a pdf"), {
        filename: "malformed.pdf",
        contentType: "application/pdf",
      })
      .expect(400);

    await request(app)
      .post(`/api/public/shops/${publicShopCode}/documents`)
      .attach("document", Buffer.from("not really a png"), {
        filename: "fake.png",
        contentType: "image/png",
      })
      .expect(400);

    const maximumCopiesOrder = await request(app)
      .post(`/api/public/shops/${publicShopCode}/orders`)
      .send({
        documentId: secondUpload.body.data.document.id,
        accessToken: secondUpload.body.data.document.accessToken,
        customerSessionId: "customer-session-maximum-copies",
        printOptions: {
          colour: false,
          paperSize: "A4",
          doubleSided: false,
          copies: 99,
        },
      })
      .expect(201);
    expect(maximumCopiesOrder.body.data.order.printOptions.copies).toBe(99);
  });
  it("rejects oversized, excessive, and unexpected multipart uploads", async () => {
    const path = `/api/public/shops/${publicShopCode}/documents`;
    let tooManyFiles = request(app).post(path);
    for (let index = 0; index < 11; index += 1) {
      tooManyFiles = tooManyFiles.attach("document", Buffer.from("x"), {
        filename: `file-${index}.pdf`,
        contentType: "application/pdf",
      });
    }
    await tooManyFiles.expect(400);

    await request(app)
      .post(path)
      .attach("unexpected", Buffer.from("x"), {
        filename: "unexpected.pdf",
        contentType: "application/pdf",
      })
      .expect(400);
  }, 60000);

  it("requires access tokens for the legacy document order fields", async () => {
    const createdShop = await Shop.findOne({ publicShopCode }).select("_id").lean();
    expect(createdShop).not.toBeNull();
    const uploaded = await request(app)
      .post(`/api/public/shops/${publicShopCode}/documents`)
      .attach("document", await createPdfBuffer(1), {
        filename: "mandatory-token.pdf",
        contentType: "application/pdf",
      })
      .expect(201);
    const { id, accessToken } = uploaded.body.data.document;
    const base = {
      customerSessionId: `customer-session-${crypto.randomUUID()}`,
      printOptions: { colour: false, paperSize: "A4", doubleSided: false, copies: 1 },
    };

    await request(app)
      .post(`/api/public/shops/${publicShopCode}/orders`)
      .send({ ...base, documentId: id })
      .expect(400);
    await request(app)
      .post(`/api/public/shops/${publicShopCode}/orders`)
      .send({ ...base, documentIds: [id] })
      .expect(400);
    await request(app)
      .post(`/api/public/shops/${publicShopCode}/orders`)
      .send({ ...base, documentIds: [id], accessToken: "incorrect-token" })
      .expect(400);

    const validLegacyOrder = await request(app)
      .post(`/api/public/shops/${publicShopCode}/orders`)
      .send({ ...base, documentIds: [id], accessToken })
      .expect(201);
    expect(validLegacyOrder.body.data.order.orderNumber).toMatch(/^A\d{7}$/);
  });

  it("allocates unique per-shop tokens, separates offline tracking, and preserves legacy tracking", async () => {
    const tokenAgent = request.agent(app);
    const tokenCredentials = {
      name: "Token Owner",
      email: "tokens@example.com",
      password: "token-owner-password",
    };
    await tokenAgent
      .post("/api/auth/register")
      .send(tokenCredentials)
      .expect(201);
    const csrf = await tokenAgent.get("/api/auth/csrf").expect(200);
    const createdShop = await tokenAgent
      .post("/api/shops")
      .send({
        shopName: "Token Print Shop",
        ownerName: "Token Owner",
        phone: "9876543233",
        address: "22 Token Road",
        city: "Indore",
        state: "Madhya Pradesh",
        pincode: "452001",
        pricing: { blackWhitePerPage: 2, colourPerPage: 10 },
      })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", csrf.body.data.csrfToken)
      .expect(201);
    const tokenShopCode = createdShop.body.data.shop.publicShopCode;
    const uploaded = await request(app)
      .post(`/api/public/shops/${tokenShopCode}/documents`)
      .attach("document", await createPdfBuffer(1), {
        filename: "token.pdf",
        contentType: "application/pdf",
      })
      .expect(201);
    const documentRef = {
      id: uploaded.body.data.document.id,
      accessToken: uploaded.body.data.document.accessToken,
    };
    const beforeRejectedOrder = await Order.countDocuments({
      shopId: createdShop.body.data.shop._id,
    });
    await request(app)
      .post(`/api/public/shops/${tokenShopCode}/orders`)
      .send({
        documents: [{ ...documentRef, accessToken: "invalid-access-token" }],
        customerSessionId: "customer-session-invalid-doc-123",
        printOptions: {
          colour: false,
          paperSize: "A4",
          doubleSided: false,
          copies: 1,
        },
      })
      .expect(400);
    expect(
      await Order.countDocuments({ shopId: createdShop.body.data.shop._id }),
    ).toBe(beforeRejectedOrder);
    const postOrder = (payload: Record<string, unknown>) =>
      request(app)
        .post(`/api/public/shops/${tokenShopCode}/orders`)
        .send({
          documents: [documentRef],
          customerSessionId: `customer-session-${crypto.randomUUID()}`,
          printOptions: {
            colour: false,
            paperSize: "A4",
            doubleSided: false,
            copies: 1,
          },
          ...payload,
        });

    const simultaneous = await Promise.all([
      postOrder({ printMode: "OFFLINE" }).expect(201),
      postOrder({ printMode: "OFFLINE" }).expect(201),
    ]);
    const offlineOrders = simultaneous.map(
      (response) => response.body.data.order,
    );
    expect(
      offlineOrders
        .map((order: { displayToken: string }) => order.displayToken)
        .sort(),
    ).toEqual(["001", "002"]);
    expect(
      offlineOrders.every(
        (order: { printMode: string }) => order.printMode === "OFFLINE",
      ),
    ).toBe(true);
    expect(
      offlineOrders.every(
        (order: { trackingToken?: string }) => !order.trackingToken,
      ),
    ).toBe(true);
    await request(app)
      .get(`/api/public/orders/${offlineOrders[0].orderNumber}`)
      .query({ trackingToken: offlineOrders[0].displayToken })
      .expect(404);
    await request(app)
      .post(`/api/public/orders/${offlineOrders[0].orderNumber}/confirmation`)
      .send({ confirmationToken: offlineOrders[0].confirmationToken })
      .expect(200);
    await request(app)
      .post(`/api/public/orders/${offlineOrders[0].orderNumber}/confirmation`)
      .send({ confirmationToken: offlineOrders[1].confirmationToken })
      .expect(404);

    const idempotencyKey = crypto.randomUUID();
    const onlinePayload = {
      printMode: "ONLINE",
      idempotencyKey,
      customerSessionId: "customer-session-online-token-123",
    };
    const onlineFirst = await postOrder(onlinePayload).expect(201);
    const onlineRetry = await postOrder(onlinePayload).expect(201);
    expect(onlineRetry.body.data.order.orderNumber).toBe(
      onlineFirst.body.data.order.orderNumber,
    );
    expect(onlineRetry.body.data.order.displayToken).toBe(
      onlineFirst.body.data.order.displayToken,
    );
    expect(onlineFirst.body.data.order.trackingToken).toEqual(
      expect.any(String),
    );
    await postOrder({
      ...onlinePayload,
      printOptions: {
        colour: true,
        paperSize: "A3",
        doubleSided: true,
        copies: 2,
      },
    }).expect(409);
    await request(app)
      .get(`/api/public/orders/${onlineFirst.body.data.order.orderNumber}`)
      .query({ trackingToken: onlineFirst.body.data.order.trackingToken })
      .expect(200);
    await request(app)
      .post(`/api/public/shops/${tokenShopCode}/orders`)
      .send({
        documents: [documentRef],
        customerSessionId: "customer-session-invalid-mode-123",
        printMode: "REMOTE",
        printOptions: {
          colour: false,
          paperSize: "A4",
          doubleSided: false,
          copies: 1,
        },
      })
      .expect(400);

    await Order.updateOne(
      { orderNumber: onlineFirst.body.data.order.orderNumber },
      { $unset: { printMode: "" } },
    );
    await request(app)
      .get(`/api/public/orders/${onlineFirst.body.data.order.orderNumber}`)
      .query({ trackingToken: onlineFirst.body.data.order.trackingToken })
      .expect(200);

    const released = offlineOrders.find(
      (order: { displayToken: string }) => order.displayToken === "001",
    )!;
    for (const status of ["ACCEPTED", "PRINTING", "READY", "COMPLETED"]) {
      await tokenAgent
        .patch(`/api/shops/me/orders/${released.orderNumber}/status`)
        .send({ status })
        .set("Origin", "http://localhost:3000")
        .set("X-CSRF-Token", csrf.body.data.csrfToken)
        .expect(200);
      if (status === "READY") {
        expect(
          (await Order.findOne({ orderNumber: released.orderNumber }).lean())
            ?.tokenReserved,
        ).toBe(true);
      }
    }
    const releasedOrder = await Order.findOne({
      orderNumber: released.orderNumber,
    }).lean();
    expect(releasedOrder?.tokenReserved).toBe(false);
    expect(releasedOrder?.tokenReusableAt?.getTime()).toBeGreaterThan(
      Date.now(),
    );
    const duringCooldown = await postOrder({ printMode: "OFFLINE" }).expect(
      201,
    );
    expect(duringCooldown.body.data.order.displayToken).toBe("004");

    await Order.updateOne(
      { orderNumber: released.orderNumber },
      { tokenReusableAt: new Date(0) },
    );
    const afterCooldown = await postOrder({ printMode: "OFFLINE" }).expect(201);
    expect(afterCooldown.body.data.order.displayToken).toBe("001");

    const cancelled = await postOrder({ printMode: "OFFLINE" }).expect(201);
    await tokenAgent
      .patch(
        `/api/shops/me/orders/${cancelled.body.data.order.orderNumber}/status`,
      )
      .send({ status: "CANCELLED" })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", csrf.body.data.csrfToken)
      .expect(200);
    expect(
      (
        await Order.findOne({
          orderNumber: cancelled.body.data.order.orderNumber,
        }).lean()
      )?.tokenReserved,
    ).toBe(false);
  });

  it("keeps token sequences independent across shops and rejects exhausted capacity", async () => {
    const otherAgent = request.agent(app);
    await otherAgent
      .post("/api/auth/register")
      .send({
        name: "Second Owner",
        email: "second-token-shop@example.com",
        password: "second-token-password",
      })
      .expect(201);
    const csrf = await otherAgent.get("/api/auth/csrf").expect(200);
    const shop = await otherAgent
      .post("/api/shops")
      .send({
        shopName: "Independent Token Shop",
        ownerName: "Second Owner",
        phone: "9876543244",
        address: "33 Separate Road",
        city: "Bhopal",
        state: "Madhya Pradesh",
        pincode: "462001",
        pricing: { blackWhitePerPage: 2, colourPerPage: 10 },
      })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", csrf.body.data.csrfToken)
      .expect(201);
    const code = shop.body.data.shop.publicShopCode;
    const uploaded = await request(app)
      .post(`/api/public/shops/${code}/documents`)
      .attach("document", await createPdfBuffer(1), {
        filename: "capacity.pdf",
        contentType: "application/pdf",
      })
      .expect(201);
    const body = {
      documents: [
        {
          id: uploaded.body.data.document.id,
          accessToken: uploaded.body.data.document.accessToken,
        },
      ],
      customerSessionId: "customer-session-capacity-123",
      printOptions: {
        colour: false,
        paperSize: "A4",
        doubleSided: false,
        copies: 1,
      },
    };
    const first = await request(app)
      .post(`/api/public/shops/${code}/orders`)
      .send(body)
      .expect(201);
    expect(first.body.data.order.displayToken).toBe("001");

    const remainingTokens = Array.from({ length: 998 }, (_value, index) =>
      String(index + 2).padStart(3, "0"),
    );
    await Order.insertMany(
      remainingTokens.map((displayToken, index) => ({
        orderNumber: `X${String(index).padStart(7, "0")}`,
        shopId: shop.body.data.shop._id,
        customerSessionId: "customer-session-capacity-seed-123",
        printOptions: {
          colour: false,
          paperSize: "A4",
          doubleSided: false,
          copies: 1,
        },
        totalPages: 1,
        estimatedPrice: 2,
        status: "PENDING",
        displayToken,
        tokenReserved: true,
      })),
    );
    await request(app)
      .post(`/api/public/shops/${code}/orders`)
      .send({
        ...body,
        customerSessionId: "customer-session-capacity-full-123",
      })
      .expect(409);
  });

  it("supports one order containing many documents and prices all pages from actual document counts", async () => {
    const multiAgent = request.agent(app);
    const multiCredentials = {
      name: "Maya Singh",
      email: "maya@example.com",
      password: "secure-password-456",
    };
    const multiReg = await multiAgent
      .post("/api/auth/register")
      .send(multiCredentials)
      .expect(201);
    expect(multiReg.body.data.user.email).toBe(multiCredentials.email);

    const multiCsrf = await multiAgent.get("/api/auth/csrf").expect(200);
    const multiShop = await multiAgent
      .post("/api/shops")
      .send({
        shopName: "Maya Print Studio",
        ownerName: "Maya Singh",
        phone: "9876543222",
        address: "19 Market Road",
        city: "Jaipur",
        state: "Rajasthan",
        pincode: "302001",
        pricing: { blackWhitePerPage: 2, colourPerPage: 10 },
      })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", multiCsrf.body.data.csrfToken)
      .expect(201);

    const multiShopCode = multiShop.body.data.shop.publicShopCode;
    const uploadedResume = await request(app)
      .post(`/api/public/shops/${multiShopCode}/documents`)
      .attach("document", await createPdfBuffer(2), {
        filename: "resume.pdf",
        contentType: "application/pdf",
      })
      .expect(201);
    expect(uploadedResume.body.data.document.pageCount).toBe(2);

    const uploadedMarksheet = await request(app)
      .post(`/api/public/shops/${multiShopCode}/documents`)
      .attach("document", await createPdfBuffer(4), {
        filename: "marksheet.pdf",
        contentType: "application/pdf",
      })
      .expect(201);
    expect(uploadedMarksheet.body.data.document.pageCount).toBe(4);

    const uploadedPhoto = await request(app)
      .post(`/api/public/shops/${multiShopCode}/documents`)
      .attach(
        "document",
        Buffer.from([
          255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 1, 1, 0, 72, 0, 72,
          0, 0, 255, 219, 0, 67, 0, 8, 6, 6, 7, 6, 5, 8, 7, 7, 7, 9, 9, 8, 10,
          12, 13, 12, 11, 11, 12, 25, 18, 19, 15, 20, 29, 26, 27, 28, 34, 32,
          32, 35, 37, 39, 38, 36, 35, 31, 37, 42, 44, 45, 46, 41, 43, 47, 50,
          51, 52, 55, 58, 57, 56, 60, 63, 62, 61, 60, 58, 58, 63,
        ]),
        { filename: "photo.jpg", contentType: "image/jpeg" },
      )
      .expect(201);
    expect(uploadedPhoto.body.data.document.pageCount).toBe(1);

    const order = await request(app)
      .post(`/api/public/shops/${multiShopCode}/orders`)
      .send({
        documents: [
          {
            id: uploadedResume.body.data.document.id,
            accessToken: uploadedResume.body.data.document.accessToken,
          },
          {
            id: uploadedMarksheet.body.data.document.id,
            accessToken: uploadedMarksheet.body.data.document.accessToken,
          },
          {
            id: uploadedPhoto.body.data.document.id,
            accessToken: uploadedPhoto.body.data.document.accessToken,
          },
        ],
        customerSessionId: "customer-session-multi-123456",
        printOptions: {
          colour: false,
          paperSize: "A4",
          doubleSided: false,
          copies: 2,
        },
      })
      .expect(201);

    expect(order.body.data.order.estimatedPrice).toBe(28);
    expect(order.body.data.order).toMatchObject({
      printMode: "OFFLINE",
      displayToken: "001",
    });
    expect(order.body.data.order.trackingToken).toBeUndefined();
    expect(order.body.data.order.totalPages).toBe(7);

    const shopkeeper = request.agent(app);
    await shopkeeper
      .post("/api/auth/login")
      .send({
        email: multiCredentials.email,
        password: multiCredentials.password,
      })
      .expect(200);

    const inbox = await shopkeeper.get("/api/shops/me/orders").expect(200);
    const createdOrder = inbox.body.data.orders.find(
      (entry: { orderNumber: string }) =>
        entry.orderNumber === order.body.data.order.orderNumber,
    );
    expect(createdOrder).toBeTruthy();
    expect(createdOrder.documents).toHaveLength(3);
    expect(
      createdOrder.documents.map(
        (entry: { originalName: string }) => entry.originalName,
      ),
    ).toEqual(
      expect.arrayContaining(["resume.pdf", "marksheet.pdf", "photo.jpg"]),
    );
    expect(createdOrder.estimatedPrice).toBe(28);

    await request(app)
      .post(`/api/public/shops/${multiShopCode}/orders`)
      .send({
        documents: [
          {
            id: uploadedResume.body.data.document.id,
            accessToken: "wrong-token",
          },
        ],
        customerSessionId: "customer-session-invalid-123456",
        printOptions: {
          colour: false,
          paperSize: "A4",
          doubleSided: false,
          copies: 1,
        },
      })
      .expect(400);

    const legacyUpload = await request(app)
      .post(`/api/public/shops/${multiShopCode}/documents`)
      .attach("document", await createPdfBuffer(1), {
        filename: "legacy.pdf",
        contentType: "application/pdf",
      })
      .expect(201);

    const legacyOrder = await request(app)
      .post(`/api/public/shops/${multiShopCode}/orders`)
      .send({
        documentId: legacyUpload.body.data.document.id,
        accessToken: legacyUpload.body.data.document.accessToken,
        customerSessionId: "customer-session-legacy-123456",
        printMode: "ONLINE",
        printOptions: {
          colour: false,
          paperSize: "A4",
          doubleSided: false,
          copies: 1,
        },
      })
      .expect(201);

    await Order.updateOne(
      { orderNumber: legacyOrder.body.data.order.orderNumber },
      { $unset: { printMode: "" } },
    );

    const legacyTracked = await request(app)
      .get(`/api/public/orders/${legacyOrder.body.data.order.orderNumber}`)
      .query({ trackingToken: legacyOrder.body.data.order.trackingToken })
      .expect(200);
    expect(legacyTracked.body.data.order.orderNumber).toBe(
      legacyOrder.body.data.order.orderNumber,
    );
  });

  it("requires valid CSRF and trusted origin for shop status updates", async () => {
    const shopkeeper = request.agent(app);
    await shopkeeper
      .post("/api/auth/login")
      .send({ email: credentials.email, password: credentials.password })
      .expect(200);
    const csrf = await shopkeeper.get("/api/auth/csrf").expect(200);

    const documentUpload = await request(app)
      .post(`/api/public/shops/${publicShopCode}/documents`)
      .attach("document", await createPdfBuffer(1), {
        filename: "csrf-order.pdf",
        contentType: "application/pdf",
      })
      .expect(201);

    const nextOrder = await request(app)
      .post(`/api/public/shops/${publicShopCode}/orders`)
      .send({
        documentId: documentUpload.body.data.document.id,
        accessToken: documentUpload.body.data.document.accessToken,
        customerSessionId: "customer-session-csrf-123",
        printOptions: {
          colour: false,
          paperSize: "A4",
          doubleSided: false,
          copies: 1,
        },
      })
      .expect(201);

    const statusPath = `/api/shops/me/orders/${nextOrder.body.data.order.orderNumber}/status`;
    const missingToken = await shopkeeper
      .patch(statusPath)
      .send({ status: "ACCEPTED" })
      .set("Origin", "http://localhost:3000")
      .expect(403);
    expect(missingToken.body.message).toBe("CSRF validation failed");
    await shopkeeper
      .patch(statusPath)
      .send({ status: "ACCEPTED" })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", "wrong-token")
      .expect(403);
    const untrustedOrigin = await shopkeeper
      .patch(statusPath)
      .send({ status: "ACCEPTED" })
      .set("Origin", "https://evil.example")
      .set("X-CSRF-Token", csrf.body.data.csrfToken)
      .expect(403);
    expect(untrustedOrigin.body.message).toBe("Trusted origin required");
    await shopkeeper
      .patch(statusPath)
      .send({ status: "ACCEPTED" })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", csrf.body.data.csrfToken)
      .expect(200);

    const secondShopkeeper = request.agent(app);
    await secondShopkeeper
      .post("/api/auth/register")
      .send({
        name: "Rohan Verma",
        email: "rohan@example.com",
        password: "secure-password-789",
      })
      .expect(201);
    const secondCsrf = await secondShopkeeper.get("/api/auth/csrf").expect(200);
    await secondShopkeeper
      .patch(statusPath)
      .send({ status: "READY" })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", secondCsrf.body.data.csrfToken)
      .expect(404);
  });
  it("allows a shopkeeper to confirm or edit final prices before the order is locked", async () => {
    const shopkeeper = request.agent(app);
    await shopkeeper
      .post("/api/auth/login")
      .send({ email: credentials.email, password: credentials.password })
      .expect(200);
    const csrf = await shopkeeper.get("/api/auth/csrf").expect(200);

    const upload = await request(app)
      .post(`/api/public/shops/${publicShopCode}/documents`)
      .attach("document", await createPdfBuffer(1), {
        filename: "final-price.pdf",
        contentType: "application/pdf",
      })
      .expect(201);

    const order = await request(app)
      .post(`/api/public/shops/${publicShopCode}/orders`)
      .send({
        documentId: upload.body.data.document.id,
        accessToken: upload.body.data.document.accessToken,
        customerSessionId: "customer-session-final-price-123",
        printMode: "ONLINE",
        printOptions: {
          colour: false,
          paperSize: "A4",
          doubleSided: false,
          copies: 1,
        },
      })
      .expect(201);

    const finalPricePath = `/api/shops/me/orders/${order.body.data.order.orderNumber}/final-price`;
    await shopkeeper
      .patch(finalPricePath)
      .send({ finalPrice: 8.5 })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", csrf.body.data.csrfToken)
      .expect(200);

    const updatedOrder = await shopkeeper
      .get("/api/shops/me/orders")
      .expect(200);
    expect(updatedOrder.body.data.orders[0]).toMatchObject({
      orderNumber: order.body.data.order.orderNumber,
      estimatedPrice: 2,
      finalPrice: 8.5,
    });

    const tracked = await request(app)
      .get(`/api/public/orders/${order.body.data.order.orderNumber}`)
      .query({ trackingToken: order.body.data.order.trackingToken })
      .expect(200);
    expect(tracked.body.data.order.finalPrice).toBe(8.5);
    expect(tracked.body.data.order.estimatedPrice).toBe(2);

    const coercedPrice = await shopkeeper
      .patch(finalPricePath)
      .send({ finalPrice: "9.25" })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", csrf.body.data.csrfToken)
      .expect(200);
    expect(coercedPrice.body.data.order.finalPrice).toBe(9.25);

    await shopkeeper
      .patch(finalPricePath)
      .send({ finalPrice: order.body.data.order.estimatedPrice })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", csrf.body.data.csrfToken)
      .expect(200);

    await shopkeeper
      .patch(finalPricePath)
      .send({ finalPrice: -1 })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", csrf.body.data.csrfToken)
      .expect(400);

    await shopkeeper
      .patch(finalPricePath)
      .send({ finalPrice: Number.POSITIVE_INFINITY })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", csrf.body.data.csrfToken)
      .expect(400);

    const excessivePrice = await shopkeeper
      .patch(finalPricePath)
      .send({ finalPrice: "10000001" })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", csrf.body.data.csrfToken)
      .expect(400);
    expect(excessivePrice.body).toMatchObject({
      success: false,
      message: "Final price must be a valid amount between 0 and 10000000",
    });

    const otherUser = request.agent(app);
    await otherUser
      .post("/api/auth/register")
      .send({
        name: "Kunal Singh",
        email: "kunal@example.com",
        password: "another-password-123",
      })
      .expect(201);
    const otherCsrf = await otherUser.get("/api/auth/csrf").expect(200);
    await otherUser
      .patch(finalPricePath)
      .send({ finalPrice: 5 })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", otherCsrf.body.data.csrfToken)
      .expect(404);

    await shopkeeper
      .patch(`/api/shops/me/orders/${order.body.data.order.orderNumber}/status`)
      .send({ status: "READY" })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", csrf.body.data.csrfToken)
      .expect(200);

    await shopkeeper
      .patch(finalPricePath)
      .send({ finalPrice: 12 })
      .set("Origin", "http://localhost:3000")
      .set("X-CSRF-Token", csrf.body.data.csrfToken)
      .expect(400);
  });
  it("stores a private storage key and cleans expired documents safely", async () => {
    const shopId = (await Shop.findOne({ publicShopCode })
      .select("_id")
      .lean())!._id;
    const doc = await Document.create({
      shopId,
      storageKey: documentStorageKey(shopId, "000000000001"),
      originalName: "retention-test.pdf",
      mimeType: "application/pdf",
      size: 123,
      accessTokenHash: "hash-for-test",
      expiresAt: new Date(Date.now() - 1000),
    });
    const results = await cleanupExpiredDocuments();
    expect(results.deletedDocuments).toBeGreaterThanOrEqual(1);
    await expect(Document.findById(doc._id)).resolves.toBeNull();
    await expect(cleanupExpiredDocuments()).resolves.toMatchObject({
      deletedDocuments: 0,
      errors: [],
    });
  });
  it("deletes a real local file before removing its metadata", async () => {
    const shopId = (await Shop.findOne({ publicShopCode })
      .select("_id")
      .lean())!._id;
    const storageKey = documentStorageKey(shopId, "000000000002");
    await storageService.upload({
      key: storageKey,
      buffer: Buffer.from("private-test-document"),
      contentType: "application/pdf",
    });
    const doc = await Document.create({
      shopId,
      storageKey,
      originalName: "cleanup-real-file.pdf",
      mimeType: "application/pdf",
      size: 123,
      accessTokenHash: "cleanup-real-file-test",
      expiresAt: new Date(Date.now() - 60_000),
    });
    const result = await cleanupExpiredDocuments();
    expect(result.deletedObjects).toBeGreaterThanOrEqual(1);
    expect(await storageService.exists(storageKey)).toBe(false);
    await expect(Document.findById(doc._id)).resolves.toBeNull();
  });
  it("drains expired-document cleanup across multiple synthetic batches", async () => {
    const shopId = (await Shop.findOne({ publicShopCode }).select("_id").lean())!._id;
    const expiredAt = new Date(Date.now() - 60_000);
    await Document.insertMany(Array.from({ length: 101 }, () => ({
      shopId,
      storageKey: `documents/${String(shopId)}/${crypto.randomUUID()}.pdf`,
      originalName: "batch-test.pdf",
      mimeType: "application/pdf",
      size: 123,
      accessTokenHash: crypto.randomUUID(),
      expiresAt: expiredAt,
    })));
    const removeObject = vi.fn(async () => true);
    const adapter: StorageAdapter = {
      upload: async () => {},
      readBuffer: async () => Buffer.alloc(0),
      exists: async () => true,
      getSignedDownloadUrl: async () => "",
      delete: removeObject,
    };

    const result = await cleanupExpiredDocuments(adapter);
    expect(result).toMatchObject({
      discoveredDocuments: 101,
      deletedDocuments: 101,
      deletedObjects: 101,
      failedDocuments: 0,
      batches: 2,
    });
    expect(removeObject).toHaveBeenCalledTimes(101);
  });
  it("verifies S3 deletion and surfaces provider errors", async () => {
    const commands: unknown[] = [];
    let headCalls = 0;
    const fakeClient = {
      send: async (command: unknown) => {
        commands.push(command);
        if (command instanceof HeadObjectCommand) {
          headCalls += 1;
          if (headCalls === 2)
            throw Object.assign(new Error("missing"), {
              name: "NotFound",
              $metadata: { httpStatusCode: 404 },
            });
        }
        if (command instanceof ListObjectVersionsCommand) {
          return {
            Versions: [
              { Key: "documents/test/s3-object", VersionId: "version-1" },
              { Key: "documents/test/sibling", VersionId: "sibling-version" },
            ],
            DeleteMarkers: [
              { Key: "documents/test/s3-object", VersionId: "marker-1" },
            ],
            IsTruncated: false,
          };
        }
        return {};
      },
    } as unknown as S3Client;
    const adapter = new S3StorageAdapter(fakeClient, "private-test-bucket");
    await expect(adapter.delete("documents/test/s3-object")).resolves.toBe(
      true,
    );
    const deleteCommand = commands.find(
      (command) => command instanceof DeleteObjectCommand,
    ) as DeleteObjectCommand;
    expect(deleteCommand.input).toMatchObject({
      Bucket: "private-test-bucket",
      Key: "documents/test/s3-object",
    });
    const versionsCommand = commands.find(
      (command) => command instanceof DeleteObjectsCommand,
    ) as DeleteObjectsCommand;
    expect(versionsCommand.input.Delete?.Objects).toEqual([
      { Key: "documents/test/s3-object", VersionId: "version-1" },
      { Key: "documents/test/s3-object", VersionId: "marker-1" },
    ]);

    const failedAdapter = new S3StorageAdapter(
      {
        send: async () => {
          throw Object.assign(new Error("network unavailable"), {
            code: "ECONNRESET",
          });
        },
      } as unknown as S3Client,
      "private-test-bucket",
    );
    await expect(
      failedAdapter.delete("documents/test/s3-object"),
    ).rejects.toMatchObject({ code: "ECONNRESET" });
  });
  it("removes legacy TTL indexes idempotently without deleting expired metadata", async () => {
    const shopId = (await Shop.findOne({ publicShopCode })
      .select("_id")
      .lean())!._id;
    const doc = await Document.create({
      shopId,
      storageKey: documentStorageKey(shopId, "000000000003"),
      originalName: "ttl-migration.pdf",
      mimeType: "application/pdf",
      size: 123,
      accessTokenHash: "ttl-migration-test",
      expiresAt: new Date(Date.now() - 60_000),
    });
    await Document.collection.dropIndex("expiresAt_1");
    await Document.collection.createIndex(
      { expiresAt: 1 },
      { expireAfterSeconds: 0, name: "expiresAt_1" },
    );
    await ensureDocumentStorageIndexes();
    await ensureDocumentStorageIndexes();
    const indexes = await Document.collection.indexes();
    expect(
      indexes.some((index) => index.expireAfterSeconds !== undefined),
    ).toBe(false);
    await expect(Document.findById(doc._id)).resolves.not.toBeNull();
  });
  it("preserves failed deletions for retry and continues to later expired documents", async () => {
    const shopId = (await Shop.findOne({ publicShopCode })
      .select("_id")
      .lean())!._id;
    const failedDoc = await Document.create({
      shopId,
      storageKey: documentStorageKey(shopId, "000000000004"),
      originalName: "retry.pdf",
      mimeType: "application/pdf",
      size: 123,
      accessTokenHash: "retry-failure-test",
      expiresAt: new Date(Date.now() - 60_000),
    });
    const laterDoc = await Document.create({
      shopId,
      storageKey: documentStorageKey(shopId, "000000000005"),
      originalName: "success.pdf",
      mimeType: "application/pdf",
      size: 123,
      accessTokenHash: "retry-success-test",
      expiresAt: new Date(Date.now() - 60_000),
    });
    const adapter = (shouldFail: boolean): StorageAdapter => ({
      upload: async () => {},
      readBuffer: async () => Buffer.alloc(0),
      exists: async () => true,
      getSignedDownloadUrl: async () => "",
      delete: async (key) => {
        if (shouldFail && key.endsWith("000000000004.pdf"))
          throw Object.assign(new Error("private storage path omitted"), {
            code: "EACCES",
          });
        return true;
      },
    });

    const first = await cleanupExpiredDocuments(adapter(true));
    expect(first.failedDocuments).toBe(1);
    await expect(Document.findById(failedDoc._id)).resolves.not.toBeNull();
    await expect(Document.findById(laterDoc._id)).resolves.toBeNull();

    // Expired claims are retried after their lease becomes stale, as after a worker crash.
    await Document.updateOne(
      { _id: failedDoc._id },
      { $set: { cleanupLeaseUntil: new Date(Date.now() - 1) } },
    );
    const second = await cleanupExpiredDocuments(adapter(false));
    expect(second.deletedDocuments).toBe(1);
    await expect(Document.findById(failedDoc._id)).resolves.toBeNull();
  });
  it("retains malformed legacy storage records and raises an actionable cleanup alert", async () => {
    const shopId = (await Shop.findOne({ publicShopCode }).select("_id").lean())!._id;
    const doc = await Document.create({
      shopId,
      storageKey: "legacy/unsafe-name.pdf",
      originalName: "legacy.pdf",
      mimeType: "application/pdf",
      size: 123,
      accessTokenHash: "invalid-storage-key-regression",
      expiresAt: new Date(Date.now() - 60_000),
    });
    const deleteObject = vi.fn(async () => true);
    const adapter: StorageAdapter = {
      upload: async () => {},
      readBuffer: async () => Buffer.alloc(0),
      exists: async () => false,
      getSignedDownloadUrl: async () => "",
      delete: deleteObject,
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await cleanupExpiredDocuments(adapter);
      expect(result.failedDocuments).toBe(1);
      expect(result.errors).toContain("INVALID_STORAGE_KEY");
      expect(deleteObject).not.toHaveBeenCalled();
      const retained = await Document.findById(doc._id).lean();
      expect(retained).not.toBeNull();
      expect(retained?.cleanupLastErrorCode).toBe("INVALID_STORAGE_KEY");
      const alert = JSON.parse(String(log.mock.calls.find((call) =>
        String(call[0]).includes("document_cleanup_item_failed"))?.[0]));
      expect(alert).toMatchObject({
        event: "document_cleanup_item_failed",
        code: "INVALID_STORAGE_KEY",
        documentId: String(doc._id),
      });
      expect(alert).not.toHaveProperty("storageKey");
    } finally {
      log.mockRestore();
      await Document.deleteOne({ _id: doc._id });
    }
  });
  it("returns inactive shops so customers see the unavailable state", async () => {
    await Shop.updateOne({ publicShopCode }, { isActive: false });
    const response = await request(app)
      .get(`/api/public/shops/${publicShopCode}`)
      .expect(200);
    expect(response.body.data.shop.isActive).toBe(false);
  });
  it("rejects unauthenticated shop creation and duplicate emails", async () => {
    await request(app).post("/api/shops").send({}).expect(401);
    await request(app).post("/api/auth/register").send(credentials).expect(400);
  });
  it("rejects malformed, expired, and wrongly-role JWTs", async () => {
    const secret = process.env.JWT_SECRET!;
    const userId = "507f1f77bcf86cd799439011";
    const expired = jwt.sign({ userId, role: "SHOPKEEPER" }, secret, {
      expiresIn: -1,
    });
    const wrongRole = jwt.sign({ userId, role: "INVALID" }, secret);
    const unexpectedClaim = jwt.sign(
      { userId, role: "SHOPKEEPER", unexpected: true },
      secret,
    );
    expect(() => verifyToken(expired)).toThrow();
    expect(() => verifyToken(wrongRole)).toThrow();
    expect(() => verifyToken(unexpectedClaim)).toThrow();
    await request(app)
      .get("/api/auth/me")
      .set("Cookie", `shopqr_token=${expired}`)
      .expect(401);
  });
  it("throttles repeated failed login attempts without revealing account state", async () => {
    const email = "throttle-target@example.com";
    for (let attempt = 0; attempt < 5; attempt += 1)
      await request(app)
        .post("/api/auth/login")
        .send({ email, password: "wrong-password" })
        .expect(400);
    const throttled = await request(app)
      .post("/api/auth/login")
      .send({ email, password: "wrong-password" })
      .expect(429);
    expect(throttled.body.message).toContain("Too many login attempts");
  });
  it("initializes document indexes when the database has no documents collection", async () => {
    const freshConnection = await mongoose.createConnection(
      mongo.getUri("shopqr_fresh_document_initialization"),
      { autoCreate: false, autoIndex: false },
    ).asPromise();
    try {
      const freshDocumentModel = freshConnection.model("Document", Document.schema);
      const before = await freshConnection.db!
        .listCollections({ name: freshDocumentModel.collection.collectionName })
        .toArray();
      expect(before).toHaveLength(0);

      await expect(ensureDocumentStorageIndexes(freshDocumentModel)).resolves.toBeUndefined();

      const after = await freshConnection.db!
        .listCollections({ name: freshDocumentModel.collection.collectionName })
        .toArray();
      expect(after).toHaveLength(1);
      const indexes = await freshDocumentModel.collection.indexes();
      expect(indexes.some((index) => index.key.expiresAt === 1)).toBe(true);
      expect(indexes.some((index) => index.key.storageKey === 1 && index.unique && index.sparse)).toBe(true);
    } finally {
      await freshConnection.close();
    }
  });
});
