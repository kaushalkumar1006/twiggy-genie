"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiRequest, formatPaise, isRecord } from "./api";
import { Brand } from "./auth-screen";
import { ChatRequestError, streamChat } from "./sse";
import type { Cart, ChatEvent, OrderPreview, Profile, RestaurantResult, User } from "./types";
import { ChatApprovalResultSchema, type ChatApprovalResult } from "@twiggy/contracts";
import { previewProblem, type Pending } from "./checkout";
import { Tracking } from "./tracking";
import { z } from "zod";

const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Pune", "Chennai"];
const DIETS = [
  { value: "veg", label: "Vegetarian" },
  { value: "jain", label: "Jain" },
  { value: "eggetarian", label: "Eggetarian" },
  { value: "nonveg", label: "Non-vegetarian" },
] as const;

interface DashboardProps {
  token: string;
  user: User;
  profile: Profile;
  cart: Cart | null;
  offline: boolean;
  onSignOut: () => Promise<void>;
  onCartRefresh: () => Promise<void>;
  onProfileChange: (profile: Profile) => void;
  onDisconnected: () => void;
}

interface ChatLine {
  id: string;
  role: "user" | "assistant";
  text: string;
  activities?: Array<{ id: string; name: string; status: "working" | "done" | "failed" }>;

  error?: string;
}

