"use client";
import React, { useState } from "react";
import { post } from "@/lib/api";
import { useData } from "@/lib/live";
import { FACILITIES, PRODUCTS, TIERS, demoActions, hhmm, minsAgo } from "@/lib/demo";
import { Badge, Btn, Card, Empty, Field, Msg, inputCls, signalTone, useAction, type Tone, PageHeader, Tabs } from "@/components/ui";
import DemoOnly from "@/components/DemoOnly";

const EVENTS = ["atc:queue-updated", "atc:config-updated", "atc:diversion", "sitrep:updated", "weighbridge:settled"];
const LANE: Record<string, { title: string; sub: string; border: string }> = {
  GREEN: { title: "GREEN: cleared to enter gate", sub: "Mount the weighbridge", border: "border-emerald-300" },
  AMBER: { title: "AMBER: gate buffer lane", sub: "Next in line", border: "border-amber-300" },
  RED: { title: "RED: hold at staging / off-site", sub: "Okiiri staging yard", border: "border-red-300" },
};
const tierTone = (t: string): Tone => (t === "SPOT_SUPPLIER" ? "amber" : t === "CONTRACT_SUPPLIER" ? "blue" : "slate");

function TruckCard({ t, onChange }: { t: any; onChange: () => void }) {
  const a = useAction();
  const arrived = !!t.checkInAtStagingTime;
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3 text-sm">
      <div className="flex items-center justify-between">
        <span className="font-mono text-base font-semibold">{t.plateNumber}</span>
        <span className="text-xs text-slate-400">score {Math.round(t.priorityScore)}</span>
      </div>
      <div className="mt-1 text-xs text-slate-500">{t.driverName} · {t.consignment.supplierName}</div>
      <div className="mt-2 flex flex-wrap gap-1">
        <Badge tone={tierTone(t.supplierTier)}>{t.supplierTier.replace(/_/g, " ")}</Badge>
        <Badge>{t.productType.replace(/_/g, " ")}</Badge>
        {t.isDelayedReordered && <Badge tone="amber">DELAYED, keeps priority</Badge>}
        {t.status === "ON_WEIGHBRIDGE" && <Badge tone="blue">ON WEIGHBRIDGE</Badge>}
      </div>
      <div className="mt-2 text-xs text-slate-500">
        {arrived ? `At staging since ${hhmm(t.checkInAtStagingTime)} (${minsAgo(t.checkInAtStagingTime)} min)` : `Slot ${hhmm(t.scheduledSlotTime)}${t.etaMinutes != null ? ` · ETA ${t.etaMinutes} min` : ""} · not arrived`}
      </div>
      <div className="mt-2 flex gap-2">
        {!arrived && <Btn tone="green" busy={a.busy} onClick={() => a.run(async () => { await post(`/atc/trucks/${t.id}/check-in`); onChange(); })}>Check in at staging</Btn>}
        {(t.signalState === "GREEN" || t.status === "ON_WEIGHBRIDGE") && <Btn tone="slate" busy={a.busy} onClick={() => a.run(async () => { await post(`/atc/trucks/${t.id}/complete`); onChange(); })}>Mark complete</Btn>}
      </div>
      <Msg m={a.msg?.ok === false ? a.msg : null} />
    </div>
  );
}

function RegisterConsignment({ facility, onDone }: { facility: string; onDone: () => void }) {
  const [f, setF] = useState({ supplier: "Demo Supplier Ltd", tier: "CONTRACT_SUPPLIER", product: "OIL", trucks: 2, kgPerTruck: 30000, inMin: 20 });
  const a = useAction();
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  return (
    <Card title="Register consignment & book slots">
      <div className="grid grid-cols-2 gap-2">
        <Field label="Supplier"><input className={inputCls} value={f.supplier} onChange={(e) => set("supplier", e.target.value)} /></Field>
        <Field label="Tier"><select className={inputCls} value={f.tier} onChange={(e) => set("tier", e.target.value)}>{TIERS.map((t) => <option key={t}>{t}</option>)}</select></Field>
        <Field label="Product"><select className={inputCls} value={f.product} onChange={(e) => set("product", e.target.value)}>{PRODUCTS.map((p) => <option key={p}>{p}</option>)}</select></Field>
        <Field label="Trucks"><input type="number" min={1} max={20} className={inputCls} value={f.trucks} onChange={(e) => set("trucks", Number(e.target.value))} /></Field>
        <Field label="Declared kg per truck"><input type="number" className={inputCls} value={f.kgPerTruck} onChange={(e) => set("kgPerTruck", Number(e.target.value))} /></Field>
        <Field label="First slot in (minutes)"><input type="number" className={inputCls} value={f.inMin} onChange={(e) => set("inMin", Number(e.target.value))} /></Field>
      </div>
      <div className="mt-3">
        <Btn
          busy={a.busy}
          onClick={() =>
            a.run(async () => {
              const tag = Math.random().toString(36).slice(2, 6).toUpperCase();
              const trucks = Array.from({ length: f.trucks }, (_, i) => ({
                plateNumber: `REG-${tag}-${i + 1}`, driverName: `Driver ${i + 1}`, driverPhone: "08030000000",
                scheduledSlotTime: new Date(Date.now() + (f.inMin + i * 15) * 60000).toISOString(),
              }));
              await post("/atc/consignments", { reference: `CON-${tag}`, supplierName: f.supplier, supplierTier: f.tier, productType: f.product, declaredKg: f.kgPerTruck * f.trucks, facilityCode: facility, trucks });
              onDone();
              return `Consignment CON-${tag} registered with ${f.trucks} slot(s). Trucks stay RED until they check in at staging.`;
            })
          }
        >
          Register
        </Btn>
        <Msg m={a.msg} />
      </div>
    </Card>
  );
}

