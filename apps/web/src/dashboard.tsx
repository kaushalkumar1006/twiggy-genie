"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { apiRequest, formatPaise, isRecord } from "./api";
import { Brand } from "./auth-screen";
import { ChatRequestError, streamChat } from "./sse";
import type { Cart, ChatEvent, OrderPreview, Profile, RestaurantResult, User } from "./types";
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
  onCartChange: (cart: Cart | null) => void;
  onCartRefresh: () => Promise<void>;
  onProfileChange: (profile: Profile) => void;
  onDisconnected: () => void;
}

interface ChatLine {
  id: string;
  role: "user" | "assistant";
  text: string;
  activities?: Array<{ id: string; name: string; status: "working" | "done" | "failed" }>;
  preview?: OrderPreview;
  approvalStage?: "order" | "high_value";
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
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [lines, matches]);

  const refreshCart = async () => {
    try {
      await props.onCartRefresh();
      setDisconnected(false);
    } catch {
      setDisconnected(true);
      props.onDisconnected();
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
      setLines((current) => current.map((line) => line.id === lineId ? { ...line, preview: event.result } : line));
    }
    if (event.type === "approval_required") {
      setLines((current) => current.map((line) => line.id === lineId
        ? { ...line, preview: event.preview, approvalStage: event.stage }
        : line));
    }
    if (event.type === "error") {
      setLines((current) => current.map((line) => line.id === lineId ? { ...line, error: event.message } : line));
      if (event.code === "UNAUTHORIZED") setDisconnected(true);
    }
    if (event.type === "done") {
      if (event.toolCallLimitReached) {
        setLines((current) => current.map((line) =>
          line.id === lineId ? { ...line, error: "Genie reached its tool limit. Send another message to continue." } : line
        ));
      }
      void refreshCart();
    }
  };

  const sendMessage = async (event?: FormEvent<HTMLFormElement>, suggestion?: string) => {
    event?.preventDefault();
    const text = (suggestion ?? message).trim();
    if (!text || sending) return;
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
      setStreamError(description);
      setDisconnected(true);
      setLines((current) => current.map((line) =>
        line.id === assistantId ? { ...line, error: description } : line
      ));
      props.onDisconnected();
      if (error instanceof ChatRequestError && error.status === 401) void props.onSignOut();
    } finally {
      setSending(false);
      void refreshCart();
    }
  };

  const addDish = async (dishId: string) => {
    setStreamError("");
    try {
      await apiRequest("/api/cart/items", props.token, {
        method: "POST",
        body: JSON.stringify({ dishId, quantity: 1 }),
      });
      await refreshCart();
    } catch (error) {
      setStreamError(error instanceof Error ? error.message : "That dish could not be added.");
      if (error instanceof Error && error.message.toLowerCase().includes("reach")) setDisconnected(true);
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
    props.onProfileChange(response.profile);
    setProfileOpen(false);
    await refreshCart();
  };

  return (
    <main className="min-h-screen px-3 pb-6 pt-3 sm:px-6 sm:pt-5 lg:px-8">
      <div className="mx-auto max-w-[1500px]">
        <header className="mb-4 flex items-center justify-between rounded-2xl border border-white/80 bg-white/90 px-4 py-3 shadow-sm sm:px-6">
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

          <section className="flex min-h-[68vh] flex-col overflow-hidden rounded-[1.75rem] border border-white bg-white shadow-card lg:min-h-[calc(100vh-112px)]" aria-label="Genie conversation">
            <div className="flex items-center justify-between border-b border-line-soft px-5 py-4 sm:px-7">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[.18em] text-ember">Your food companion</p>
                <h1 className="mt-1 font-serif text-2xl tracking-[-.03em]">What sounds good?</h1>
              </div>
              <div className="grid h-10 w-10 place-items-center rounded-2xl bg-[#fff0e7] text-lg text-ember" aria-hidden="true">✳</div>
            </div>

            <div className="scrollbar-soft flex-1 space-y-5 overflow-y-auto px-4 py-5 sm:px-7 sm:py-7" aria-live="polite" aria-relevant="additions text">
              {lines.length === 0 ? (
                <div className="mx-auto flex max-w-lg flex-col items-center py-8 text-center sm:py-16">
                  <span className="mb-5 grid h-16 w-16 place-items-center rounded-[1.4rem] bg-[#fff0e7] text-2xl text-ember">✳</span>
                  <p className="font-serif text-3xl tracking-[-.035em]">A good meal starts here.</p>
                  <p className="mt-3 max-w-sm text-sm leading-6 text-stone-500">Tell me what you’re craving, and I’ll find options that fit your preferences.</p>
                  <div className="mt-7 flex flex-wrap justify-center gap-2">
                    {["Find a comforting dinner", "Show me something spicy", "I’m in the mood for dessert"].map((suggestion) => (
                      <button key={suggestion} type="button" disabled={sending} onClick={() => void sendMessage(undefined, suggestion)} className="rounded-full border border-line-soft bg-white px-3.5 py-2 text-xs font-semibold text-stone-600 transition hover:border-ember/50 hover:bg-[#fff9f5] hover:text-ember">
                        {suggestion}
                      </button>
                    ))}
                  </div>
                </div>
              ) : lines.map((line) => <ChatBubble key={line.id} line={line} />)}
              {matches.length > 0 && (
                <div className="space-y-3" aria-label="Restaurant results">
                  {matches.map((match) => (
                    <RestaurantCard key={match.restaurant.id} result={match} onAdd={addDish} />
                  ))}
                </div>
              )}
              {sending && (
                <div className="flex items-center gap-2 pl-1 text-xs font-semibold text-stone-400" role="status">
                  <span className="flex gap-1"><i className="h-1.5 w-1.5 animate-bounce rounded-full bg-ember [animation-delay:-.2s]" /><i className="h-1.5 w-1.5 animate-bounce rounded-full bg-ember [animation-delay:-.1s]" /><i className="h-1.5 w-1.5 animate-bounce rounded-full bg-ember" /></span>
                  Genie is thinking
                </div>
              )}
              {streamError && <p className="sr-only" role="alert">{streamError}</p>}
              <div ref={bottomRef} />
            </div>

            <form onSubmit={(event) => void sendMessage(event)} className="border-t border-line-soft bg-[#fffdfa] p-3 sm:p-5">
              {streamError && <p className="mb-2 px-2 text-xs text-red-700" role="alert">{streamError}</p>}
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
                <button type="submit" disabled={sending || !message.trim()} aria-label="Send message" className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-ember text-lg font-bold text-white transition hover:bg-ember-dark disabled:cursor-not-allowed disabled:bg-stone-200 disabled:text-stone-400">
                  ↑
                </button>
              </div>
              <p className="mt-2 text-center text-[10px] text-stone-400">Genie checks current menus and prices. Your saved restrictions always apply.</p>
            </form>
          </section>

          <div className={`${cartOpen ? "fixed inset-0 z-40 flex items-end bg-black/30 p-2 sm:items-center sm:justify-center" : ""} lg:static lg:block`}>
            {cartOpen && <button type="button" className="absolute inset-0 -z-10 cursor-default lg:hidden" aria-label="Close cart" onClick={() => setCartOpen(false)} />}
            <div className={`${cartOpen ? "max-h-[85vh] w-full overflow-y-auto rounded-[1.75rem] shadow-2xl sm:max-w-md" : "hidden lg:block"}`}>
              <CartPanel
                token={props.token}
                cart={props.cart}
                onCartChange={props.onCartChange}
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
    <article className="overflow-hidden rounded-2xl border border-line-soft bg-white shadow-sm">
      <div className="flex items-start justify-between gap-3 bg-[#fffaf5] px-4 py-3">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-extrabold text-ink">{result.restaurant.name}</h3>
          <p className="mt-1 text-[11px] text-stone-500">{result.restaurant.cuisine} · {result.restaurant.city}</p>
        </div>
        <span className="shrink-0 rounded-full bg-white px-2.5 py-1 text-[11px] font-bold text-stone-600">★ {result.restaurant.rating.toFixed(1)}</span>
      </div>
      <div className="divide-y divide-line-soft px-4">
        {result.matchingDishes.map((dish) => (
          <div key={dish.id} className="flex items-center justify-between gap-3 py-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-stone-800">{dish.name}</p>
              <p className="mt-1 text-xs text-stone-500">{formatPaise(dish.pricePaise)} · {allergenSummary(dish)}</p>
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
        {line.preview && <PreviewCard preview={line.preview} stage={line.approvalStage} />}
      </div>
      {!isAssistant && <span className="mt-1 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#e8cbb7] text-xs font-extrabold text-[#583c2c]" aria-hidden="true">You</span>}
    </article>
  );
}

function PreviewCard({ preview, stage }: { preview: OrderPreview; stage: "order" | "high_value" | undefined }) {
  return (
    <section className="overflow-hidden rounded-2xl border border-[#efd8c8] bg-[#fffaf5]" aria-label="Server-issued order preview">
      <div className="flex items-start justify-between gap-3 border-b border-[#f0e0d4] px-4 py-3">
        <div><p className="text-[10px] font-bold uppercase tracking-[.15em] text-ember">Order preview</p><h3 className="mt-1 text-sm font-extrabold">{preview.restaurant.name}</h3></div>
        <span className="rounded-full bg-white px-2.5 py-1 text-[10px] font-bold text-stone-500">Expires {new Date(preview.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
      </div>
      <div className="space-y-2 px-4 py-3">
        {preview.items.map((item) => <div key={item.dishId} className="flex justify-between gap-3 text-xs"><span className="min-w-0 truncate text-stone-600">{item.quantity} × {item.name}</span><span className="shrink-0 font-semibold">{formatPaise(item.lineTotalPaise)}</span></div>)}
        <div className="flex justify-between border-t border-[#f0e0d4] pt-2 text-sm font-extrabold"><span>Total</span><span>{formatPaise(preview.totalPaise)}</span></div>
      </div>
      {stage && <p className="bg-[#f8eee5] px-4 py-3 text-xs leading-5 text-[#81543d]">{stage === "high_value" ? "A separate approval is required for this high-value order." : "Preview received. Checkout and approval controls will be available in Phase 6B."}</p>}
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
  cart,
  onCartChange,
  onCartRefresh,
  onError,
  onClose,
}: {
  token: string;
  cart: Cart | null;
  onCartChange: (cart: Cart | null) => void;
  onCartRefresh: () => Promise<void>;
  onError: (error: string) => void;
  onClose: () => void;
}) {
  const [busyDish, setBusyDish] = useState<string | null>(null);
  const [error, setError] = useState("");
  const items = cart?.items ?? [];

  const mutate = async (item: Cart["items"][number], action: "increment" | "decrement" | "remove") => {
    setBusyDish(item.dishId);
    setError("");
    try {
      const result = action === "remove" || (action === "decrement" && item.quantity === 1)
        ? await apiRequest<{ cart: Cart | null }>(`/api/cart/items/${encodeURIComponent(item.dishId)}`, token, { method: "DELETE" })
        : await apiRequest<{ cart: Cart | null }>(`/api/cart/items/${encodeURIComponent(item.dishId)}`, token, {
            method: "PATCH",
            body: JSON.stringify({ quantity: item.quantity + (action === "increment" ? 1 : -1) }),
          });
      onCartChange(result.cart);
      await onCartRefresh();
    } catch (mutationError) {
      const description = mutationError instanceof Error ? mutationError.message : "The cart could not be updated.";
      setError(description);
      onError(description);
    } finally {
      setBusyDish(null);
    }
  };

  return (
    <section className="rounded-[1.5rem] border border-white bg-white p-5 shadow-card" aria-label="Your cart">
      <div className="mb-4 flex items-center justify-between">
        <div><p className="text-[10px] font-bold uppercase tracking-[.18em] text-stone-400">Your picks</p><h2 className="mt-1 font-serif text-2xl">Your cart <span className="font-sans text-sm font-bold text-stone-400">({items.reduce((sum, item) => sum + item.quantity, 0)})</span></h2></div>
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
                  <button type="button" disabled={busyDish === item.dishId} onClick={() => void mutate(item, "decrement")} aria-label={`Decrease ${item.name} quantity`} className="grid h-8 w-8 place-items-center text-sm font-bold text-stone-600 hover:bg-stone-50 disabled:opacity-40">−</button>
                  <span className="min-w-7 text-center text-xs font-bold" aria-label={`Quantity ${item.quantity}`}>{item.quantity}</span>
                  <button type="button" disabled={busyDish === item.dishId} onClick={() => void mutate(item, "increment")} aria-label={`Increase ${item.name} quantity`} className="grid h-8 w-8 place-items-center text-sm font-bold text-ember hover:bg-[#fff8f4] disabled:opacity-40">+</button>
                </div>
                <button type="button" disabled={busyDish === item.dishId} onClick={() => void mutate(item, "remove")} className="px-2 py-1 text-[10px] font-semibold text-stone-400 underline underline-offset-2 hover:text-red-600 disabled:opacity-40">Remove</button>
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
      <div className="mt-4 rounded-xl bg-[#f7f4ef] px-3 py-2.5 text-[10px] leading-4 text-stone-500">
        Totals come from the server. Order preview and checkout controls arrive in Phase 6B.
      </div>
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
