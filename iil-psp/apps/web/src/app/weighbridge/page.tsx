"use client";
import React, { useRef, useState } from "react";
import { post, put } from "@/lib/api";
import { useData, useLive } from "@/lib/live";
import { PRODUCTS, hhmm, kg } from "@/lib/demo";
import { Badge, Btn, Card, Empty, Field, Msg, inputCls, td, th, useAction, PageHeader, Tabs } from "@/components/ui";
import DemoOnly from "@/components/DemoOnly";
import { useSession } from "@/lib/session";

const WB_EVENTS = ["weighbridge:reading", "weighbridge:settled", "weighbridge:override-alert", "weighbridge:variance-alert"];
const REASONS = ["CONVEYOR_BREAKDOWN", "STORAGE_FULL", "POWER_UTILITY_ISSUE", "SCHEDULED_MAINTENANCE"] as const;

type Display = { kg: number; state: "IDLE" | "STABILIZING" | "LOCKED"; plate?: string; pass?: string };

function ScaleMonitor() {
  const [d, setD] = useState<Display>({ kg: 0, state: "IDLE" });
  const animating = useRef(false);
  const a = useAction();

  useLive(["weighbridge:reading"], (_e, p) => {
    if (animating.current) return;
    setD({ kg: p.weightKg, state: "LOCKED", plate: p.plate, pass: p.passType });
  });

  const ramp = (target: number) =>
    new Promise<void>((resolve) => {
      let step = 0;
      const total = 26;
      const t = setInterval(() => {
        step++;
        const p = Math.min(1, step / total);
        const wobble = (1 - p) * 0.12 * target * (Math.random() * 2 - 1);
        setD((x) => ({ ...x, kg: Math.max(0, target * p + wobble), state: "STABILIZING" }));
        if (step >= total) {
          clearInterval(t);
          resolve();
        }
      }, 100);
    });

  const simulate = () =>
    a.run(async () => {
      animating.current = true;
      try {
        const r = await post("/weighbridge/demo/scale-lock", { facilityCode: "LAGOS" });
        await ramp(r.weightKg);
        setD({ kg: r.weightKg, state: "LOCKED", pass: r.passType });
        return r.netWeightKg != null
          ? `Second pass locked. Net ${kg(r.netWeightKg)}, variance ${r.variancePercent?.toFixed(2)}%${r.isFlagged ? " (FLAGGED)" : ""}. Ticket ${r.ticketNumber}.`
          : `${r.passType} pass locked at ${kg(r.weightKg)} (ticket ${r.ticketNumber}). Press again for the second pass.`;
      } finally {
        animating.current = false;
      }
    });

  const tone = d.state === "LOCKED" ? "text-emerald-400" : d.state === "STABILIZING" ? "text-amber-400" : "text-slate-500";
  return (
    <Card title="Live scale monitor" right={<Badge tone="green">NO MANUAL ENTRY · HMAC-SIGNED</Badge>}>
      <div className="rounded-xl border border-slate-200 bg-black px-6 py-5 text-center">
        <div className={`font-mono text-6xl font-bold tabular-nums ${tone}`}>{Math.round(d.kg).toLocaleString("en-NG")}<span className="ml-2 text-2xl">kg</span></div>
        <div className="mt-2 text-sm text-slate-300">
          {d.state === "IDLE" && "Scale empty. Waiting for a GREEN-cleared truck."}
          {d.state === "STABILIZING" && "Vehicle detected. Waiting for stability (±5 kg for 5 s)…"}
          {d.state === "LOCKED" && `LOCKED ${d.pass ?? ""} ${d.plate ? `· ${d.plate}` : ""}. Reading signed and sent with camera snapshot.`}
        </div>
      </div>
      <DemoOnly>
        <div className="mt-3 flex items-center gap-3">
          <Btn busy={a.busy} onClick={simulate}>Simulate scale lock</Btn>
          <span className="text-xs text-slate-400">Needs a GREEN truck at Lagos. Press twice for gross, then tare.</span>
        </div>
        <Msg m={a.msg} />
      </DemoOnly>
    </Card>
  );
}

