"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import React, { useCallback, useEffect, useState } from "react";
import { useConnected, useData, useLive } from "@/lib/live";
import { patch, post } from "@/lib/api";
import { hhmm } from "@/lib/demo";
import { ROLE_LABEL, canAccess, canResolveAlerts } from "@/lib/perms";
import { useSession } from "@/lib/session";
import { Btn, Field, Msg, inputCls, useAction, type Tone } from "./ui";

const NAV: { href: string; label: string }[] = [
  { href: "/", label: "Overview" },
  { href: "/vms", label: "Gate & Visitors" },
  { href: "/atc-queue", label: "Truck Yard" },
  { href: "/weighbridge", label: "Weighbridge & Factory" },
  { href: "/security", label: "Security & Perimeter" },
  { href: "/rules", label: "Operations Rules" },
  { href: "/demo-lab", label: "Demo Lab" },
  { href: "/admin/users", label: "Users" },
];

function beep() {
  try {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value = 880;
    gain.gain.value = 0.05;
    osc.start();
    setTimeout(() => {
      osc.stop();
      ctx.close();
    }, 450);
  } catch {
    /* audio needs a prior user gesture */
  }
}

// Only events that need a human's attention become toasts.
const DESCRIBE: Record<string, (p: any) => [string, Tone] | null> = {
  "sitrep:updated": (p) => (p.sitrep.status === "STOP_WORK" ? [`Stop work: ${p.sitrep.departmentName} (${String(p.sitrep.reasonCode).replace(/_/g, " ")})`, "red"] : [`Work resumed: ${p.sitrep.departmentName}`, "green"]),
  "perimeter:breach": (p) => [`Fence breach: ${p.event.sectorCode}. Camera sent to ${p.ptz.preset}`, "red"],
  "weighbridge:settled": (p) => (p.flagged ? [`Ticket ${p.ticketNumber} flagged (${(p.flagReasons ?? []).join(", ").replace(/_/g, " ")})`, "amber"] : null),
  "weighbridge:override-alert": (p) => [`Manual weight override on ${p.ticketNumber}`, "red"],
  "security:post-unattended": (p) => [`Post unattended: ${p.guardCode} (${p.minutes} min)`, "amber"],
  "vms:gate-denied": (p) => [`Gate denied: ${String(p.reason).replace(/_/g, " ")}`, "red"],
  "vms:zone-violation": (p) => [`Zone violation at ${p.zone}`, "red"],
};

const TOAST_TONE: Record<Tone, string> = {
  green: "border-emerald-200 bg-emerald-50 text-emerald-900",
  amber: "border-amber-200 bg-amber-50 text-amber-900",
  red: "border-red-200 bg-red-50 text-red-900",
  blue: "border-sky-200 bg-sky-50 text-sky-900",
  slate: "border-slate-200 bg-white text-slate-900",
};

