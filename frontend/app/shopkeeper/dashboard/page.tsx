"use client";
import { useEffect, useState } from "react";
import { api } from "../../../lib/api";
import { ShopSetupForm } from "../../../components/ShopSetupForm";
import { Dashboard } from "../../../components/Dashboard";
type Shop = { shopName: string; publicShopCode: string; city: string; isActive: boolean } | null;
export default function DashboardPage() { const [shop, setShop] = useState<Shop | undefined>(); const [error, setError] = useState(""); useEffect(() => { api<{ shop: Shop }>("/shops/me").then((value) => setShop(value.shop)).catch((cause) => { setError(cause instanceof Error ? cause.message : "Unable to load dashboard"); setShop(null); }); }, []); if (shop === undefined) return <div className="p-8 text-center text-slate-600">Loading your workspace…</div>; if (error) return <main className="mx-auto max-w-lg p-8"><p className="rounded-lg bg-red-50 p-4 text-red-700">{error}. Please sign in again.</p></main>; return shop ? <Dashboard shop={shop} /> : <main className="p-5 sm:p-10"><ShopSetupForm /></main>; }
