import type { Express } from "express";

export function configureTrustedProxyHops(app: Express, hops: number) {
  app.set("trust proxy", hops);
}
