"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Copy, KeyRound, Plus, Trash2 } from "lucide-react";
import { apiFetch, ApiError, clearStoredToken } from "@/lib/api";
import {
  ALLERGENS,
  CITIES,
  DIETS,
  type ApiTokenCreated,
  type ApiTokenMetadata,
  type Diet,
  type UserProfile,
} from "@/lib/types";

export default function ProfilePage() {
  const router = useRouter();
  const [user, setUser] = useState<UserProfile | null>(null);
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("Bengaluru");
  const [diet, setDiet] = useState<Diet>("veg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budget, setBudget] = useState("");
  const [tokens, setTokens] = useState<ApiTokenMetadata[]>([]);
  const [newTokenLabel, setNewTokenLabel] = useState("Claude Desktop");
  const [justCreatedToken, setJustCreatedToken] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    async function load() {
      try {
        const [me, tokList] = await Promise.all([
          apiFetch<{ user: UserProfile }>("/api/profile"),
          apiFetch<{ tokens: ApiTokenMetadata[] }>("/api/auth/tokens"),
        ]);
        setUser(me.user);
        setName(me.user.name);
        setAddress(me.user.address);
        setCity(me.user.city);
        setDiet(me.user.diet);
        setAllergens(me.user.allergens);
        setBudget(me.user.default_budget !== null ? String(me.user.default_budget) : "");
        setTokens(tokList.tokens);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          clearStoredToken();
          router.push("/login");
          return;
        }
        setError("Failed to load profile");
      }
    }
    void load();
  }, [router]);

  function toggleAllergen(item: string) {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item],
    );
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const parsedBudget = budget.trim() ? Number(budget) : null;
      const data = await apiFetch<{ user: UserProfile }>("/api/profile", {
        method: "PUT",
        body: JSON.stringify({
          name,
          address,
          city,
          diet,
          allergens,
          default_budget: parsedBudget && Number.isFinite(parsedBudget) ? parsedBudget : null,
        }),
      });
      setUser(data.user);
      setStatus("Profile saved. Any pending order previews are invalidated automatically.");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save profile");
    } finally {
      setBusy(false);
    }
  }

  async function createToken() {
    setError(null);
    setJustCreatedToken(null);
    try {
      const created = await apiFetch<ApiTokenCreated>("/api/auth/tokens", {
        method: "POST",
        body: JSON.stringify({ label: newTokenLabel || "MCP Token", ttl_hours: 24 * 30 }),
      });
      setJustCreatedToken(created.token);
      setTokens((prev) => [created, ...prev]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not create token");
    }
  }

  async function revokeToken(id: string) {
    try {
      const data = await apiFetch<{ token: ApiTokenMetadata }>(`/api/auth/tokens/${id}`, {
        method: "DELETE",
      });
      setTokens((prev) => prev.map((t) => (t.id === id ? data.token : t)));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not revoke token");
    }
  }

  if (!user) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6 text-sm text-stone-500">
        Loading profile...
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-3xl p-6 space-y-6">
      <div className="flex items-center justify-between">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-stone-600 hover:text-orange-600"
        >
          <ArrowLeft className="h-4 w-4" /> Back to Genie
        </Link>
        <span className="text-xs text-stone-500">{user.email}</span>
      </div>

      <section className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
        <h1 className="text-lg font-semibold text-stone-900">Profile &amp; Safety Preferences</h1>
        <p className="mt-1 text-sm text-stone-500">
          Changing diet, allergens, address, or budget immediately takes effect in code guardrails.
        </p>

        {error && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </div>
        )}
        {status && (
          <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            {status}
          </div>
        )}

        <form onSubmit={saveProfile} className="mt-6 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-sm font-medium text-stone-700">Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-100"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-stone-700">City</label>
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-100"
              >
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-stone-700">Delivery Address</label>
            <input
              type="text"
              required
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-100"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-stone-700">Diet</label>
            <div className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {DIETS.map((d) => (
                <button
                  key={d.value}
                  type="button"
                  onClick={() => setDiet(d.value)}
                  className={`rounded-lg border px-3 py-2 text-left text-xs ${
                    diet === d.value
                      ? "border-orange-500 bg-orange-50 text-orange-900 font-semibold"
                      : "border-stone-200 bg-white text-stone-700 hover:bg-stone-50"
                  }`}
                >
                  {d.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-stone-700">Allergens</label>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {ALLERGENS.map((item) => {
                const active = allergens.includes(item);
                return (
                  <button
                    key={item}
                    type="button"
                    onClick={() => toggleAllergen(item)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium ${
                      active
                        ? "border-red-500 bg-red-50 text-red-700"
                        : "border-stone-200 bg-white text-stone-600 hover:bg-stone-50"
                    }`}
                  >
                    {item.replace("_", " ")}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-stone-700">Default Budget (₹)</label>
            <input
              type="number"
              min={1}
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              placeholder="No default limit"
              className="mt-1 w-full max-w-xs rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-100"
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-orange-600 px-5 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
          >
            {busy ? "Saving..." : "Save changes"}
          </button>
        </form>
      </section>

      <section className="rounded-2xl border border-stone-200 bg-white p-6 shadow-sm space-y-4">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-stone-900">
            <KeyRound className="h-4 w-4 text-orange-600" />
            Personal MCP API Tokens
          </h2>
          <p className="mt-1 text-xs text-stone-500">
            Tokens are stored hashed (SHA-256) with expiry. Use them as Bearer tokens in Claude Desktop, Cursor, or MCP Inspector.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={newTokenLabel}
            onChange={(e) => setNewTokenLabel(e.target.value)}
            placeholder="Token label"
            className="flex-1 min-w-[200px] rounded-lg border border-stone-300 px-3 py-2 text-sm"
          />
          <button
            type="button"
            onClick={createToken}
            className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-4 py-2 text-sm font-medium text-white hover:bg-stone-800"
          >
            <Plus className="h-4 w-4" /> Create token
          </button>
        </div>

        {justCreatedToken && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs space-y-1.5">
            <p className="font-semibold text-amber-900">
              Copy this token now — it will not be shown again:
            </p>
            <div className="flex items-center gap-2">
              <code className="flex-1 overflow-x-auto rounded bg-white px-2 py-1.5 border border-amber-200 font-mono text-[11px]">
                {justCreatedToken}
              </code>
              <button
                type="button"
                onClick={() => navigator.clipboard.writeText(justCreatedToken)}
                className="rounded border border-amber-300 bg-white px-2 py-1.5 hover:bg-amber-100"
                title="Copy token"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        <ul className="divide-y divide-stone-100 text-xs">
          {tokens.map((tok) => (
            <li key={tok.id} className="flex items-center justify-between gap-2 py-2.5">
              <div>
                <p className="font-medium text-stone-800">
                  {tok.label ?? "Session"}{" "}
                  <span className="ml-1 rounded bg-stone-100 px-1.5 py-0.5 text-[10px] uppercase text-stone-600">
                    {tok.kind}
                  </span>
                  {tok.revoked_at && (
                    <span className="ml-1 rounded bg-red-100 px-1.5 py-0.5 text-[10px] text-red-700">
                      revoked
                    </span>
                  )}
                </p>
                <p className="text-[11px] text-stone-500">
                  Expires {new Date(tok.expires_at).toLocaleString()}
                </p>
              </div>
              {!tok.revoked_at && (
                <button
                  type="button"
                  onClick={() => revokeToken(tok.id)}
                  className="inline-flex items-center gap-1 rounded border border-red-200 px-2 py-1 text-red-600 hover:bg-red-50"
                >
                  <Trash2 className="h-3 w-3" /> Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
