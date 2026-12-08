"use client";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { get } from "./api";
import { resetSocket } from "./live";
import type { Role } from "./perms";

export interface User {
  id: string;
  email: string;
  fullName: string;
  role: Role;
}
export interface Status {
  demoOpen: boolean;
  demoTools: boolean;
  hints: boolean;
}
interface Ctx {
  user: User | null;
  status: Status | null;
  ready: boolean;
  signIn: (token: string, user: User) => void;
  signOut: () => void;
}

const SessionContext = createContext<Ctx>({ user: null, status: null, ready: false, signIn: () => undefined, signOut: () => undefined });
export const useSession = () => useContext(SessionContext);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        setStatus(await get<Status>("/auth/status"));
      } catch {
        setStatus(null);
      }
      if (localStorage.getItem("iil_token")) {
        try {
          const me = await get<User>("/auth/me");
          setUser(me);
          localStorage.setItem("iil_user", JSON.stringify(me));
        } catch {
          localStorage.removeItem("iil_token");
          localStorage.removeItem("iil_user");
        }
      }
      setReady(true);
    })();
  }, []);

  const signIn = useCallback((token: string, u: User) => {
    localStorage.setItem("iil_token", token);
    localStorage.setItem("iil_user", JSON.stringify(u));
    setUser(u);
    resetSocket();
  }, []);

  const signOut = useCallback(() => {
    localStorage.removeItem("iil_token");
    localStorage.removeItem("iil_user");
    setUser(null);
    resetSocket();
    window.location.href = "/login";
  }, []);

  const value = useMemo(() => ({ user, status, ready, signIn, signOut }), [user, status, ready, signIn, signOut]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
