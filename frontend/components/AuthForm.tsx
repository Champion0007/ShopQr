"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { api } from "../lib/api";
export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const register = mode === "register";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setLoading(true);
    const form = new FormData(event.currentTarget);
    try {
      await api(`/auth/${register ? "register" : "login"}`, {
        method: "POST",
        body: JSON.stringify({
          name: form.get("name"),
          email: form.get("email"),
          password: form.get("password"),
        }),
      });
      router.push("/shopkeeper/dashboard");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to continue");
    } finally {
      setLoading(false);
    }
  }
  return (
    <main className="mx-auto flex min-h-screen max-w-md items-center px-5">
      <section className="w-full rounded-2xl border bg-white p-7 shadow-sm">
        <Link
          className="text-xl font-bold tracking-tight text-indigo-700"
          href="/"
        >
          ShopQR
        </Link>
        <h1 className="mt-7 text-2xl font-semibold">
          {register ? "Create your shopkeeper account" : "Welcome back"}
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          {register
            ? "Start taking print orders through your own QR code."
            : "Sign in to manage your shop and QR code."}
        </p>
        <form className="mt-6 space-y-4" onSubmit={submit}>
          {register && (
            <div>
              <label htmlFor="name">Your name</label>
              <input id="name" name="name" required minLength={2} />
            </div>
          )}
          <div>
            <label htmlFor="email">Email address</label>
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              required
            />
          </div>
          <div>
            <label htmlFor="password">Password</label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete={register ? "new-password" : "current-password"}
              minLength={8}
              required
            />
          </div>
          {error && (
            <p
              role="alert"
              className="rounded-lg bg-red-50 p-3 text-sm text-red-700"
            >
              {error}
            </p>
          )}
          <button
            disabled={loading}
            className="w-full rounded-lg bg-indigo-600 py-2.5 font-medium text-white disabled:opacity-60"
          >
            {loading ? "Please wait…" : register ? "Create account" : "Sign in"}
          </button>
        </form>
        <p className="mt-5 text-center text-sm text-slate-600">
          {register ? "Already have an account?" : "New to ShopQR?"}{" "}
          <Link
            className="font-medium text-indigo-700"
            href={register ? "/shopkeeper/login" : "/shopkeeper/register"}
          >
            {register ? "Sign in" : "Create an account"}
          </Link>
        </p>
      </section>
    </main>
  );
}
