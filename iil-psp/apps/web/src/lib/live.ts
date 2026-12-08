"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import { API, api } from "./api";

const ROOMS = ["gate", "atc", "security", "executive", "weighbridge"];
let socket: Socket | null = null;

export function getSocket(): Socket {
  if (!socket) {
    socket = io(API.replace(/\/api\/v1\/?$/, ""), {
      transports: ["websocket", "polling"],
      auth: (cb) => cb({ token: typeof window !== "undefined" ? localStorage.getItem("iil_token") ?? "" : "" }),
    });
    socket.on("connect", () => ROOMS.forEach((r) => socket!.emit("join", r)));
  }
  return socket;
}

export function resetSocket(): void {
  socket?.disconnect();
  socket = null;
}

export function useConnected(): boolean {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    const s = getSocket();
    setOk(s.connected);
    const on = () => setOk(true);
    const off = () => setOk(false);
    s.on("connect", on);
    s.on("disconnect", off);
    return () => {
      s.off("connect", on);
      s.off("disconnect", off);
    };
  }, []);
  return ok;
}

export function useLive(events: string[], cb: (event: string, payload: any) => void): void {
  const ref = useRef(cb);
  ref.current = cb;
  const key = events.join(",");
  useEffect(() => {
    const s = getSocket();
    const handlers = events.map((e) => {
      const h = (p: any) => ref.current(e, p);
      s.on(e, h);
      return [e, h] as const;
    });
    return () => handlers.forEach(([e, h]) => s.off(e, h));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

/** GET a path, refetch when any listed socket event arrives, and optionally poll. */
export function useData<T = any>(path: string, events: string[] = [], pollMs = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api<T>("GET", path));
      setError(null);
    } catch (e: any) {
      setError(e.message);
    }
  }, [path]);
  useEffect(() => {
    load();
    if (!pollMs) return;
    const t = setInterval(load, pollMs);
    return () => clearInterval(t);
  }, [load, pollMs]);
  useLive(events, () => {
    load();
  });
  return { data, error, reload: load };
}
