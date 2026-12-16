import { randomBytes } from "node:crypto";
import { Shop } from "../models/Shop.js";
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const createPublicShopCode = (): string => Array.from(randomBytes(9), (byte) => alphabet[byte % alphabet.length]).join("");
export async function createUniquePublicShopCode(): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) { const code = createPublicShopCode(); if (!await Shop.exists({ publicShopCode: code })) return code; }
  throw new Error("Could not allocate a public shop code");
}
