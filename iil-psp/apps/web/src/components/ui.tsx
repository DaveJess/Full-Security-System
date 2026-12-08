"use client";
import React, { useState } from "react";

export type Tone = "green" | "amber" | "red" | "blue" | "slate";

const BADGE: Record<Tone, string> = {
  green: "bg-emerald-50 text-emerald-700 border-emerald-200",
  amber: "bg-amber-50 text-amber-700 border-amber-200",
  red: "bg-red-50 text-red-700 border-red-200",
  blue: "bg-sky-50 text-sky-700 border-sky-200",
  slate: "bg-slate-100 text-slate-600 border-slate-200",
};
const SOLID: Record<Tone, string> = {
  green: "bg-emerald-600 text-white hover:bg-emerald-700",
  amber: "bg-amber-500 text-white hover:bg-amber-600",
  red: "bg-red-600 text-white hover:bg-red-700",
  blue: "bg-sky-600 text-white hover:bg-sky-700",
  slate: "bg-white text-slate-700 border border-slate-300 hover:bg-slate-50",
};

export const signalTone = (s: string): Tone => (s === "GREEN" ? "green" : s === "AMBER" ? "amber" : "red");
export const inputCls =
  "w-full rounded-md bg-white border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900 placeholder-slate-400 focus:outline-none focus:border-sky-500 focus:ring-1 focus:ring-sky-500";
export const th = "px-2 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-500";
export const td = "px-2 py-2 text-sm text-slate-700";

export function Badge({ tone = "slate", children }: { tone?: Tone; children: React.ReactNode }) {
  return <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${BADGE[tone]}`}>{children}</span>;
}

export function Card({ title, right, children, className = "" }: { title?: string; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-slate-200 bg-white p-5 shadow-sm ${className}`}>
      {(title || right) && (
        <header className="mb-4 flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
          {right}
        </header>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
        {subtitle && <p className="mt-1 max-w-2xl text-sm text-slate-500">{subtitle}</p>}
      </div>
      {children && <div className="flex items-center gap-2">{children}</div>}
    </div>
  );
}

export function Tabs({ tabs, value, onChange }: { tabs: { id: string; label: string; badge?: number | string }[]; value: string; onChange: (id: string) => void }) {
  return (
    <div className="flex gap-1 overflow-x-auto border-b border-slate-200">
      {tabs.map((t) => (
        <button
          key={t.id}
          onClick={() => onChange(t.id)}
          className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${value === t.id ? "border-sky-600 text-sky-700" : "border-transparent text-slate-500 hover:text-slate-800"}`}
        >
          {t.label}
          {t.badge !== undefined && t.badge !== 0 && <span className="ml-2 rounded-full bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">{t.badge}</span>}
        </button>
      ))}
    </div>
  );
}

export function Btn({ tone = "blue", busy, className = "", children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: Tone; busy?: boolean }) {
  return (
    <button {...rest} disabled={busy || rest.disabled} className={`rounded-md px-3 py-1.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${SOLID[tone]} ${className}`}>
      {busy ? "Working…" : children}
    </button>
  );
}

export function Stat({ label, value, sub, tone = "slate" }: { label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: Tone }) {
  const color = tone === "green" ? "text-emerald-700" : tone === "amber" ? "text-amber-700" : tone === "red" ? "text-red-700" : tone === "blue" ? "text-sky-700" : "text-slate-900";
  return (
    <div>
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`mt-1 text-3xl font-semibold ${color}`}>{value}</div>
      {sub && <div className="mt-1 text-xs text-slate-500">{sub}</div>}
    </div>
  );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-xs font-medium text-slate-600">
      <span className="mb-1 block">{label}</span>
      {children}
    </label>
  );
}

export type ActionMsg = { ok: boolean; text: string } | null;

/** Runs an async action, tracks busy state, and keeps the one-line result message. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<ActionMsg>(null);
  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setMsg(null);
    try {
      const text = await fn();
      setMsg({ ok: true, text: text ?? "Done" });
    } catch (e: any) {
      setMsg({ ok: false, text: e.message ?? "Failed" });
    } finally {
      setBusy(false);
    }
  };
  return { busy, msg, run };
}

export function Msg({ m }: { m: ActionMsg }) {
  if (!m) return null;
  return (
    <p className={`mt-2 rounded-md border px-3 py-2 text-xs ${m.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-red-200 bg-red-50 text-red-800"}`}>{m.text}</p>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="py-8 text-center text-sm text-slate-400">{children}</p>;
}
