"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest, ApiRequestError, loadCart, loadIdentity } from "@/api";
import type { Cart, Profile, User } from "@/types";
import { AuthScreen, type AuthValues } from "@/auth-screen";
import { Dashboard } from "@/dashboard";

const TOKEN_STORAGE_KEY = "twiggy.session";

export default function HomePage() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const cartRequest = useRef(0);
  const [cart, setCart] = useState<Cart | null>(null);
  const [booting, setBooting] = useState(true);
  const [authBusy, setAuthBusy] = useState(false);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);

  const hydrate = useCallback(async (sessionToken: string) => {
    const identity = await loadIdentity(sessionToken);
    setUser(identity.user);
    setProfile(identity.profile);
    setCart(identity.cart);
    setOffline(false);
  }, []);

  useEffect(() => {
    const storedToken = window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
    if (!storedToken) {
      setBooting(false);
      return;
    }
    setToken(storedToken);
    void hydrate(storedToken)
      .catch((loadError: unknown) => {
        window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
        setToken(null);
        setOffline(!(loadError instanceof ApiRequestError) || loadError.status === 0);
        setError(loadError instanceof Error ? loadError.message : "Could not restore your session.");
      })
      .finally(() => setBooting(false));
  }, [hydrate]);

  const authenticate = async (mode: "signup" | "login", values: AuthValues) => {
    setAuthBusy(true);
    setError("");
    try {
      const response = await apiRequest<{ token: string; user: User }>(
        mode === "signup" ? "/api/auth/signup" : "/api/auth/login",
        null,
        {
          method: "POST",
          body: JSON.stringify(mode === "signup"
            ? {
                name: values.name,
                email: values.email,
                password: values.password,
                city: values.city,
                diet: values.diet,
                allergens: values.allergens,
                ...(values.budget ? { budget: Number(values.budget) } : {}),
              }
            : { email: values.email, password: values.password }),
        },
      );
      const identity = await loadIdentity(response.token);
      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, response.token);
      setToken(response.token);
      setUser(identity.user);
      setProfile(identity.profile);
      setCart(identity.cart);
      setOffline(false);
    } catch (authError) {
      setOffline(authError instanceof ApiRequestError && authError.status === 0);
      setError(authError instanceof Error ? authError.message : "Authentication failed.");
    } finally {
      setAuthBusy(false);
    }
  };

  const signOut = async () => {
    let logoutError = "";
    if (token) {
      try {
        await apiRequest<void>("/api/auth/logout", token, { method: "POST" });
      } catch (requestError) {
        if (!(requestError instanceof ApiRequestError) || requestError.status !== 401) {
          logoutError = requestError instanceof Error
            ? `Signed out of this browser, but the server could not revoke the session: ${requestError.message}`
            : "Signed out of this browser, but the server could not confirm session revocation.";
        }
      }
    }
    window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    cartRequest.current++;
    setToken(null);
    setUser(null);
    setProfile(null);
    setCart(null);
    setError(logoutError);
    setOffline(logoutError !== "");
  };

  const refreshCart = useCallback(async () => {
    if (!token || window.sessionStorage.getItem(TOKEN_STORAGE_KEY) !== token) return;
    const request = ++cartRequest.current;
    const latest = await loadCart(token);
    if (request !== cartRequest.current) return;
    setCart(latest);
    setOffline(false);
  }, [token]);

  const updateProfile = (nextProfile: Profile) => {
    setProfile(nextProfile);
    if (user) setUser({ ...user, name: nextProfile.name, profile: nextProfile });
  };

  if (booting) {
    return (
      <main className="grid min-h-screen place-items-center px-6">
        <div className="flex items-center gap-3 text-sm font-semibold text-stone-600" role="status">
          <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-ember" />
          Preparing your table…
        </div>
      </main>
    );
  }

  if (!token || !user || !profile) {
    return (
      <AuthScreen
        busy={authBusy}
        error={error}
        disconnected={offline}
        onAuthenticate={authenticate}
      />
    );
  }

  return (
    <Dashboard
      token={token}
      user={user}
      profile={profile}
      cart={cart}
      offline={offline}
      onSignOut={signOut}
      onCartRefresh={refreshCart}
      onProfileChange={updateProfile}
      onDisconnected={() => setOffline(true)}
    />
  );
}
