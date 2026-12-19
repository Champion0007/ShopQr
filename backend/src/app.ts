import express from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import { env } from "./config/env.js";
import authRoutes from "./routes/authRoutes.js";
import shopRoutes from "./routes/shopRoutes.js";
import publicShopRoutes from "./routes/publicShopRoutes.js";
import documentRoutes from "./routes/documentRoutes.js";
import orderRoutes from "./routes/orderRoutes.js";
import shopOrderRoutes from "./routes/shopOrderRoutes.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { issueCsrfToken } from "./middleware/csrf.js";
import { configureTrustedProxyHops } from "./middleware/proxyConfig.js";
export const app = express();
configureTrustedProxyHops(app, env.TRUST_PROXY_HOPS);
app.use(helmet());
app.use(cors({ origin: env.FRONTEND_URL, credentials: true }));
app.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 250,
    standardHeaders: "draft-7",
    legacyHeaders: false,
  }),
);
app.use(express.json({ limit: "50kb" }));
app.use(cookieParser());
app.get("/api/auth/csrf", issueCsrfToken);
app.get("/health", (_req, res) =>
  res.json({ success: true, data: { status: "ok" } }),
);
app.use("/api/auth", authRoutes);
app.use("/api/shops", shopRoutes);
app.use("/api/public", publicShopRoutes);
app.use("/api/public", documentRoutes);
app.use("/api/public", orderRoutes);
app.use("/api/shops", shopOrderRoutes);
app.use(errorHandler);