export function Dashboard(props: DashboardProps) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [matches, setMatches] = useState<RestaurantResult[]>([]);
  const [message, setMessage] = useState("");
  const [sending, setSending] = useState(false);
  const [streamError, setStreamError] = useState("");
  const [disconnected, setDisconnected] = useState(props.offline);
  const [cartOpen, setCartOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [deciding, setDeciding] = useState(false);
  const decisionLock = useRef(false);
  const [notice, setNotice] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (orderId && notice.startsWith("Order placed")) return;
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [lines, matches, pending, orderId, notice]);

  const refreshCart = async () => {
    try {
      await props.onCartRefresh();
      setDisconnected(false);
    } catch {
      setDisconnected(true);
      props.onDisconnected();
    }
  };

  const invalidate = () => {
    setPending(null);
    setNotice("Cart or preferences edited. Request a fresh preview before checkout.");
  };

  const applyDecision = (result: ChatApprovalResult) => {
    if (result.type === "approval_required") {
      setPending(result);
      setNotice("");
      return;
    }
    setPending(null);
    if (result.type === "order_placed") {
      setOrderId(result.orderId);
      setRevision(n => n + 1);
      setMatches([]);
      setNotice("Order placed: " + result.orderId + " (" + formatPaise(result.totalPaise) + ")");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else setNotice("Preview rejected. No order placed.");
  };

  const decide = async (decision: "approve" | "reject") => {
    if (!pending || sending || decisionLock.current || previewProblem(pending, props.cart, Date.now())) return;
    decisionLock.current = true;
    setDeciding(true);
    setStreamError("");
    const { sessionId, confirmationId, stage } = pending;
    try {
      const result = ChatApprovalResultSchema.parse(await apiRequest("/api/chat/approval", props.token, {
        method: "POST", body: JSON.stringify({ sessionId, confirmationId, stage, decision }),
      }));
      applyDecision(result);
      setLines(current => [...current, {
        id: crypto.randomUUID(), role: "assistant",
        text: result.type === "order_placed" ? "Order placed: " + result.orderId :
          result.type === "approval_rejected" ? "Preview rejected. No order placed." : result.message,
      }]);
    } catch (err) {
      setPending(null);
      setOrderId(null);
      setRevision(n => n + 1);
      setStreamError((err instanceof Error ? err.message : "Decision not verified.") +
        " Check your latest order before requesting another preview.");
    } finally {
      await refreshCart();
      decisionLock.current = false;
      setDeciding(false);
    }
  };

  const onChatEvent = (lineId: string, event: ChatEvent) => {
    if (event.type === "session") setSessionId(event.sessionId);
    if (event.type === "text_delta") {
      setLines((current) => current.map((line) =>
        line.id === lineId ? { ...line, text: line.text + event.text } : line
      ));
    }
    if (event.type === "tool_start") {
      if (event.toolName === "search_restaurants") setMatches([]);
      setLines((current) => current.map((line) => line.id === lineId
        ? {
            ...line,
            activities: [...(line.activities ?? []), {
              id: `${Date.now()}-${line.activities?.length ?? 0}`,
              name: event.toolName,
              status: "working",
            }],
          }
        : line));
    }
    if (event.type === "tool_result") {
      if (event.toolName === "add_to_cart") setPending(null);
      if (event.toolName === "cancel_order" || event.toolName === "track_order") setRevision(n => n + 1);
      const failed = isRecord(event.result) && event.result.ok === false;
      setLines((current) => current.map((line) => {
        if (line.id !== lineId) return line;
        const activities = [...(line.activities ?? [])];
        const index = activities.findLastIndex((activity) =>
          activity.name === event.toolName && activity.status === "working"
        );
        if (index >= 0) activities[index] = { ...activities[index]!, status: failed ? "failed" : "done" };
        return { ...line, activities };
      }));
      if (event.toolName === "search_restaurants") {
        const data = isRecord(event.result) && isRecord(event.result.result) ? event.result.result : null;
        const items = data && Array.isArray(data.items) ? data.items : [];
        setMatches(items.filter(isRestaurantResult));
      }
      if (event.toolName === "add_to_cart" || event.toolName === "view_cart") void refreshCart();
      const toolErrorMessage = failed &&
        isRecord(event.result) &&
        isRecord(event.result.error) &&
        typeof event.result.error.message === "string"
        ? event.result.error.message
        : null;
      if (toolErrorMessage) {
        setLines((current) => current.map((line) =>
          line.id === lineId ? { ...line, error: toolErrorMessage } : line
        ));
      }
    }
    if (event.type === "preview") {
      setPending(null);
      setLines(current => current.map(line => line.id === lineId && !line.text
        ? { ...line, text: "Server preview received for " + formatPaise(event.result.totalPaise) + ". " } : line));
    }
    if (event.type === "approval_required" || event.type === "order_placed" || event.type === "approval_rejected") {
      applyDecision(event);
    }
    if (event.type === "error") {
      setLines((current) => current.map((line) => line.id === lineId ? { ...line, error: event.message } : line));
      if (event.code.startsWith("CONFIRMATION_") || event.code.startsWith("CHAT_APPROVAL_")) setPending(null);
      if (event.code === "UNAUTHORIZED") setDisconnected(true);
    }
    if (event.type === "done") {
      if (event.toolCallLimitReached) {
        setLines((current) => current.map((line) =>
          line.id === lineId ? { ...line, error: "Genie reached its tool limit. Send another message to continue." } : line
        ));
      }
    }
  };

  const sendMessage = async (event?: FormEvent<HTMLFormElement>, suggestion?: string) => {
    event?.preventDefault();
    const text = (suggestion ?? message).trim();
    if (!text || sending || decisionLock.current) return;
    setNotice("");
    if (text === "Preview my current cart only.") setPending(null);
    const assistantId = crypto.randomUUID();
    setLines((current) => [
      ...current,
      { id: crypto.randomUUID(), role: "user", text },
      { id: assistantId, role: "assistant", text: "", activities: [] },
    ]);
    setMessage("");
    setSending(true);
    setStreamError("");
    try {
      await streamChat(props.token, text, sessionId, (chatEvent) => onChatEvent(assistantId, chatEvent));
      setDisconnected(false);
    } catch (error) {
      const description = error instanceof Error ? error.message : "The chat connection was interrupted.";
      setPending(null);
      setStreamError(description);
      setDisconnected(true);
      setLines((current) => current.map((line) =>
        line.id === assistantId ? { ...line, error: description } : line
      ));
      props.onDisconnected();
      if (error instanceof ChatRequestError && error.status === 401) void props.onSignOut();
    } finally {
      setLines(current => current.map(line => line.id !== assistantId ? line : {
        ...line,
        activities: (line.activities ?? []).map(activity =>
          activity.status === "working" ? { ...activity, status: "failed" } : activity
        ),
      }));
      await refreshCart();
      setSending(false);
    }
  };

  const addDish = async (dishId: string) => {
    if (decisionLock.current) return;
    if (pending) invalidate();
    setStreamError("");
    try {
      await apiRequest("/api/cart/items", props.token, {
        method: "POST",
        body: JSON.stringify({ dishId, quantity: 1 }),
      });
    } catch (error) {
      setStreamError(error instanceof Error ? error.message : "That dish could not be added.");
    } finally {
      await refreshCart();
    }
  };

  const saveProfile = async (updates: { name: string; city: string; diet: string; allergens: string[]; budget: string }) => {
    const body = {
      name: updates.name,
      city: updates.city,
      diet: updates.diet,
      allergens: updates.allergens,
      budget: updates.budget.trim() ? Number(updates.budget) : null,
    };
    const response = await apiRequest<{ profile: Profile }>("/api/profile", props.token, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
    if (pending) invalidate();
    props.onProfileChange(response.profile);
    setProfileOpen(false);
    await refreshCart();
  };

  return (
    <main className="min-h-screen px-3 pb-6 pt-3 sm:px-6 sm:pt-5 lg:px-8">
      <div className="mx-auto max-w-[1500px]">
        <header className="flagship-header mb-4 flex items-center justify-between rounded-2xl border border-white/80 bg-white/90 px-4 py-3 shadow-sm sm:px-6">
          <Brand />
          <div className="flex items-center gap-2 sm:gap-4">
            <span className={`hidden items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold sm:flex ${disconnected ? "bg-red-50 text-red-700" : "bg-[#edf4ed] text-sage"}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${disconnected ? "bg-red-500" : "bg-sage"}`} />
              {disconnected ? "Reconnecting" : "Ready when you are"}
            </span>
            <button
              type="button"
              onClick={() => setProfileOpen(true)}
              className="flex items-center gap-2 rounded-full bg-[#f5f1eb] py-1.5 pl-1.5 pr-3 text-left transition hover:bg-[#eee7dd]"
              aria-label="Open profile settings"
            >
              <span className="grid h-8 w-8 place-items-center rounded-full bg-[#e8cbb7] text-xs font-extrabold text-[#583c2c]">
                {props.profile.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="hidden max-w-[130px] truncate text-xs font-bold sm:block">{props.profile.name}</span>
            </button>
            <button type="button" onClick={() => void props.onSignOut()} className="rounded-lg px-2 py-2 text-xs font-bold text-stone-500 hover:bg-stone-100 hover:text-ink">
              <span className="hidden sm:inline">Sign out</span>
              <span className="sm:hidden" aria-label="Sign out">↗</span>
            </button>
          </div>
        </header>
        <nav aria-label="Workspace" className="workspace-nav mb-4 flex flex-wrap gap-x-5 gap-y-2 px-2 text-sm font-semibold">
          <a href="#genie">Discover</a>
          <button type="button" onClick={() => setProfileOpen(true)}>Preferences</button>
          <button type="button" onClick={() => { setCartOpen(true); document.getElementById("cart")?.scrollIntoView({ block: "nearest" }); }}>Cart</button>
          {props.user.isAdmin && <a href="/admin">Admin</a>}
        </nav>
        {notice && <p role="status" className="mb-3 break-words rounded-xl bg-white p-4 text-sm font-bold text-sage">{notice}</p>}
        <Tracking token={props.token} orderId={orderId} revision={revision} />

        {disconnected && (
          <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
            <span>Connection interrupted. Your cart and saved preferences remain yours.</span>
            <button type="button" onClick={() => { void refreshCart(); }} className="shrink-0 font-bold underline underline-offset-2">Retry</button>
          </div>
        )}

        <section className="mb-4 grid grid-cols-2 gap-3 rounded-2xl border border-white bg-white px-4 py-3 shadow-sm sm:grid-cols-4 lg:hidden" aria-label="Saved food preferences">
          <ProfileFact label="City" value={props.profile.city} />
          <ProfileFact label="Diet" value={DIETS.find((item) => item.value === props.profile.diet)?.label ?? props.profile.diet} />
          <ProfileFact label="Allergens" value={props.profile.allergens.length ? props.profile.allergens.map(displayToken).join(", ") : "None"} />
          <ProfileFact label="Budget" value={props.profile.defaultBudgetPaise === null ? "Not set" : formatPaise(props.profile.defaultBudgetPaise)} />
        </section>

        <div className="grid items-start gap-4 lg:grid-cols-[238px_minmax(0,1fr)_310px] xl:gap-5">
          <ProfileCard profile={props.profile} user={props.user} onEdit={() => setProfileOpen(true)} />

          <section id="genie" className="flex min-h-[68vh] flex-col overflow-hidden rounded-[1.75rem] border border-white bg-white shadow-card lg:min-h-[calc(100vh-112px)]" aria-label="Genie conversation">
            <div className="flex items-center justify-between border-b border-line-soft px-5 py-4 sm:px-7">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[.18em] text-ember">Your food companion</p>
                <h1 className="mt-1 font-serif text-2xl tracking-[-.03em]">What sounds good?</h1>
              </div>
              <div className="grid h-10 w-10 place-items-center rounded-2xl bg-[#fff0e7] text-lg text-ember" aria-hidden="true">✳</div>
            </div>

            <div className="scrollbar-soft flex-1 space-y-5 overflow-y-auto px-4 py-5 sm:px-7 sm:py-7" aria-live="polite" aria-relevant="additions text">
              {lines.length === 0 ? (
                <div className="mx-auto flex max-w-3xl flex-col items-center py-2 text-center sm:py-4">
                  <div className="food-hero w-full rounded-3xl px-6 py-12 text-left text-white sm:px-8 sm:py-16">
                    <p className="max-w-[13ch] font-serif text-4xl sm:text-5xl">Find your next favorite.</p>
                    <p className="mt-4 max-w-[25ch] text-sm text-white/90">Explore menus that fit your tastes and preferences.</p>
                  </div>
                  <div className="mt-7 flex flex-wrap justify-center gap-2">
                    {["Find a meal within my budget", "Plan dinner for 4", "Show me something spicy"].map((suggestion) => (
                      <button key={suggestion} type="button" disabled={deciding || sending} onClick={() => void sendMessage(undefined, suggestion)} className="rounded-full border border-line-soft bg-white px-3.5 py-2 text-xs font-semibold text-stone-600 transition hover:border-ember/50 hover:bg-[#fff9f5] hover:text-ember">
                        {suggestion}
                      </button>
                    ))}
                  </div>
                </div>
              ) : lines.map((line) => <ChatBubble key={line.id} line={line} />)}
              {matches.length > 0 && (
                <div className="space-y-4" aria-label="Restaurant results">
                  <h2 className="font-serif text-2xl">Matching restaurants</h2>
                  {matches.map((match) => (
                    <RestaurantCard key={match.restaurant.id} result={match} onAdd={addDish} />
                  ))}
                </div>
              )}
              {sending && (
                <div className="flex items-center gap-2 pl-1 text-xs font-semibold text-stone-400" role="status">
                  <span className="flex gap-1"><i className="h-1.5 w-1.5 animate-bounce rounded-full bg-ember [animation-delay:-.2s]" /><i className="h-1.5 w-1.5 animate-bounce rounded-full bg-ember [animation-delay:-.1s]" /><i className="h-1.5 w-1.5 animate-bounce rounded-full bg-ember" /></span>
                  {lines.at(-2)?.text === "Preview my current cart only." ? "Preparing preview..." : "Checking your request..."}
                </div>
              )}
              {pending && <Checkout key={pending.confirmationId + pending.stage} pending={pending} cart={props.cart}
                busy={deciding} sending={sending} decide={decide} />}
              <div ref={bottomRef} />
            </div>

            <form onSubmit={(event) => void sendMessage(event)} className="composer border-t border-line-soft bg-[#fffdfa] p-3 sm:p-5">
              {lines.length > 0 && !!props.cart?.items.length && !pending && !sending && !deciding && (
                <button type="button" onClick={() => void sendMessage(undefined, "Preview my current cart only.")}
                  className="mb-3 rounded-full border border-line-soft bg-white px-3 py-2 text-xs font-semibold text-sage">
                  Review saved cart
                </button>
              )}
              {streamError && <p className="mb-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">{streamError}</p>}
              <label htmlFor="chat-message" className="sr-only">Message Genie</label>
              <div className="flex items-end gap-2 rounded-2xl border border-[#e9e1d8] bg-white p-2 shadow-sm focus-within:border-ember/60 focus-within:ring-4 focus-within:ring-ember/10">
                <textarea
                  id="chat-message"
                  rows={1}
                  maxLength={4000}
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void sendMessage();
                    }
                  }}
                  placeholder="Tell Genie what you’re craving…"
                  className="max-h-32 min-h-11 flex-1 resize-y border-0 bg-transparent px-3 py-3 text-sm outline-none placeholder:text-stone-400 focus:ring-0"
                />
                <button type="submit" disabled={deciding || sending || !message.trim()} aria-label="Send message" className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-ember text-lg font-bold text-white transition hover:bg-ember-dark disabled:cursor-not-allowed disabled:bg-stone-200 disabled:text-stone-400">
                  ↑
                </button>
              </div>
              <p className="mt-2 text-center text-[10px] text-stone-400">Genie checks current menus and prices. Your saved restrictions always apply.</p>
            </form>
          </section>

          <div id="cart" className={`${cartOpen ? "fixed inset-0 z-40 flex items-end bg-black/30 p-2 sm:items-center sm:justify-center" : ""} lg:static lg:block`}>
            {cartOpen && <button type="button" className="absolute inset-0 -z-10 cursor-default lg:hidden" aria-label="Close cart" onClick={() => setCartOpen(false)} />}
            <div className={`${cartOpen ? "max-h-[85vh] w-full overflow-y-auto rounded-[1.75rem] shadow-2xl sm:max-w-md" : "hidden lg:block"}`}>
              <CartPanel
                locked={deciding || sending}
                onEdit={() => { if (pending) invalidate(); }}
                onPreview={() => { setCartOpen(false); void sendMessage(undefined, "Preview my current cart only."); }}
                token={props.token}
                cart={props.cart}
                onCartRefresh={refreshCart}
                onError={setStreamError}
                onClose={() => setCartOpen(false)}
              />
            </div>
          </div>
        </div>

        <button type="button" onClick={() => setCartOpen(true)} className="fixed bottom-5 right-4 z-30 flex items-center gap-3 rounded-full bg-ink px-5 py-3.5 text-sm font-bold text-white shadow-xl lg:hidden" aria-label={`Open cart, ${props.cart?.items.length ?? 0} items`}>
          <span>Cart</span>
          <span className="grid h-6 min-w-6 place-items-center rounded-full bg-ember px-1 text-[11px]">{props.cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0}</span>
          <span>{formatPaise(props.cart?.bill.totalPaise ?? 0)}</span>
        </button>
      </div>

      {profileOpen && (
        <ProfileDialog
          user={props.user}
          profile={props.profile}
          onClose={() => setProfileOpen(false)}
          onSave={saveProfile}
        />
      )}
    </main>
  );
}

