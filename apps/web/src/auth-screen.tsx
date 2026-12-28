"use client";

import { useState, type FormEvent } from "react";
import type { Diet } from "./types";

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Pune", "Chennai"];
const DIETS: Array<{ value: Diet; label: string }> = [
  { value: "veg", label: "Vegetarian" },
  { value: "jain", label: "Jain" },
  { value: "eggetarian", label: "Eggetarian" },
  { value: "nonveg", label: "Non-vegetarian" },
];

export interface AuthValues {
  name: string;
  email: string;
  password: string;
  city: string;
  diet: Diet;
  allergens: string[];
  budget: string;
}

interface AuthScreenProps {
  busy: boolean;
  error: string;
  disconnected: boolean;
  onAuthenticate: (mode: "signup" | "login", values: AuthValues) => Promise<void>;
}

export function AuthScreen({ busy, error, disconnected, onAuthenticate }: AuthScreenProps) {
  const [mode, setMode] = useState<"signup" | "login">("signup");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [city, setCity] = useState(CITIES[0]!);
  const [diet, setDiet] = useState<Diet>("veg");
  const [allergens, setAllergens] = useState("");
  const [budget, setBudget] = useState("");

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void onAuthenticate(mode, {
      name: name.trim(),
      email: email.trim(),
      password,
      city,
      diet,
      allergens: allergens.split(",").map((value) => value.trim()).filter(Boolean),
      budget,
    });
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-[1440px] items-center px-4 py-8 sm:px-8 lg:px-12">
      <div className="grid w-full overflow-hidden rounded-[2rem] border border-white/80 bg-white shadow-card lg:min-h-[740px] lg:grid-cols-[.92fr_1.08fr]">
        <section className="auth-food relative hidden overflow-hidden bg-[#10271d] p-12 text-white lg:flex lg:flex-col lg:justify-between xl:p-16">
          <div className="absolute -right-24 top-28 h-80 w-80 rounded-full border border-white/10" />
          <div className="absolute -right-5 top-48 h-52 w-52 rounded-full border border-white/10" />
          <div className="absolute -bottom-28 -left-16 h-80 w-80 rounded-full bg-ember/20 blur-3xl" />
          <Brand light />
          <div className="relative z-10 max-w-lg">
            <p className="mb-5 text-xs font-bold uppercase tracking-[.28em] text-orange-200">A little more delicious</p>
            <h1 className="font-serif text-6xl leading-[1.04] tracking-[-.045em] xl:text-7xl">
              Good food,
              <br />
              <span className="text-[#f5a67f]">good feeling.</span>
            </h1>
            <p className="mt-7 max-w-sm text-base leading-7 text-white/65">
              Find the meal that feels right. Genie remembers what matters and helps you choose with care.
            </p>
          </div>
          <p className="relative z-10 text-xs text-white/45">Thoughtful choices, made together.</p>
        </section>

        <section className="px-5 py-8 sm:px-10 sm:py-12 lg:px-14 lg:py-14 xl:px-20">
          <div className="mb-9 lg:hidden"><Brand /></div>
          <div className="mx-auto max-w-[500px]">
            <div className="mb-8">
              <p className="text-xs font-bold uppercase tracking-[.2em] text-ember">Your table is ready</p>
              <h2 className="mt-3 font-serif text-4xl tracking-[-.04em] text-ink">
                {mode === "signup" ? "Let’s make it yours." : "Welcome back."}
              </h2>
              <p className="mt-2 text-sm leading-6 text-stone-500">
                {mode === "signup"
                  ? "Set your preferences once. We’ll keep them in mind every time."
                  : "Sign in to pick up where your appetite left off."}
              </p>
            </div>

            <div className="mb-7 grid grid-cols-2 rounded-2xl bg-[#f5f1eb] p-1" role="group" aria-label="Account access">
              {(["signup", "login"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                aria-pressed={mode === option}
                  onClick={() => setMode(option)}
                  className={`rounded-xl px-4 py-2.5 text-sm font-bold transition ${mode === option ? "bg-white text-ink shadow-sm" : "text-stone-500 hover:text-ink"}`}
                >
                  {option === "signup" ? "Create account" : "Sign in"}
                </button>
              ))}
            </div>

            <form className="space-y-4" onSubmit={submit}>
              {mode === "signup" && (
                <>
                  <Field label="Your name">
                    <input autoComplete="name" required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} placeholder="How should Genie greet you?" />
                  </Field>
                </>
              )}
              <Field label="Email address">
                <input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" />
              </Field>
              <Field label="Password">
                <input type="password" autoComplete={mode === "signup" ? "new-password" : "current-password"} required minLength={mode === "signup" ? 10 : 1} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} placeholder={mode === "signup" ? "At least 10 characters" : "Your password"} />
              </Field>
              {mode === "signup" && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Your city">
                    <select value={city} onChange={(event) => setCity(event.target.value)}>
                      {CITIES.map((value) => <option key={value}>{value}</option>)}
                    </select>
                  </Field>
                  <Field label="Diet">
                    <select value={diet} onChange={(event) => setDiet(event.target.value as Diet)}>
                      {DIETS.map((value) => <option key={value.value} value={value.value}>{value.label}</option>)}
                    </select>
                  </Field>
                  <Field label="Allergens" hint="Separate with commas">
                    <input value={allergens} onChange={(event) => setAllergens(event.target.value)} placeholder="Peanuts, dairy…" />
                  </Field>
                  <Field label="Usual budget" hint="Optional · rupees">
                    <input type="number" min="0" max="100000" step="1" inputMode="numeric" value={budget} onChange={(event) => setBudget(event.target.value)} placeholder="₹ 500" />
                  </Field>
                </div>
              )}
              {error && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800" role="alert">
                  {disconnected && <strong className="mr-1">Service disconnected.</strong>}
                  {error}
                </div>
              )}
              <button disabled={busy} className="flex w-full items-center justify-center gap-2 rounded-xl bg-ember px-5 py-3.5 text-sm font-bold text-white shadow-[0_8px_20px_rgba(231,109,59,.22)] transition hover:bg-ember-dark disabled:cursor-wait disabled:opacity-60">
                {busy ? "One moment…" : mode === "signup" ? "Create my account" : "Sign in"}
                {!busy && <span aria-hidden="true">→</span>}
              </button>
            </form>
            <p className="mt-6 text-center text-xs leading-5 text-stone-400">
              Your food preferences help us filter choices. They are never relaxed without your say.
            </p>
          </div>
        </section>
      </div>
    </main>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1.5 flex items-center justify-between gap-2 text-xs font-bold text-stone-700">
        {label}
        {hint && <span className="font-normal text-stone-400">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

export function Brand({ light = false }: { light?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <span className={`grid h-10 w-10 place-items-center rounded-2xl text-lg font-black ${light ? "bg-ember text-white" : "bg-ember text-white"}`} aria-hidden="true">t.</span>
      <span className={`text-lg font-extrabold tracking-[-.04em] ${light ? "text-white" : "text-ink"}`}>twiggy <span className={light ? "text-orange-200" : "text-ember"}>genie</span></span>
    </div>
  );
}