function DeptCard({ dept, onDone, canEdit }: { dept: any; onDone: () => void; canEdit: boolean }) {
  const [reason, setReason] = useState<string>(REASONS[0]);
  const [hours, setHours] = useState(2);
  const [products, setProducts] = useState<string[]>([]);
  const a = useAction();
  const stopped = dept.status === "STOP_WORK";
  const toggle = (p: string) => setProducts(products.includes(p) ? products.filter((x) => x !== p) : [...products, p]);

  return (
    <div className={`rounded-xl border p-3 ${stopped ? "border-red-300 bg-red-50" : "border-slate-200 bg-slate-50"}`}>
      <div className="flex items-center justify-between">
        <div className="font-medium">{dept.departmentName}</div>
        <Badge tone={stopped ? "red" : "green"}>{stopped ? "STOP WORK" : "OPERATIONAL"}</Badge>
      </div>
      {!canEdit ? (<p className="mt-2 text-xs text-slate-400">View only for your role.</p>) : stopped ? (
        <>
          <p className="mt-1 text-xs text-red-800">{String(dept.reasonCode).replace(/_/g, " ")} · resume ~{hhmm(dept.estimatedResumeAt)} · by {dept.updatedBy}</p>
          <div className="mt-2"><Btn tone="green" busy={a.busy} onClick={() => a.run(async () => { const r = await put("/sitrep", { departmentName: dept.departmentName, status: "OPERATIONAL", updatedBy: "supervisor" }); onDone(); return `Work resumed. Broadcast in ${r.propagationMs} ms.`; })}>RESUME WORK</Btn></div>
        </>
      ) : (
        <div className="mt-2 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <Field label="Reason (required)"><select className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)}>{REASONS.map((r) => <option key={r} value={r}>{r.replace(/_/g, " ")}</option>)}</select></Field>
            <Field label="Estimated hours to resume"><input type="number" min={0.5} step={0.5} className={inputCls} value={hours} onChange={(e) => setHours(Number(e.target.value))} /></Field>
          </div>
          <div className="flex flex-wrap gap-1">
            {PRODUCTS.map((p) => (
              <button key={p} type="button" onClick={() => toggle(p)} className={`rounded border px-1.5 py-0.5 text-xs ${products.includes(p) ? "border-sky-500 bg-sky-100 text-sky-800" : "border-slate-300 text-slate-500"}`}>{p.replace(/_/g, " ")}</button>
            ))}
          </div>
          <p className="text-xs text-slate-400">{products.length === 0 ? "No product selected: all product lines are held." : `Only ${products.join(", ")} lines are held.`}</p>
          <Btn tone="red" busy={a.busy} onClick={() => a.run(async () => { const r = await put("/sitrep", { departmentName: dept.departmentName, status: "STOP_WORK", reasonCode: reason, estimatedResumeAt: new Date(Date.now() + hours * 3600000).toISOString(), updatedBy: "supervisor", facilityCode: "LAGOS", affectedProducts: products }); onDone(); return `STOP WORK broadcast in ${r.propagationMs} ms. ${r.gateSignalsChanged} gate signal(s) changed.`; })}>STOP WORK</Btn>
        </div>
      )}
      <Msg m={a.msg} />
    </div>
  );
}

