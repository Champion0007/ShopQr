import { Router } from "express";
import { z } from "zod";
import {
  authenticateShopkeeper,
  registerShopkeeper,
  signToken,
} from "../services/authService.js";
import { requireShopkeeper } from "../middleware/auth.js";
import { User } from "../models/User.js";
import { ok } from "../utils/http.js";
import { env } from "../config/env.js";
import { authCookieMaxAge } from "../services/authService.js";
import rateLimit from "express-rate-limit";
import { requireCsrf } from "../middleware/csrf.js";
import { cookieSecurityOptions } from "../middleware/cookiePolicy.js";
const router = Router();
const credentials = z.object({
  name: z.string().trim().min(2).max(100),
  email: z
    .string()
    .trim()
    .email()
    .transform((value) => value.toLowerCase()),
  password: z.string().min(8).max(72),
});
const login = credentials.pick({ email: true, password: true });
const setSession = (res: Parameters<typeof ok>[0], token: string) =>
  res.cookie("shopqr_token", token, {
    httpOnly: true,
    ...cookieSecurityOptions(env.NODE_ENV, env.COOKIE_SAME_SITE),
    domain: env.COOKIE_DOMAIN,
    maxAge: authCookieMaxAge,
    path: "/",
  });
const loginIpLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  skipSuccessfulRequests: true,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many login attempts. Try again later.",
  },
});
const loginAccountLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  skipSuccessfulRequests: true,
  keyGenerator: (req) =>
    typeof req.body?.email === "string"
      ? req.body.email.trim().toLowerCase()
      : "missing-email",
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many login attempts. Try again later.",
  },
});
router.post("/register", async (req, res, next) => {
  try {
    const data = credentials.parse(req.body);
    const user = await registerShopkeeper(data.name, data.email, data.password);
    setSession(res, signToken({ userId: user.id, role: "SHOPKEEPER" }));
    ok(
      res,
      { user: { name: user.name, email: user.email, role: user.role } },
      201,
    );
  } catch (error) {
    next(error);
  }
});
router.post(
  "/login",
  loginIpLimit,
  loginAccountLimit,
  async (req, res, next) => {
    try {
      const data = login.parse(req.body);
      const user = await authenticateShopkeeper(data.email, data.password);
      setSession(res, signToken({ userId: user.id, role: "SHOPKEEPER" }));
      ok(res, {
        user: { name: user.name, email: user.email, role: user.role },
      });
    } catch (error) {
      next(error);
    }
  },
);
router.post("/logout", requireCsrf, (_req, res) => {
  res.clearCookie("shopqr_token", { domain: env.COOKIE_DOMAIN, path: "/" });
  ok(res, { message: "Logged out" });
});
router.get("/me", requireShopkeeper, async (req, res, next) => {
  try {
    const user = await User.findById(req.auth?.userId).select(
      "name email role",
    );
    if (!user)
      return res
        .status(401)
        .json({ success: false, message: "Session no longer exists" });
    return ok(res, { user });
  } catch (error) {
    return next(error);
  }
});
export default router;
