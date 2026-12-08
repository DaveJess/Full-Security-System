"use client";
import React, { useMemo, useState } from "react";
import { patch, post } from "@/lib/api";
import { useData } from "@/lib/live";
import { SECTORS, demoActions, hhmm, naira } from "@/lib/demo";
import { Badge, Btn, Card, Empty, Field, Msg, inputCls, td, th, useAction, PageHeader, Tabs } from "@/components/ui";
import DemoOnly from "@/components/DemoOnly";

const SEC_EVENTS = ["security:post-checkin", "security:post-unattended", "security:clock-in"];
const FENCE_EVENTS = ["perimeter:breach", "perimeter:updated"];
const SENSORS = ["FENCE_TRIPPING", "VIBRATION", "TAUT_WIRE", "OPTICAL"] as const;

// Compound drawn on a 720x420 canvas: four perimeter sectors around an inner yard.
const SECTOR_RECT: Record<string, { x: number; y: number; w: number; h: number; label: string }> = {
  N: { x: 40, y: 30, w: 640, h: 44, label: "NORTH" },
  S: { x: 40, y: 346, w: 640, h: 44, label: "SOUTH" },
  W: { x: 40, y: 74, w: 44, h: 272, label: "W" },
  E: { x: 636, y: 74, w: 44, h: 272, label: "E" },
};
const sectorOf = (code: string) => code.split("-").pop() ?? "";