function Diversion({ onDone }: { onDone: () => void }) {
  const cons = useData<any[]>("/atc/consignments", EVENTS);
  const [id, setId] = useState("");
  const [split, setSplit] = useState<Record<string, number>>({ LAGOS: 0, IBADAN1: 0, IBADAN2: 0 });
  const [notices, setNotices] = useState<any[]>([]);
  const a = useAction();
  const divertible = (c: any) => (c.trucks ?? []).filter((t: any) => ["SCHEDULED", "DELAYED_EN_ROUTE", "AT_STAGING"].includes(t.status)).length;
  const chosen = (cons.data ?? []).find((c) => c.id === id);
  const total = Object.values(split).reduce((s, n) => s + n, 0);
  const avail = chosen ? divertible(chosen) : 0;
  return (
    <Card title="Multi-depot consignment split / diversion">
      <Field label="Consignment">
        <select className={inputCls} value={id} onChange={(e) => { setId(e.target.value); setNotices([]); }}>
          <option value="">Select…</option>
          {(cons.data ?? []).filter((c) => divertible(c) > 0).map((c) => <option key={c.id} value={c.id}>{c.reference} · {c.supplierName} · {divertible(c)} divertible</option>)}
        </select>
      </Field>
      <div className="mt-2 grid grid-cols-3 gap-2">
        {FACILITIES.map((f) => (
          <Field key={f} label={`${f} trucks`}><input type="number" min={0} className={inputCls} value={split[f]} onChange={(e) => setSplit({ ...split, [f]: Number(e.target.value) })} /></Field>
        ))}
      </div>
      <p className="mt-1 text-xs text-slate-400">Allocated {total} of {avail} divertible trucks. Try SEED-CON-PKC: 1 truck to Ibadan 1, 2 to Lagos.</p>
      <div className="mt-2">
        <Btn
          tone="amber" disabled={!chosen || total !== avail} busy={a.busy}
          onClick={() => a.run(async () => {
            const r = await post(`/atc/consignments/${id}/divert`, { splits: FACILITIES.filter((f) => split[f]! > 0).map((f) => ({ facilityCode: f, truckCount: split[f] })) });
            setNotices(r.notices); onDone();
            return `${r.diverted} truck(s) re-routed. Driver notices dispatched.`;
          })}
        >
          Divert consignment
        </Btn>
      </div>
      <Msg m={a.msg} />
      {notices.length > 0 && <ul className="mt-2 space-y-1 text-xs text-slate-700">{notices.map((n, i) => <li key={i} className="rounded border border-slate-200 px-2 py-1">SMS to {n.phone}: {n.message}</li>)}</ul>}
    </Card>
  );
}

export default function AtcPage() {
  const [facility, setFacility] = useState("LAGOS");
  const [tab, setTab] = useState("board");
  const queue = useData<any[]>(`/atc/queue?facility=${facility}`, EVENTS, 15000);
  const demo = useAction();
  const q = queue.data ?? [];

  return (
    <>
      <PageHeader title="Truck Yard" subtitle="Trucks are cleared by priority, bay capacity and factory status. A delayed slot-holder is bypassed, then goes first on arrival.">
        <select className={`${inputCls} w-36`} value={facility} onChange={(e) => setFacility(e.target.value)}>{FACILITIES.map((f) => <option key={f}>{f}</option>)}</select>
      </PageHeader>
      <Tabs tabs={[{ id: "board", label: "Live board", badge: q.length }, { id: "manage", label: "Register & divert" }]} value={tab} onChange={setTab} />

      {tab === "board" && (
        <>
          <DemoOnly>
            <Card title="Demo: delayed slot-holder (Lagos grains)">
              <div className="flex flex-wrap gap-2">
                <Btn tone="amber" busy={demo.busy} onClick={() => demo.run(demoActions.delayedTruck)}>1. Simulate delayed truck</Btn>
                <Btn busy={demo.busy} onClick={() => demo.run(demoActions.delayedArrives)}>2. Delayed truck arrives</Btn>
                <Btn tone="green" busy={demo.busy} onClick={() => demo.run(demoActions.freeBay)}>3. Free the bay</Btn>
              </div>
              <Msg m={demo.msg} />
            </Card>
          </DemoOnly>
          <div className="grid gap-4 lg:grid-cols-3">
            {(["GREEN", "AMBER", "RED"] as const).map((s) => {
              const list = q.filter((t) => t.signalState === s);
              return (
                <section key={s} className={`rounded-xl border ${LANE[s]!.border} bg-white p-3 shadow-sm`}>
                  <header className="mb-3 flex items-center justify-between">
                    <div><div className="text-sm font-semibold text-slate-900">{LANE[s]!.title}</div><div className="text-xs text-slate-500">{LANE[s]!.sub}</div></div>
                    <Badge tone={signalTone(s)}>{list.length}</Badge>
                  </header>
                  <div className="space-y-2">{list.length === 0 ? <Empty>No trucks</Empty> : list.map((t) => <TruckCard key={t.id} t={t} onChange={queue.reload} />)}</div>
                </section>
              );
            })}
          </div>
        </>
      )}

      {tab === "manage" && (
        <div className="grid gap-6 lg:grid-cols-2">
          <RegisterConsignment facility={facility} onDone={queue.reload} />
          <Diversion onDone={queue.reload} />
        </div>
      )}
    </>
  );
}
