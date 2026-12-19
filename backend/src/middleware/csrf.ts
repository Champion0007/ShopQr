import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { env } from "../config/env.js";
import { cookieSecurityOptions } from "./cookiePolicy.js";

export const csrfCookieName = "shopqr_csrf";
export const csrfHeaderName = "x-csrf-token";

export function issueCsrfToken(_req: Request, res: Response) {
  const token = randomBytes(32).toString("hex");
  res.cookie(csrfCookieName, token, {
    httpOnly: false,
    ...cookieSecurityOptions(env.NODE_ENV, env.COOKIE_SAME_SITE),
    maxAge: 24 * 60 * 60 * 1000,
    path: "/",
  });
  return res.json({ success: true, data: { csrfToken: token } });
}

function trustedOrigin(req: Request) {
  const origin = req.get("origin");
  return origin === env.FRONTEND_URL;
}

export function requireCsrf(req: Request, res: Response, next: NextFunction) {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  if (!req.cookies?.shopqr_token) return next();
  if (!trustedOrigin(req))
    return res
      .status(403)
      .json({ success: false, message: "Trusted origin required" });
  const cookieToken = req.cookies[csrfCookieName];
  const headerToken = req.get(csrfHeaderName);
  if (
    !cookieToken ||
    !headerToken ||
    cookieToken.length !== headerToken.length ||
    !timingSafeEqual(Buffer.from(cookieToken), Buffer.from(headerToken))
  ) {
    return res
      .status(403)
      .json({ success: false, message: "CSRF validation failed" });
  }
  return next();
}

export const csrfTokenHash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