export default function WeighbridgePage() {
  const { user, status } = useSession();
  const records = useData<any[]>("/weighbridge/records", WB_EVENTS);
  const overrides = useData<any[]>("/weighbridge/overrides", WB_EVENTS);
  const sitrep = useData<any>("/sitrep", ["sitrep:updated"]);
  const canEdit = user ? ["MD", "PRODUCTION_SUPERVISOR", "ADMIN"].includes(user.role) : !!status?.demoOpen;
  const [tab, setTab] = useState(user?.role === "PRODUCTION_SUPERVISOR" ? "factory" : "tickets");
  const recs = records.data ?? [];
  const flagged = recs.filter((r) => r.isFlagged && r.passSequence === "SECOND_PASS").length;
  const stopped = (sitrep.data?.departments ?? []).filter((d: any) => d.status === "STOP_WORK").length;

  return (
    <>
      <PageHeader title="Weighbridge & Factory" subtitle="Weights come only from the load cell, are signed at the edge, and cannot be typed in. Floor stoppages reach the gate in seconds." />
      <Tabs tabs={[{ id: "tickets", label: "Scale & tickets", badge: flagged }, { id: "factory", label: "Factory status", badge: stopped }]} value={tab} onChange={setTab} />

      {tab === "tickets" && (
        <>
          <ScaleMonitor />
          <Card title="Weighbridge tickets" right={flagged > 0 ? <Badge tone="amber">{flagged} flagged</Badge> : <Badge tone="green">none flagged</Badge>}>
            {recs.length === 0 ? <Empty>No tickets yet.</Empty> : (
              <div className="max-h-96 overflow-auto">
                <table className="w-full">
                  <thead><tr><th className={th}>Ticket</th><th className={th}>Truck</th><th className={th}>Pass</th><th className={th}>Weight</th><th className={th}>Net</th><th className={th}>Declared</th><th className={th}>Variance</th><th className={th}>Status</th></tr></thead>
                  <tbody>
                    {recs.slice(0, 60).map((r) => (
                      <tr key={r.id} className={`border-t border-slate-200 ${r.isFlagged && r.passSequence === "SECOND_PASS" ? "bg-red-50" : ""}`}>
                        <td className={`${td} font-mono`}>{r.ticketNumber}</td><td className={td}>{r.truck.plateNumber}</td>
                        <td className={td}>{r.passType.toLowerCase()}</td><td className={td}>{kg(r.weightKg)}</td>
                        <td className={td}>{kg(r.netWeightKg)}</td><td className={td}>{kg(r.waybillDeclaredKg)}</td>
                        <td className={td}>{r.variancePercent != null ? `${r.variancePercent.toFixed(2)}%` : "—"}</td>
                        <td className={td}>{r.passSequence === "SECOND_PASS" ? (r.isFlagged ? <Badge tone="red">variance alert</Badge> : <Badge tone="green">ok</Badge>) : <Badge>first pass</Badge>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          <Card title={`Manual override audit trail (${overrides.data?.length ?? 0})`}>
            <p className="mb-3 text-xs text-slate-500">Overrides need a signed-in supervisor, are permanently logged, and raise an executive alert.</p>
            {(overrides.data ?? []).length === 0 ? <Empty>No manual overrides. The target is zero.</Empty> : (
              <table className="w-full">
                <thead><tr><th className={th}>When</th><th className={th}>Supervisor</th><th className={th}>From</th><th className={th}>To</th><th className={th}>Reason</th></tr></thead>
                <tbody>{(overrides.data ?? []).map((o) => <tr key={o.id} className="border-t border-slate-200"><td className={td}>{hhmm(o.createdAt)}</td><td className={td}>{o.supervisorId}</td><td className={td}>{kg(o.originalWeightKg)}</td><td className={td}>{kg(o.newWeightKg)}</td><td className={td}>{o.reason}</td></tr>)}</tbody>
              </table>
            )}
          </Card>
        </>
      )}

      {tab === "factory" && (
        <Card title="Factory floor status" right={<Badge tone={stopped > 0 ? "red" : "green"}>{stopped > 0 ? `${stopped} stopped` : "all running"}</Badge>}>
          <div className="grid gap-4 md:grid-cols-2">{(sitrep.data?.departments ?? []).map((d: any) => <DeptCard key={d.id} dept={d} onDone={sitrep.reload} canEdit={canEdit} />)}</div>
        </Card>
      )}
    </>
  );
}
