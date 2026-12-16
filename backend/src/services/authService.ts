import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { env } from "../config/env.js";
import { User } from "../models/User.js";
export type AuthPayload = { userId: string; role: "SHOPKEEPER" | "CUSTOMER" | "ADMIN" };
export async function registerShopkeeper(name: string, email: string, password: string) {
  if (await User.exists({ email })) throw new Error("An account with this email already exists");
  const user = await User.create({ name, email, passwordHash: await bcrypt.hash(password, 12), role: "SHOPKEEPER" });
  return user;
}
export async function authenticateShopkeeper(email: string, password: string) {
  const user = await User.findOne({ email });
  if (!user || user.role !== "SHOPKEEPER" || !await bcrypt.compare(password, user.passwordHash)) throw new Error("Invalid email or password");
  return user;
}
const authPayload = z.object({ userId: z.string().regex(/^[a-f\d]{24}$/i), role: z.enum(["SHOPKEEPER", "CUSTOMER", "ADMIN"]), iat: z.number(), exp: z.number(), iss: z.string().optional(), aud: z.union([z.string(), z.array(z.string())]).optional() }).strict();
const expirationPattern = /^(\d+)([smhd])$/;
function cookieMaxAge() { const match = expirationPattern.exec(env.JWT_EXPIRES_IN); if (!match) return 7 * 24 * 60 * 60 * 1000; const units = { s: 1000, m: 60 * 1000, h: 60 * 60 * 1000, d: 24 * 60 * 60 * 1000 }; return Number(match[1]) * units[match[2] as keyof typeof units]; }
export const authCookieMaxAge = cookieMaxAge();
export function signToken(payload: AuthPayload) { const options: jwt.SignOptions = { expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions["expiresIn"], algorithm: "HS256" }; if (env.JWT_ISSUER) options.issuer = env.JWT_ISSUER; if (env.JWT_AUDIENCE) options.audience = env.JWT_AUDIENCE; return jwt.sign(payload, env.JWT_SECRET, options); }
export function verifyToken(token: string): AuthPayload { const options: jwt.VerifyOptions = { algorithms: ["HS256"] }; if (env.JWT_ISSUER) options.issuer = env.JWT_ISSUER; if (env.JWT_AUDIENCE) options.audience = env.JWT_AUDIENCE; const decoded = jwt.verify(token, env.JWT_SECRET, options); if (typeof decoded === "string") throw new Error("Invalid token claims"); return authPayload.parse(decoded); }
