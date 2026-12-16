"use client";
import Link from "next/link";
import { LogOut, QrCode, Store } from "lucide-react";
import type { ReactNode } from "react";
import { api } from "../lib/api";
import { QrPanel } from "./QrPanel";
import { OrdersPanel } from "./OrdersPanel";
type Shop = { shopName: string; publicShopCode: string; city: string; isActive: boolean };
export function Dashboard({ shop }: { shop: Shop }) { return <main className="min-h-screen"><header className="border-b bg-white"><div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-4"><Link href="/" className="font-bold text-indigo-700">ShopQR</Link><button onClick={() => api("/auth/logout", { method: "POST" }).finally(() => location.assign("/shopkeeper/login"))} className="inline-flex items-center gap-2 text-sm font-medium text-slate-600"><LogOut size={16} />Sign out</button></div></header><div className="mx-auto max-w-6xl px-5 py-8"><p className="text-sm font-medium text-indigo-700">SHOPKEEPER DASHBOARD</p><h1 className="mt-1 text-3xl font-bold">{shop.shopName}</h1><p className="mt-1 text-slate-600">{shop.city} · <span className="font-medium text-emerald-700">{shop.isActive ? "Accepting orders" : "Inactive"}</span></p><div className="mt-8 grid gap-4 sm:grid-cols-3"><Metric icon={<Store size={20} />} label="Shop profile" value="Active"/><Metric icon={<QrCode size={20} />} label="Your public code" value={shop.publicShopCode}/><Metric icon={<QrCode size={20} />} label="Orders" value="Live inbox"/></div><div className="mt-8"><OrdersPanel /></div><div className="mt-8"><QrPanel shopName={shop.shopName} code={shop.publicShopCode} /></div></div></main>; }
function Metric({ icon, label, value }: { icon: ReactNode; label: string; value: string }) { return <div className="rounded-xl border bg-white p-4"><div className="flex items-center gap-2 text-sm text-slate-500">{icon}{label}</div><p className="mt-3 text-lg font-semibold">{value}</p></div>; }
