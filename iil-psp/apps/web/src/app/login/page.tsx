"use client";
import React, { useState } from "react";
import { post } from "@/lib/api";
import { ROLE_LABEL, type Role } from "@/lib/perms";
import { useSession } from "@/lib/session";
import { Btn, Field, Msg, inputCls, useAction } from "@/components/ui";

const HINTS: [string, Role][] = [
  ["md@iilpsp.demo", "MD"],
  ["cso@iilpsp.demo", "CSO"],
  ["supply@iilpsp.demo", "SUPPLY_CHAIN_MANAGER"],
  ["supervisor@iilpsp.demo", "PRODUCTION_SUPERVISOR"],
  ["gate@iilpsp.demo", "GATE_SECURITY"],
  ["yard@iilpsp.demo", "YARD_MARSHAL"],
  ["admin@iilpsp.demo", "ADMIN"],
];

export default function LoginPage() {
  const { status, signIn } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const a = useAction();

  const login = () =>
    a.run(async () => {
      const r = await post("/auth/login", { email, password });
      signIn(r.token, r.user);
      window.location.href = "/";
      return "Signed in.";
    });

  return (
    <div className="flex min-h-screen items-center justify-center bg-black px-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 text-center">
          <div className="text-2xl font-bold tracking-tight text-white">IIL-PSP</div>
          <div className="text-sm text-slate-300">Integrated Logistics, Yard & Security Platform</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="space-y-4">
            <Field label="Email"><input autoFocus className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" /></Field>
            <Field label="Password"><input type="password" className={inputCls} value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={(e) => e.key === "Enter" && login()} /></Field>
            <Btn className="w-full" busy={a.busy} onClick={login} disabled={!email || !password}>Sign in</Btn>
            {a.msg && !a.msg.ok && <Msg m={{ ok: false, text: a.msg.text === "INVALID_CREDENTIALS" ? "Incorrect email or password." : a.msg.text === "TOO_MANY_ATTEMPTS" ? "Too many attempts. Try again in 10 minutes." : a.msg.text }} />}
          </div>
        </div>
        {status?.hints && (
          <details className="mt-4 rounded-lg border border-slate-200 bg-white p-3 text-sm">
            <summary className="cursor-pointer text-slate-500">Demo accounts (development only)</summary>
            <p className="mt-2 text-xs text-slate-500">Password for all: <code>Demo@12345</code></p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {HINTS.map(([e, r]) => (
                <button key={e} onClick={() => { setEmail(e); setPassword("Demo@12345"); }} className="rounded-full border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50">{ROLE_LABEL[r]}</button>
              ))}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}