function ProfileCard({ profile, user, onEdit }: { profile: Profile; user: User; onEdit: () => void }) {
  return (
    <aside className="hidden space-y-4 lg:block" aria-label="Your profile">
      <section className="rounded-[1.5rem] border border-white bg-white p-5 shadow-sm">
        <div className="flex items-start justify-between">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[.18em] text-stone-400">Your table</p>
            <h2 className="mt-1 font-serif text-xl">{profile.name}</h2>
          </div>
          <button type="button" onClick={onEdit} className="rounded-lg px-2 py-1 text-xs font-bold text-ember hover:bg-[#fff0e7]">Edit</button>
        </div>
        <p className="mt-1 break-all text-xs text-stone-400">{user.email}</p>
        <div className="my-4 h-px bg-line-soft" />
        <ProfileFact label="Deliver to" value={profile.city} />
        <ProfileFact label="Diet" value={DIETS.find((item) => item.value === profile.diet)?.label ?? profile.diet} />
        <ProfileFact label="Allergens" value={profile.allergens.length ? profile.allergens.map(displayToken).join(", ") : "None saved"} />
        <ProfileFact label="Usual budget" value={profile.defaultBudgetPaise === null ? "Not set" : formatPaise(profile.defaultBudgetPaise)} />
      </section>
      <section className="rounded-[1.5rem] border border-[#f1ddce] bg-[#fff6ef] p-5">
        <p className="text-xs font-bold text-[#945034]">Made for your comfort</p>
        <p className="mt-2 text-xs leading-5 text-[#946e5a]">Genie filters with your saved diet and allergens. No suggestion overrides them.</p>
      </section>
    </aside>
  );
}

