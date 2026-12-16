import type { NextFunction, Request, Response } from "express";
import { verifyToken, type AuthPayload } from "../services/authService.js";
declare global {
  namespace Express {
    interface Request {
      auth?: AuthPayload;
    }
  }
}
export function requireShopkeeper(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  try {
    const token =
      req.cookies?.shopqr_token ??
      req.header("authorization")?.replace("Bearer ", "");
    if (!token)
      return res
        .status(401)
        .json({ success: false, message: "Authentication required" });
    const auth = verifyToken(token);
    if (auth.role !== "SHOPKEEPER")
      return res
        .status(403)
        .json({ success: false, message: "Shopkeeper access required" });
    req.auth = auth;
    next();
  } catch {
    return res
      .status(401)
      .json({ success: false, message: "Invalid or expired session" });
  }
}
