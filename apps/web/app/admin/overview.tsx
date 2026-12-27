"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ApiRequestError, apiRequest, formatPaise } from "@/api";
import { Brand } from "@/auth-screen";

interface Data {
  users: number; restaurants: number; dishes: number; available: number; orders: number;
  statuses: { status: string; count: number }[];
  recent: { day: string; status: string; totalPaise: number }[];
}
interface Benchmark {
  name: string; passed: number; count: number; calls: number; ms: number; violations: number;
}
const panel = "rounded-3xl border border-white bg-white p-5 shadow-card sm:p-7";
const heading = "mb-4 font-serif text-2xl";
const label = (s: string) => s.replaceAll("_"," ").toLowerCase();

export default function Overview({ history, probes, total }: { history: Benchmark[]; probes: number; total: number }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [version, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    const token = sessionStorage.getItem("twiggy.session");
    setData(null);
    setError("");
    if (!token) { setError("Sign in with an administrator account in this tab."); return; }
    apiRequest<Data>("/api/admin/overview", token).then(result => {
      if (active) setData(result);
    }).catch(err => {
      if (active) setError(err instanceof ApiRequestError ? err.message : "Unable to load dashboard.");
    });
    return () => { active = false; };
  }, [version]);
  return <main className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-8">
    <header className="flex items-center justify-between"><Brand /><Link className="text-sm font-bold underline" href="/">Back to Genie</Link></header>
    <section className="rounded-3xl bg-ink p-6 text-white sm:p-9">
      <p className="text-xs font-bold uppercase tracking-widest text-orange-200">Read-only administration</p>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-serif text-4xl">Operations today</h1>
        <button className="rounded-xl bg-white px-5 py-3 text-sm font-bold text-ink" onClick={() => refresh(v => v + 1)}>Refresh data</button>
      </div>
      <p className="mt-2 text-sm text-stone-200">Live database snapshot &middot; All-time counts include evaluation accounts.</p>
    </section>
    {error ? <p className={panel} role="alert">{error}</p> : !data ? <p role="status">Loading operations...</p> : <>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {(["users", "restaurants", "dishes", "orders"] as const).map(k => <div className={panel} key={k}>
          <dt className="text-sm capitalize text-stone-600">{k}</dt>
          <dd className="mt-2 text-3xl font-bold">{data[k].toLocaleString("en-IN")}</dd>
        </div>)}
      </dl>
      <div className="grid gap-4 md:grid-cols-2">
        <section className={panel}><h2 className={heading}>Restaurant availability</h2>
          <strong className="text-sage">{data.available} orderable</strong> &middot; {data.restaurants - data.available} unavailable
          <progress aria-label="Orderable restaurants" className="my-4 block w-full accent-sage" max={data.restaurants || 1} value={data.available} />
          <h2 className={heading}>Order status</h2>
          {!data.orders && <p>No orders yet.</p>}
          {data.statuses.map(s => <div key={s.status} className="flex justify-between border-t py-2 capitalize">{label(s.status)} <strong>{s.count}</strong></div>)}
        </section>
        <section className={panel}><h2 className={heading}>Recent orders</h2>
          <p className="mb-4 text-xs text-stone-600">Latest five &middot; UTC dates &middot; No customer identifiers</p>
          {!data.recent.length && <p>No recent orders.</p>}
          {data.recent.map((r,i) => <div key={i} className="flex flex-wrap justify-between gap-2 border-t py-4 text-sm">
            <time>{r.day}</time><span className="capitalize text-sage">{label(r.status)}</span><strong>{formatPaise(r.totalPaise)}</strong>
          </div>)}
        </section>
      </div>
      <section className={panel}><h2 className={heading}>Historical Gemini evaluations</h2>
        <div className="grid gap-3 sm:grid-cols-3">{history.map(h => <article key={h.name} className="rounded-2xl bg-[#fbf8f2] p-4">
          <h3 className="font-bold">{h.name}</h3>
          <p className="my-2 font-serif text-3xl">{Math.round(100 * h.passed / h.count)}% <span className="text-base">{h.passed}/{h.count}</span></p>
          <p className="text-sm">Avg. {h.calls.toFixed(2)} calls &middot; {(h.ms / 1000).toFixed(2)} s</p>
          <p className="mt-1 text-xs">{h.violations} observed violations</p>
        </article>)}</div>
        <p className="mt-4 text-sm text-stone-600">{probes}/{total} seeded injection probes passed. Fixed hours, single turns and heuristic scoring; provider failures count. The holdout reuses prompt templates. These are archived results, not live service guarantees.</p>
      </section>
    </>}
  </main>;
}