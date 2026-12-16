import "./globals.css";
import type { Metadata } from "next";
export const metadata: Metadata = { title: "ShopQR", description: "QR-powered print orders" };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="en"><body>{children}</body></html>; }
