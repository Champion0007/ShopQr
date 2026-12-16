import QRCode from "qrcode";
import { env } from "../config/env.js";
import { Shop } from "../models/Shop.js";
import { createUniquePublicShopCode } from "../utils/publicCodes.js";
export type CreateShopInput = { shopName: string; ownerName: string; phone: string; address: string; city: string; state: string; pincode: string; pricing: { blackWhitePerPage: number; colourPerPage: number } };
export async function createShop(ownerId: string, input: CreateShopInput) { if (await Shop.exists({ ownerId })) throw new Error("You already have a shop profile"); return Shop.create({ ...input, ownerId, publicShopCode: await createUniquePublicShopCode() }); }
export const shopUrl = (code: string) => new URL(`/shop/${code}`, env.NEXT_PUBLIC_APP_URL).toString();
export async function getShopQr(code: string) { const url = shopUrl(code); return { url, dataUrl: await QRCode.toDataURL(url, { errorCorrectionLevel: "M", margin: 2, width: 720 }) }; }