/** Appears only when something needs attention; renders nothing when all is well. */
function AlertStrip() {
  const { user } = useSession();
  const alerts = useData<any>("/alerts/summary", ["sitrep:updated", "perimeter:breach", "perimeter:updated"], 30000);
  const stopped: any[] = (alerts.data?.production?.departments ?? []).filter((d: any) => d.status === "STOP_WORK");
  const fence: any[] = alerts.data?.fence ?? [];
  const mayAct = canResolveAlerts(user?.role);
  const act = (id: string, status: string) => patch(`/perimeter/events/${id}`, { status }).then(() => alerts.reload());
  if (stopped.length === 0 && fence.length === 0) return null;
  return (
    <div className="space-y-2">
      {stopped.map((d) => (
        <div key={d.id} className="pulse-bar flex flex-wrap items-center gap-2 rounded-lg border border-red-300 bg-red-600 px-4 py-2 text-sm font-medium text-white">
          <span>Stop work: {d.departmentName}</span>
          <span className="font-normal text-red-100">
            {String(d.reasonCode).replace(/_/g, " ")} · expected back around {hhmm(d.estimatedResumeAt)}. Gate clearances for affected products are on hold.
          </span>
        </div>
      ))}
      {fence.map((e) => (
        <div key={e.id} className="pulse-bar flex flex-wrap items-center gap-3 rounded-lg border border-red-300 bg-red-600 px-4 py-2 text-sm font-medium text-white">
          <span>Fence alert: {e.sectorCode}</span>
          <span className="font-normal text-red-100">{String(e.sensorType).replace(/_/g, " ")} · camera preset {e.ptzCameraPreset ?? "pending"} · {e.status.toLowerCase()}</span>
          {mayAct && (
            <span className="ml-auto flex gap-2">
              {e.status === "ACTIVE" && <button className="rounded bg-white/20 px-2 py-0.5 text-xs hover:bg-white/30" onClick={() => act(e.id, "INVESTIGATING")}>Investigate</button>}
              <button className="rounded bg-white px-2 py-0.5 text-xs text-red-700 hover:bg-red-50" onClick={() => act(e.id, "RESOLVED")}>Resolve</button>
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

function ChangePassword({ onClose }: { onClose: () => void }) {
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const a = useAction();
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl">
        <h3 className="text-base font-semibold">Change password</h3>
        <div className="mt-3 space-y-3">
          <Field label="Current password"><input type="password" className={inputCls} value={cur} onChange={(e) => setCur(e.target.value)} /></Field>
          <Field label="New password (8+ characters, letters and a number)"><input type="password" className={inputCls} value={next} onChange={(e) => setNext(e.target.value)} /></Field>
        </div>
        <Msg m={a.msg} />
        <div className="mt-4 flex justify-end gap-2">
          <Btn tone="slate" onClick={onClose}>Close</Btn>
          <Btn busy={a.busy} onClick={() => a.run(async () => { await post("/auth/change-password", { currentPassword: cur, newPassword: next }); setCur(""); setNext(""); return "Password changed."; })}>Update</Btn>
        </div>
      </div>
    </div>
  );
}

function AppChrome({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const { user, status, signOut } = useSession();
  const connected = useConnected();
  const [toasts, setToasts] = useState<{ id: number; text: string; tone: Tone }[]>([]);
  const [pw, setPw] = useState(false);

  const onEvent = useCallback((event: string, payload: any) => {
    if (event === "perimeter:breach") beep();
    const d = DESCRIBE[event]?.(payload);
    if (!d) return;
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text: d[0], tone: d[1] }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  }, []);
  useLive(Object.keys(DESCRIBE), onEvent);

  const items = NAV.filter((n) => canAccess(user?.role, n.href, !!status?.demoOpen) && (n.href !== "/demo-lab" || status?.demoTools));
  const allowed = canAccess(user?.role, path, !!status?.demoOpen);
  const initials = (user?.fullName ?? "Demo").split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase();

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-slate-200 bg-white md:flex">
        <div className="px-5 py-5">
          <div className="flex items-center gap-2">
            <span className="text-lg font-bold tracking-tight text-slate-900">IIL-PSP</span>
            <span title={connected ? "Live updates connected" : "Live updates offline"} className={`h-2 w-2 rounded-full ${connected ? "bg-emerald-500" : "bg-red-500"}`} />
          </div>
          <div className="text-xs text-slate-500">Logistics, Yard & Security</div>
        </div>
        <nav className="flex-1 space-y-0.5 px-3">
          {items.map((n) => {
            const active = n.href === "/" ? path === "/" : path.startsWith(n.href);
            return (
              <Link key={n.href} href={n.href} className={`block rounded-md px-3 py-2 text-sm ${active ? "bg-sky-50 font-medium text-sky-700" : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"}`}>
                {n.label}
              </Link>
            );
          })}
        </nav>
        <div className="border-t border-slate-200 p-4">
          {user ? (
            <>
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-sky-100 text-xs font-semibold text-sky-700">{initials}</span>
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-slate-900">{user.fullName}</div>
                  <div className="truncate text-xs text-slate-500">{ROLE_LABEL[user.role]}</div>
                </div>
              </div>
              <div className="mt-3 flex gap-2">
                <Btn tone="slate" className="flex-1" onClick={() => setPw(true)}>Password</Btn>
                <Btn tone="slate" className="flex-1" onClick={signOut}>Sign out</Btn>
              </div>
            </>
          ) : (
            <Link href="/login" className="text-sm text-sky-700">Sign in</Link>
          )}
          {status?.demoOpen && <div className="mt-3 rounded bg-amber-50 px-2 py-1 text-xs text-amber-700">Open demo mode: no login enforced</div>}
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <nav className="flex gap-1 overflow-x-auto border-b border-slate-200 bg-white px-2 py-2 md:hidden">
          {items.map((n) => (
            <Link key={n.href} href={n.href} className={`whitespace-nowrap rounded-md px-3 py-1.5 text-sm ${(n.href === "/" ? path === "/" : path.startsWith(n.href)) ? "bg-sky-50 font-medium text-sky-700" : "text-slate-600"}`}>{n.label}</Link>
          ))}
          {user && <button onClick={signOut} className="ml-auto whitespace-nowrap px-3 text-sm text-slate-500">Sign out</button>}
        </nav>
        <main className="mx-auto max-w-6xl space-y-6 px-4 py-6 md:px-8 md:py-8">
          <AlertStrip />
          {allowed ? children : (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
              <div className="text-lg font-semibold">You don&apos;t have access to this area</div>
              <p className="mt-1 text-sm text-slate-500">Your role ({user ? ROLE_LABEL[user.role] : "none"}) does not include this module.</p>
              <Link href="/" className="mt-4 inline-block text-sm font-medium text-sky-700">Back to overview</Link>
            </div>
          )}
        </main>
      </div>

      <div className="fixed bottom-4 right-4 z-40 flex w-96 max-w-[90vw] flex-col gap-2">
        {toasts.map((t) => (
          <div key={t.id} className={`rounded-lg border px-3 py-2 text-sm shadow-lg ${TOAST_TONE[t.tone]}`}>{t.text}</div>
        ))}
      </div>
      {pw && <ChangePassword onClose={() => setPw(false)} />}
    </div>
  );
}

export default function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const { user, status, ready } = useSession();
  const open = !!status?.demoOpen;

  useEffect(() => {
    if (!ready) return;
    if (!user && !open && path !== "/login") router.replace("/login");
    if (user && path === "/login") router.replace("/");
  }, [ready, user, open, path, router]);

  if (path === "/login") return <>{children}</>;
  if (!ready || (!user && !open)) return <div className="flex min-h-screen items-center justify-center text-sm text-slate-400">Loading…</div>;
  return <AppChrome>{children}</AppChrome>;
}