function PerimeterMap({ events, posts }: { events: any[]; posts: any[] }) {
  const active = events.filter((e) => e.status !== "RESOLVED");
  const hot = new Set(active.map((e) => sectorOf(e.sectorCode)));

  const pts = useMemo(() => {
    if (posts.length === 0) return [];
    const lats = posts.map((p) => p.lat);
    const lngs = posts.map((p) => p.lng);
    const [minLat, maxLat, minLng, maxLng] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
    return posts.map((p) => ({
      code: p.code,
      x: 130 + ((p.lng - minLng) / (maxLng - minLng || 1)) * 460,
      y: 320 - ((p.lat - minLat) / (maxLat - minLat || 1)) * 200,
    }));
  }, [posts]);

  return (
    <svg viewBox="0 0 720 420" className="w-full rounded-lg border border-slate-200 bg-slate-50">
      <rect x="84" y="74" width="552" height="272" fill="#f8fafc" stroke="#cbd5e1" />
      <text x="360" y="215" textAnchor="middle" fill="#cbd5e1" fontSize="20">LAGOS PROCESSING COMPLEX</text>
      {Object.entries(SECTOR_RECT).map(([k, r]) => (
        <g key={k}>
          <rect x={r.x} y={r.y} width={r.w} height={r.h} fill={hot.has(k) ? "rgba(239,68,68,.25)" : "rgba(16,185,129,.10)"} stroke={hot.has(k) ? "#ef4444" : "#6ee7b7"} className={hot.has(k) ? "animate-pulse" : ""} />
          <text x={r.x + r.w / 2} y={r.y + r.h / 2 + 4} textAnchor="middle" fill={hot.has(k) ? "#b91c1c" : "#047857"} fontSize="12">{r.label}</text>
          <circle cx={r.x + r.w / 2} cy={k === "N" ? r.y + r.h + 0 : k === "S" ? r.y : r.y + r.h / 2} r="0" />
        </g>
      ))}
      {pts.map((p) => (
        <g key={p.code}>
          <circle cx={p.x} cy={p.y} r="5" fill="#0284c7" />
          <text x={p.x + 8} y={p.y + 4} fill="#64748b" fontSize="9">{p.code.replace("P-", "")}</text>
        </g>
      ))}
      {active.map((e) => {
        const r = SECTOR_RECT[sectorOf(e.sectorCode)];
        if (!r) return null;
        const cx = r.x + r.w / 2;
        const cy = r.y + r.h / 2;
        return (
          <g key={e.id}>
            <circle cx={cx} cy={cy} className="ring" fill="none" stroke="#ef4444" strokeWidth="3" />
            <circle cx={cx} cy={cy} r="7" fill="#ef4444" />
            <text x={cx} y={cy + (sectorOf(e.sectorCode) === "S" ? -16 : 22)} textAnchor="middle" fill="#b91c1c" fontSize="11">{e.ptzCameraPreset ?? "PTZ"}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Reconciliation({ rows }: { rows: any[] }) {
  if (rows.length === 0) return <Empty>No invoice data for today.</Empty>;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {rows.map((r) => {
        const pct = r.billedCount ? Math.min(100, (r.verifiedCount / r.billedCount) * 100) : 0;
        const bad = r.overbilledGuards > 0;
        return (
          <div key={r.vendorName} className={`rounded-xl border p-4 ${bad ? "border-red-300 bg-red-50" : "border-emerald-300 bg-emerald-50"}`}>
            <div className="flex items-center justify-between"><span className="font-medium">{r.vendorName}</span><Badge tone={bad ? "red" : "green"}>{bad ? `${r.variancePercent}% unverified` : "Reconciled"}</Badge></div>
            <div className="mt-2 flex items-end gap-6">
              <div><div className="text-xs text-slate-500">Billed</div><div className="text-3xl font-semibold">{r.billedCount}</div></div>
              <div><div className="text-xs text-slate-500">Verified on post</div><div className="text-3xl font-semibold text-emerald-700">{r.verifiedCount}</div></div>
              <div><div className="text-xs text-slate-500">Overbilled</div><div className={`text-3xl font-semibold ${bad ? "text-red-700" : ""}`}>{r.overbilledGuards}</div></div>
            </div>
            <div className="mt-3 h-2 overflow-hidden rounded bg-slate-200"><div className="h-full bg-emerald-500" style={{ width: `${pct}%` }} /></div>
            <div className="mt-2 text-xs text-slate-500">Daily overbilling exposure: <b className={bad ? "text-red-700" : ""}>{naira(r.overbillingNgn)}</b> at {naira(r.ratePerGuardNgn)} per guard · {r.clockedInCount} clocked in</div>
          </div>
        );
      })}
    </div>
  );
}

function Roster({ guards, onChange }: { guards: any[]; onChange: () => void }) {
  const [filter, setFilter] = useState("ALL");
  const a = useAction();
  const missed = guards.filter((g) => g.currentShift?.status === "MISSED_CHECKIN");
  const list = (filter === "MISSED" ? missed : guards).slice(0, 40);
  const checkIn = (g: any) =>
    a.run(async () => {
      await post("/security/post-checkin", { guardCode: g.guardCode, biometricToken: `bio-${g.guardCode}`, postCode: g.assignedPost.code, method: "NFC", nfcTagId: `NFC-${g.assignedPost.code}` });
      onChange();
      return `${g.guardCode} checked in at ${g.assignedPost.code} via NFC tag + biometric.`;
    });
  return (
    <Card title={`Guard roster (${guards.length} guards, ${missed.length} missed check-in)`} right={
      <div className="flex gap-2">
        <Btn tone={filter === "ALL" ? "blue" : "slate"} onClick={() => setFilter("ALL")}>All</Btn>
        <Btn tone={filter === "MISSED" ? "amber" : "slate"} onClick={() => setFilter("MISSED")}>Missed only</Btn>
      </div>}>
      <Msg m={a.msg} />
      <div className="max-h-80 overflow-auto">
        <table className="w-full">
          <thead><tr><th className={th}>Guard</th><th className={th}>Vendor</th><th className={th}>Post</th><th className={th}>Clock-in</th><th className={th}>Check-ins</th><th className={th}>Status</th><th className={th} /></tr></thead>
          <tbody>
            {list.map((g) => (
              <tr key={g.id} className="border-t border-slate-200">
                <td className={td}>{g.guardCode} <span className="text-xs text-slate-400">{g.fullName}</span></td>
                <td className={`${td} text-xs`}>{g.vendorName}</td><td className={td}>{g.assignedPost?.code ?? "—"}</td>
                <td className={td}>{hhmm(g.currentShift?.clockIn)}</td><td className={td}>{g.currentShift?.checkIns ?? 0}</td>
                <td className={td}>{g.currentShift?.status === "MISSED_CHECKIN" ? <Badge tone="amber">POST UNATTENDED</Badge> : g.currentShift ? <Badge tone="green">VERIFIED</Badge> : <Badge>off shift</Badge>}</td>
                <td className={td}>{g.currentShift?.status === "MISSED_CHECKIN" && g.assignedPost && <Btn tone="green" onClick={() => checkIn(g)}>Check in now</Btn>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export default function SecurityPage() {
  const recon = useData<any[]>("/security/reconciliation", SEC_EVENTS, 30000);
  const guards = useData<any[]>("/security/guards", SEC_EVENTS, 30000);
  const posts = useData<any[]>("/security/posts");
  const events = useData<any[]>("/perimeter/events", FENCE_EVENTS);
  const [tab, setTab] = useState("audit");
  const [sector, setSector] = useState<string>(SECTORS[0]);
  const [sensor, setSensor] = useState<string>(SENSORS[0]);
  const breach = useAction();
  const sweep = useAction();
  const setStatus = useAction();

  const ev = events.data ?? [];
  const active = ev.filter((e) => e.status !== "RESOLVED").length;
  const missed = (guards.data ?? []).filter((g) => g.currentShift?.status === "MISSED_CHECKIN").length;

  return (
    <>
      <PageHeader title="Security & Perimeter" subtitle="Guard attendance against vendor invoices, and instant fence-line breach response." />
      <Tabs tabs={[{ id: "audit", label: "Headcount audit" }, { id: "guards", label: "Guards", badge: missed }, { id: "perimeter", label: "Perimeter", badge: active }]} value={tab} onChange={setTab} />

      {tab === "audit" && <Card title="Vendor headcount and invoice reconciliation"><Reconciliation rows={recon.data ?? []} /></Card>}

      {tab === "guards" && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <Btn tone="slate" busy={sweep.busy} onClick={() => sweep.run(async () => { const t = await demoActions.guardSweep(); guards.reload(); return t; })}>Check for missed check-ins now</Btn>
            <span className="text-xs text-slate-500">The system also checks every minute. A guard with no check-in for 10 minutes is flagged.</span>
          </div>
          <Msg m={sweep.msg} />
          <Roster guards={guards.data ?? []} onChange={() => { guards.reload(); recon.reload(); }} />
        </>
      )}

      {tab === "perimeter" && (
        <div className="grid gap-6 lg:grid-cols-5">
          <Card title="Perimeter map" className="lg:col-span-3" right={<Badge tone={active > 0 ? "red" : "green"}>{active > 0 ? `${active} active` : "secure"}</Badge>}>
            <PerimeterMap events={ev} posts={posts.data ?? []} />
            <DemoOnly>
              <div className="mt-4 grid grid-cols-3 items-end gap-2">
                <Field label="Sector"><select className={inputCls} value={sector} onChange={(e) => setSector(e.target.value)}>{SECTORS.map((s) => <option key={s}>{s}</option>)}</select></Field>
                <Field label="Sensor"><select className={inputCls} value={sensor} onChange={(e) => setSensor(e.target.value)}>{SENSORS.map((s) => <option key={s}>{s}</option>)}</select></Field>
                <Btn tone="red" busy={breach.busy} onClick={() => breach.run(async () => { const r = await post("/perimeter/demo/breach", { sectorCode: sector, sensorType: sensor }); events.reload(); return `Alarm raised. ${r.ptz.camera} sent to ${r.ptz.preset} in ${r.responseMs} ms (target under 10,000).`; })}>Simulate breach</Btn>
              </div>
              <Msg m={breach.msg} />
            </DemoOnly>
          </Card>
          <Card title="Incidents" className="lg:col-span-2">
            {ev.length === 0 ? <Empty>No incidents.</Empty> : (
              <ul className="max-h-[440px] space-y-2 overflow-y-auto pr-1">
                {ev.slice(0, 20).map((e) => (
                  <li key={e.id} className="rounded-lg border border-slate-200 p-3 text-sm">
                    <div className="flex items-center justify-between"><span className="font-medium text-slate-900">{e.sectorCode}</span><Badge tone={e.status === "ACTIVE" ? "red" : e.status === "INVESTIGATING" ? "amber" : "green"}>{e.status.toLowerCase()}</Badge></div>
                    <div className="mt-1 text-xs text-slate-500">{e.sensorType.replace(/_/g, " ").toLowerCase()} · severity {e.severity} · {new Date(e.detectedAt).toLocaleString("en-NG")}</div>
                    {e.status !== "RESOLVED" && (
                      <div className="mt-2 flex gap-2">
                        {e.status === "ACTIVE" && <Btn tone="amber" onClick={() => setStatus.run(async () => { await patch(`/perimeter/events/${e.id}`, { status: "INVESTIGATING" }); events.reload(); })}>Investigate</Btn>}
                        <Btn tone="green" onClick={() => setStatus.run(async () => { await patch(`/perimeter/events/${e.id}`, { status: "RESOLVED" }); events.reload(); })}>Resolve</Btn>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <Msg m={setStatus.msg?.ok === false ? setStatus.msg : null} />
          </Card>
        </div>
      )}
    </>
  );
}
