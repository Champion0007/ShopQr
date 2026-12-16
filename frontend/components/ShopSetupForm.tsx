"use client";
import { useState, type FormEvent } from "react";
import { api } from "../lib/api";
const field = (name: string, label: string, type = "text") => (
  <div key={name}>
    <label htmlFor={name}>{label}</label>
    <input id={name} name={name} type={type} required />
  </div>
);
export function ShopSetupForm() {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSaving(true);
    const data = new FormData(event.currentTarget);
    const numeric = (key: string) => Number(data.get(key));
    try {
      await api("/shops", {
        method: "POST",
        body: JSON.stringify({
          shopName: data.get("shopName"),
          ownerName: data.get("ownerName"),
          phone: data.get("phone"),
          address: data.get("address"),
          city: data.get("city"),
          state: data.get("state"),
          pincode: data.get("pincode"),
          pricing: {
            blackWhitePerPage: numeric("bw"),
            colourPerPage: numeric("colour"),
          },
        }),
      });
      window.location.assign("/shopkeeper/dashboard");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not create shop",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="mx-auto max-w-3xl rounded-2xl border bg-white p-6 shadow-sm sm:p-8">
      <h1 className="text-2xl font-semibold">Set up your shop</h1>
      <p className="mt-2 text-slate-600">
        These details appear on your future customer page. You can update them
        later.
      </p>
      <form onSubmit={submit} className="mt-7 space-y-6">
        <div className="grid gap-4 sm:grid-cols-2">
          {field("shopName", "Shop name")}
          {field("ownerName", "Owner name")}
          {field("phone", "Mobile number", "tel")}
          <div>
            <label htmlFor="address">Address</label>
            <input id="address" name="address" required minLength={5} />
          </div>
          {field("city", "City")}
          {field("state", "State")}
          {field("pincode", "Pincode")}
        </div>
        <fieldset>
          <legend className="text-base font-semibold">Base pricing (₹)</legend>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="bw">B&W per page</label>
              <input
                id="bw"
                name="bw"
                type="number"
                min="0"
                step="0.01"
                required
              />
            </div>
            <div>
              <label htmlFor="colour">Colour per page</label>
              <input
                id="colour"
                name="colour"
                type="number"
                min="0"
                step="0.01"
                required
              />
            </div>
          </div>
        </fieldset>
        {error && (
          <p
            role="alert"
            className="rounded-lg bg-red-50 p-3 text-sm text-red-700"
          >
            {error}
          </p>
        )}
        <button
          disabled={saving}
          className="rounded-lg bg-indigo-600 px-5 py-2.5 font-medium text-white disabled:opacity-60"
        >
          {saving ? "Creating your shop…" : "Create shop & QR"}
        </button>
      </form>
    </section>
  );
}