function ProfileFact({ label, value }: { label: string; value: string }) {
  return <div className="mb-3 last:mb-0"><p className="text-[10px] font-semibold uppercase tracking-[.12em] text-stone-400">{label}</p><p className="mt-1 break-words text-sm font-semibold text-stone-700">{value}</p></div>;
}

function displayToken(value: string) {
  return value.replaceAll("_", " ");
}

function allergenSummary(dish: Pick<RestaurantResult["matchingDishes"][number], "allergensKnown" | "allergens">) {
  if (!dish.allergensKnown) return "Allergen information unavailable";
  if (dish.allergens.length === 0) return "No listed allergens";
  return dish.allergens.map(displayToken).join(", ");
}

function isRestaurantResult(value: unknown): value is RestaurantResult {
  return RestaurantResultSchema.safeParse(value).success;
}

const RestaurantResultSchema = z.object({
  restaurant: z.object({
    id: z.string(),
    name: z.string(),
    city: z.string(),
    cuisine: z.string(),
    rating: z.number(),
    isOpen: z.boolean(),
    isOrderable: z.boolean(),
  }),
  matchingDishes: z.array(z.object({
    id: z.string(),
    name: z.string(),
    pricePaise: z.number().int(),
    rating: z.number(),
    vegType: z.enum(["veg", "egg", "nonveg"]),
    jainFriendly: z.boolean(),
    spiceLevel: z.number().int(),
    allergensKnown: z.boolean(),
    allergens: z.array(z.string()),
    etaMinutes: z.number().int().nullable(),
  })),
});

