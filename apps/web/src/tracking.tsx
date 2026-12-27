import { useEffect, useRef, useState } from "react";
import { apiRequest, formatPaise } from "./api";
import { canCancel, isFinal } from "./checkout";

interface Order {
  orderId: string;
  status: string;
  totalPaise: number;
  restaurant: { name: string };
  statusEvents: { status: string; createdAt: string }[];
}

const label = (status: string) => status.replaceAll("_", " ").toLowerCase();

export function Tracking({ token, orderId, revision }: {
  token: string; orderId: string | null; revision: number;
}) {
  const [order, setOrder] = useState<Order | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const lock = useRef(false);
  useEffect(() => {
    if (busy) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let id = orderId;
    const refresh = async () => {
      try {
        const current = id
          ? await apiRequest<Order>("/api/orders/" + encodeURIComponent(id), token)
          : (await apiRequest<{ orders: Order[] }>("/api/orders", token)).orders[0];
        if (!active) return;
        setOrder(current ?? null);
        setError("");
        if (!current || isFinal(current.status)) return;
        id = current.orderId;
      } catch {
        if (!active) return;
        setError("Could not refresh tracking. Retrying shortly.");
      }
      timer = setTimeout(refresh, 8000);
    };
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [token, orderId, revision, busy, retry]);

  const [cancelError, setCancelError] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const cancel = async () => {
    if (!order || lock.current || !canCancel(order.status)) return;
    lock.current = true;
    setBusy(true);
    setCancelError("");
    try {
      setOrder(await apiRequest<Order>("/api/orders/" + encodeURIComponent(order.orderId) + "/cancel", token, { method: "POST" }));
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : "Cancellation could not be verified.");
    } finally {
      setConfirming(null);
      lock.current = false;
      setBusy(false);
    }
  };

  const current = !orderId || order?.orderId === orderId ? order : null;
  if (!current && !orderId && !error) return null;
  return (
    <section aria-label="Order tracking" className="mb-4 rounded-2xl bg-white p-5 text-sm shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-bold uppercase tracking-widest text-sage" role="status">
            {current ? label(current.status) : "Refreshing tracking"}
          </p>
          {current && <h2 className="mt-1 break-words font-serif text-xl">{current.restaurant.name} &middot; {formatPaise(current.totalPaise)}</h2>}
          {(orderId || current) && <p className="break-all text-xs text-stone-600">Order {current?.orderId ?? orderId}</p>}
        </div>
        <button disabled={busy} className="rounded-xl border px-4 py-3 font-semibold" onClick={() => setRetry(n => n + 1)}>Refresh status</button>
      </div>
      <ol className="mt-4 flex flex-wrap gap-3" aria-label="Order timeline">
        {current?.statusEvents.map(event => (
          <li key={event.status} className="rounded-xl bg-[#edf4ed] px-3 py-2 text-sage">
            <strong className="capitalize">{label(event.status)}</strong>{" "}
            <time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleTimeString()}</time>
          </li>
        ))}
      </ol>
      {current && canCancel(current.status) && (
        <div className="mt-3 flex flex-wrap gap-3">
          {confirming === current.orderId ? <>
            <button disabled={busy} onClick={() => void cancel()} className="rounded-xl bg-red-800 px-4 py-3 font-bold text-white">{busy ? "Cancelling..." : "Confirm cancellation"}</button>
            <button disabled={busy} onClick={() => setConfirming(null)}>Keep order</button>
          </> : <button className="py-2 font-bold text-red-800 underline" onClick={() => setConfirming(current.orderId)}>Cancel order</button>}
        </div>
      )}
      {(error || cancelError) && <p role="alert" className="mt-2 text-red-800">{error || cancelError}</p>}
    </section>
  );
}
