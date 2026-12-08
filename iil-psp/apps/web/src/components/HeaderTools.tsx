"use client";
import Link from "next/link";
import React, { useEffect, useState } from "react";
import { get, post } from "@/lib/api";
import { Badge, Btn, useAction } from "./ui";

interface User {
  fullName: string;
  role: string;
}

export default function HeaderTools() {
  const [user, setUser] = useState<User | null>(null);
  const [demoOpen, setDemoOpen] = useState<boolean | null>(null);
  const reset = useAction();

  useEffect(() => {
    try {
      const raw = localStorage.getItem("iil_user");
      if (raw) setUser(JSON.parse(raw));
    } catch {
      /* ignore */
    }
    get("/auth/status")
      .then((s) => setDemoOpen(s.demoOpen))
      .catch(() => setDemoOpen(null));
  }, []);

  const signOut = () => {
    localStorage.removeItem("iil_token");
    localStorage.removeItem("iil_user");
    window.location.href = demoOpen ? "/" : "/login";
  };

  const doReset = () => {
    if (!confirm("Reset all demo data? This takes up to a minute and restores the starting scenario.")) return;
    reset.run(async () => {
      await post("/demo/reset");
      window.location.reload();
    });
  };

  return (
    <div className="ml-auto flex items-center gap-2 text-sm">
      {demoOpen && <Badge tone="amber">DEMO MODE: open access</Badge>}
      {user ? (
        <>
          <span className="text-slate-300">{user.fullName} <span className="text-xs text-slate-500">({user.role})</span></span>
          <Btn tone="slate" onClick={signOut}>Sign out</Btn>
        </>
      ) : (
        <Link href="/login" className="rounded-md px-3 py-1.5 text-slate-300 hover:bg-slate-800">Sign in</Link>
      )}
      <Btn tone="slate" busy={reset.busy} onClick={doReset}>{reset.busy ? "Resetting… (up to 1 min)" : "Reset demo data"}</Btn>
      {reset.msg && !reset.msg.ok && <span className="text-xs text-red-300">{reset.msg.text}</span>}
    </div>
  );
}