function RestaurantCard({ result, onAdd }: { result: RestaurantResult; onAdd: (dishId: string) => Promise<void> }) {
  return (
    <article className="restaurant-card overflow-hidden rounded-2xl border border-line-soft bg-white shadow-sm">
      <div className="flex items-start justify-between gap-3 bg-[#eef3ec] px-4 py-4">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-extrabold text-ink">{result.restaurant.name}</h3>
          <p className="mt-1 text-[11px] text-stone-500">{result.restaurant.cuisine} · {result.restaurant.city}</p>
        </div>
        <span className="sr-only">{result.restaurant.isOrderable ? "Accepting orders" : "Not accepting orders"}</span>
        <span className="shrink-0 rounded-full bg-white px-2.5 py-1 text-[11px] font-bold text-stone-600">★ {result.restaurant.rating.toFixed(1)}</span>
      </div>
      <div className="divide-y divide-line-soft px-4">
        {result.matchingDishes.map((dish) => (
          <div key={dish.id} className="flex items-center justify-between gap-3 py-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-stone-800">{dish.name}</p>
              <p className="mt-1 text-xs text-stone-500">{formatPaise(dish.pricePaise)} · {allergenSummary(dish)}{dish.etaMinutes !== null && ` · ~${dish.etaMinutes} min`}</p>
            </div>
            <button type="button" disabled={!result.restaurant.isOrderable} onClick={() => void onAdd(dish.id)} aria-label={`Add ${dish.name} to cart`} className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-[#f4c9b0] text-lg font-semibold text-ember transition hover:bg-[#fff0e7] disabled:cursor-not-allowed disabled:border-stone-200 disabled:text-stone-300">+</button>
          </div>
        ))}
      </div>
    </article>
  );
}

function ChatBubble({ line }: { line: ChatLine }) {
  const isAssistant = line.role === "assistant";
  return (
    <article className={`flex gap-3 ${isAssistant ? "justify-start" : "justify-end"}`}>
      {isAssistant && <span className="mt-1 grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-[#fff0e7] text-sm text-ember" aria-hidden="true">✳</span>}
      <div className={`max-w-[88%] space-y-3 sm:max-w-[82%] ${isAssistant ? "" : "rounded-2xl rounded-br-md bg-[#f3eee7] px-4 py-3"}`}>
        {line.text && <p className={`chat-markdown whitespace-pre-wrap text-sm leading-6 ${isAssistant ? "pt-1 text-stone-700" : "text-ink"}`}>{line.text}</p>}
        {!!line.activities?.length && (
          <div className="flex flex-wrap gap-1.5" aria-label="Genie activity">
            {line.activities.map((activity) => (
              <span key={activity.id} className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-semibold ${activity.status === "failed" ? "bg-red-50 text-red-700" : activity.status === "working" ? "bg-[#fff0e7] text-ember-dark" : "bg-[#edf4ed] text-sage"}`}>
                {activity.status === "working" ? <i className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" /> : <span aria-hidden="true">{activity.status === "failed" ? "!" : "✓"}</span>}
                {toolLabel(activity.name)}
              </span>
            ))}
          </div>
        )}
        {line.error && <p className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800" role="alert">{line.error}</p>}
      </div>
      {!isAssistant && <span className="mt-1 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#e8cbb7] text-xs font-extrabold text-[#583c2c]" aria-hidden="true">You</span>}
    </article>
  );
}

function Checkout({ pending, cart, busy, sending, decide }: {
  pending: Pending; cart: Cart | null; busy: boolean; sending: boolean;
  decide: (decision: "approve" | "reject") => Promise<void>;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, Date.parse(pending.preview.expiresAt) - Date.now() + 10));
    return () => clearTimeout(timer);
  }, [pending]);
  const problem = previewProblem(pending, cart, now);
  const high = pending.stage === "high_value";
  return (
    <section className="space-y-3 pb-5 text-sm" aria-label="Checkout">
      <PreviewCard preview={pending.preview} />
      {busy || sending ? <p role="status">{busy ? "Recording your decision..." : "Checking your cart..."}</p> :
        problem ? <p role="alert" className="text-red-800">{problem} Review your cart again.</p> :
        <>
          <p className="font-semibold">{high ? "Second confirmation required: this order exceeds \u20b92,000. No order has been placed." :
            pending.preview.requiresHighValueConfirmation ? "Step 1 of 2: review this high-value order." : "Confirm these items and the exact total to place your order."}</p>
          <div className="flex flex-wrap gap-3">
            <button className="rounded-xl border px-4 py-3 font-bold" onClick={() => void decide("reject")}>Reject preview</button>
            <button className="rounded-xl bg-ink px-4 py-3 font-bold text-white" onClick={() => void decide("approve")}>
              {high ? "Confirm high-value order" : pending.preview.requiresHighValueConfirmation ? "Continue to second confirmation" : "Place order"} &middot; {formatPaise(pending.preview.totalPaise)}
            </button>
          </div>
        </>}
    </section>
  );
}

function PreviewCard({ preview }: { preview: OrderPreview }) {
  return (
    <section className="overflow-hidden rounded-2xl border border-[#d7e5d6] bg-[#f2f7ef]" aria-label="Server-issued order preview">
      <div className="flex items-start justify-between gap-3 border-b border-[#dce9d9] px-4 py-3">
        <div><p className="text-[10px] font-bold uppercase tracking-[.15em] text-ember">Order preview</p><h3 className="mt-1 text-sm font-extrabold">{preview.restaurant.name}</h3></div>
        <span className="rounded-full bg-white px-2.5 py-1 text-[10px] font-bold text-stone-500">Expires {new Date(preview.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
      </div>
      <div className="space-y-2 px-4 py-3">
        {preview.items.map((item) => <div key={item.dishId} className="flex justify-between gap-3 text-xs"><span className="min-w-0 truncate text-stone-600">{item.quantity} × {item.name}</span><span className="shrink-0 font-semibold">{formatPaise(item.lineTotalPaise)}</span></div>)}
        <div className="flex justify-between border-t border-[#f0e0d4] pt-2 text-sm font-extrabold"><span>Total</span><span>{formatPaise(preview.totalPaise)}</span></div>
      </div>
    </section>
  );
}

function toolLabel(name: string) {
  const labels: Record<string, string> = {
    search_restaurants: "Finding restaurants",
    get_menu: "Checking the menu",
    add_to_cart: "Updating your cart",
    view_cart: "Checking your cart",
    preview_order: "Preparing order preview",
    track_order: "Checking order status",
    cancel_order: "Updating order",
  };
  return labels[name] ?? "Using a food tool";
}

function CartPanel({
  token,
  locked, onEdit, onPreview,
  cart,
  onCartRefresh,
  onError,
  onClose,
}: {
  token: string;
  locked: boolean;
  onEdit: () => void;
  onPreview: () => void;
  cart: Cart | null;
  onCartRefresh: () => Promise<void>;
  onError: (error: string) => void;
  onClose: () => void;
}) {
  const [busyDish, setBusyDish] = useState<string | null>(null);
  const [error, setError] = useState("");
  const items = cart?.items ?? [];

  const mutate = async (item: Cart["items"][number], action: "increment" | "decrement" | "remove") => {
    onEdit();
    setBusyDish(item.dishId);
    onError("");
    setError("");
    try {
      const path = "/api/cart/items/" + encodeURIComponent(item.dishId);
      const remove = action === "remove" || (action === "decrement" && item.quantity === 1);
      await apiRequest(path, token, remove ? { method: "DELETE" } : {
        method: "PATCH",
        body: JSON.stringify({ quantity: item.quantity + (action === "increment" ? 1 : -1) }),
      });
    } catch (mutationError) {
      const description = mutationError instanceof Error ? mutationError.message : "The cart could not be updated.";
      setError(description);
      onError(description);
    } finally {
      // The server may have committed the edit before the response failed.
      await onCartRefresh();
      setBusyDish(null);
    }
  };

  return (
    <section className="rounded-[1.5rem] border border-white bg-white p-5 shadow-card" aria-label="Your cart">
      <div className="mb-4 flex items-center justify-between">
        <div><p className="sr-only">Server-calculated totals</p><h2 className="font-serif text-2xl">Your cart <span className="font-sans text-sm font-bold text-stone-400">({items.reduce((sum, item) => sum + item.quantity, 0)})</span></h2></div>
        <button type="button" onClick={onClose} className="rounded-lg px-2 py-1 text-xl text-stone-400 hover:bg-stone-100 lg:hidden" aria-label="Close cart">×</button>
      </div>

      {cart?.restaurant && (
        <div className="mb-4 flex items-center justify-between rounded-xl bg-[#f8f5f0] px-3 py-2.5">
          <div className="min-w-0"><p className="truncate text-xs font-bold">{cart.restaurant.name}</p><p className="mt-0.5 text-[10px] text-stone-500">{cart.restaurant.city}</p></div>
          <span className={`ml-2 shrink-0 rounded-full px-2 py-1 text-[9px] font-bold ${cart.restaurant.isOrderable ? "bg-[#e6f0e6] text-sage" : "bg-amber-100 text-amber-800"}`}>{cart.restaurant.isOrderable ? "Orderable" : "Currently closed"}</span>
        </div>
      )}

      {error && <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800" role="alert">{error}</p>}
      {items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[#e9e1d8] px-4 py-10 text-center">
          <span className="text-2xl" aria-hidden="true">＋</span>
          <p className="mt-2 text-sm font-bold text-stone-700">A little space for something good.</p>
          <p className="mt-1 text-xs leading-5 text-stone-400">Ask Genie to find a dish or add one from its results.</p>
        </div>
      ) : (
        <div className="max-h-[40vh] space-y-3 overflow-y-auto pr-1 lg:max-h-[42vh]">
          {items.map((item) => (
            <article key={item.dishId} className="rounded-xl border border-line-soft p-3">
              <div className="flex justify-between gap-2">
                <div className="min-w-0"><h3 className="truncate text-xs font-bold">{item.name}</h3><p className="mt-1 text-[10px] text-stone-400">{formatPaise(item.unitPricePaise)} each</p></div>
                <p className="shrink-0 text-xs font-extrabold">{formatPaise(item.lineTotalPaise)}</p>
              </div>
              <div className="mt-3 flex items-center justify-between">
                <div className="inline-flex items-center rounded-lg border border-line-soft">
                  <button type="button" disabled={locked || busyDish !== null} onClick={() => void mutate(item, "decrement")} aria-label={`Decrease ${item.name} quantity`} className="grid h-8 w-8 place-items-center text-sm font-bold text-stone-600 hover:bg-stone-50 disabled:opacity-40">−</button>
                  <span className="min-w-7 text-center text-xs font-bold" aria-label={`Quantity ${item.quantity}`}>{item.quantity}</span>
                  <button type="button" disabled={locked || busyDish !== null} onClick={() => void mutate(item, "increment")} aria-label={`Increase ${item.name} quantity`} className="grid h-8 w-8 place-items-center text-sm font-bold text-ember hover:bg-[#fff8f4] disabled:opacity-40">+</button>
                </div>
                <button type="button" disabled={locked || busyDish !== null} onClick={() => void mutate(item, "remove")} className="px-2 py-1 text-[10px] font-semibold text-stone-400 underline underline-offset-2 hover:text-red-600 disabled:opacity-40">Remove</button>
              </div>
            </article>
          ))}
        </div>
      )}

      <div className="mt-5 space-y-2 border-t border-line-soft pt-4 text-xs">
        <MoneyRow label="Items" value={formatPaise(cart?.bill.subtotalPaise ?? 0)} />
        <MoneyRow label="Delivery" value={formatPaise(cart?.bill.deliveryFeePaise ?? 0)} />
        <MoneyRow label="Tax" value={formatPaise(cart?.bill.taxPaise ?? 0)} />
        <MoneyRow label="Total" value={formatPaise(cart?.bill.totalPaise ?? 0)} strong />
        {cart?.budgetLimitPaise !== null && cart?.budgetLimitPaise !== undefined && (
          <p className="pt-1 text-[10px] text-stone-400">Saved budget: {formatPaise(cart.budgetLimitPaise)}</p>
        )}
      </div>
      <button disabled={locked || !!busyDish || !items.length} onClick={onPreview}
        className="mt-4 w-full rounded-xl bg-ink px-4 py-3 font-bold text-white disabled:opacity-50">
        Review order
      </button>
    </section>
  );
}

function MoneyRow({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return <div className={`flex justify-between ${strong ? "border-t border-line-soft pt-2 text-sm font-extrabold text-ink" : "text-stone-500"}`}><span>{label}</span><span className={strong ? "" : "font-semibold text-stone-700"}>{value}</span></div>;
}

function ProfileDialog({
  user,
  profile,
  onClose,
  onSave,
}: {
  user: User;
  profile: Profile;
  onClose: () => void;
  onSave: (updates: { name: string; city: string; diet: string; allergens: string[]; budget: string }) => Promise<void>;
}) {
  const [name, setName] = useState(profile.name);
  const [city, setCity] = useState(profile.city);
  const [diet, setDiet] = useState(profile.diet);
  const [allergens, setAllergens] = useState(profile.allergens.join(", "));
  const [budget, setBudget] = useState(profile.defaultBudgetPaise === null ? "" : String(profile.defaultBudgetPaise / 100));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await onSave({
        name: name.trim(),
        city,
        diet,
        allergens: allergens.split(",").map((item) => item.trim()).filter(Boolean),
        budget,
      });
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Profile changes could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-[#201a16]/45 p-4 backdrop-blur-sm" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="profile-heading" className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[1.75rem] bg-white p-6 shadow-2xl sm:p-8">
        <div className="flex items-start justify-between">
          <div><p className="text-[10px] font-bold uppercase tracking-[.18em] text-ember">Your preferences</p><h2 id="profile-heading" className="mt-1 font-serif text-3xl">Make it yours.</h2><p className="mt-2 text-xs text-stone-500">{user.email} · email can’t be changed here</p></div>
          <button type="button" onClick={onClose} className="rounded-lg px-2 py-1 text-xl text-stone-400 hover:bg-stone-100" aria-label="Close profile settings">×</button>
        </div>
        <form className="mt-6 space-y-4" onSubmit={(event) => void submit(event)}>
          <Field label="Name"><input required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} /></Field>
          <Field label="City"><select value={city} onChange={(event) => setCity(event.target.value)}>{CITIES.map((item) => <option key={item}>{item}</option>)}</select></Field>
          <Field label="Diet"><select value={diet} onChange={(event) => setDiet(event.target.value as typeof diet)}>{DIETS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></Field>
          <Field label="Allergens" hint="Comma-separated"><input value={allergens} onChange={(event) => setAllergens(event.target.value)} placeholder="Peanuts, dairy" /></Field>
          <Field label="Default budget" hint="Rupees"><input type="number" min="0" max="100000" step="1" value={budget} onChange={(event) => setBudget(event.target.value)} placeholder="No budget set" /></Field>
          {error && <p className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800" role="alert">{error}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="rounded-xl px-4 py-2.5 text-xs font-bold text-stone-600 hover:bg-stone-100">Cancel</button>
            <button type="submit" disabled={saving} className="rounded-xl bg-ember px-5 py-2.5 text-xs font-bold text-white hover:bg-ember-dark disabled:opacity-60">{saving ? "Saving…" : "Save preferences"}</button>
          </div>
        </form>
      </section>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <label className="block"><span className="mb-1.5 flex justify-between text-xs font-bold text-stone-700">{label}{hint && <span className="font-normal text-stone-400">{hint}</span>}</span><span className="block [&_input]:w-full [&_input]:rounded-xl [&_input]:border [&_input]:border-line-soft [&_input]:bg-[#fffdfa] [&_input]:px-3 [&_input]:py-2.5 [&_input]:text-sm [&_input]:outline-none [&_input:focus]:border-ember/60 [&_select]:w-full [&_select]:rounded-xl [&_select]:border [&_select]:border-line-soft [&_select]:bg-[#fffdfa] [&_select]:px-3 [&_select]:py-2.5 [&_select]:text-sm [&_select]:outline-none [&_select:focus]:border-ember/60">{children}</span></label>;
}
