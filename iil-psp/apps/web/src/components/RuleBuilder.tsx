"use client";
import React, { useEffect, useState } from "react";
import { put } from "@/lib/api";
import { useData } from "@/lib/live";
import { PRODUCTS } from "@/lib/demo";
import { Btn, Card, Field, Msg, inputCls, useAction } from "./ui";

interface Cfg {
  storageModeActive: boolean;
  depotWeight: number;
  contractSupplierWeight: number;
  spotSupplierWeight: number;
  slotGraceMinutes: number;
  autoReorderEnabled: boolean;
  waitTimeWeightPerMin: number;
  stagingReadyBonus: number;
}

function Slider({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (n: number) => void }) {
  return (
    <Field label={`${label}: ${value}`}>
      <input type="range" min={0} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-sky-500" />
    </Field>
  );
}

export default function RuleBuilder() {
  const cfg = useData<Cfg>("/atc/config", ["atc:config-updated"]);
  const bays = useData<any[]>("/atc/bays", ["atc:config-updated"]);
  const [form, setForm] = useState<Cfg | null>(null);
  const [capDraft, setCapDraft] = useState<Record<string, number>>({});
  const save = useAction();
  const saveBay = useAction();

  useEffect(() => {
    if (cfg.data && !form) setForm(cfg.data);
  }, [cfg.data, form]);

  if (!form) return <Card title="MD Operations Algorithm">Loading…</Card>;
  const set = <K extends keyof Cfg>(k: K, v: Cfg[K]) => setForm({ ...form, [k]: v });
  const lagosBays = (bays.data ?? []).filter((b) => b.facility.code === "LAGOS");

  return (
    <Card title="MD Operations Algorithm Builder" right={<span className="text-xs text-slate-400">Changes apply live. No code deployment.</span>}>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.storageModeActive} onChange={(e) => set("storageModeActive", e.target.checked)} className="h-4 w-4 accent-sky-500" />
            <span>
              <b>Seasonal storage mode</b> (e.g. Nov–Feb): use the tier weights below
            </span>
          </label>
          <p className="text-xs text-slate-400">When OFF, all supplier tiers score equally and trucks are ordered by readiness and waiting time.</p>
          <Slider label="Internal depot weight" value={form.depotWeight} max={100} onChange={(n) => set("depotWeight", n)} />
          <Slider label="Contract supplier weight" value={form.contractSupplierWeight} max={100} onChange={(n) => set("contractSupplierWeight", n)} />
          <Slider label="Spot supplier weight" value={form.spotSupplierWeight} max={100} onChange={(n) => set("spotSupplierWeight", n)} />
          <div className="grid grid-cols-3 gap-2">
            <Field label="Slot grace (min)">
              <input type="number" className={inputCls} min={0} max={240} value={form.slotGraceMinutes} onChange={(e) => set("slotGraceMinutes", Number(e.target.value))} />
            </Field>
            <Field label="Wait weight / min">
              <input type="number" step="0.1" className={inputCls} value={form.waitTimeWeightPerMin} onChange={(e) => set("waitTimeWeightPerMin", Number(e.target.value))} />
            </Field>
            <Field label="Staging-ready bonus">
              <input type="number" className={inputCls} value={form.stagingReadyBonus} onChange={(e) => set("stagingReadyBonus", Number(e.target.value))} />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.autoReorderEnabled} onChange={(e) => set("autoReorderEnabled", e.target.checked)} className="h-4 w-4 accent-sky-500" />
            <span>
              <b>Auto-reorder</b>: promote ready trucks ahead of delayed slot holders (turn OFF for strict FIFO)
            </span>
          </label>
          <Btn
            busy={save.busy}
            onClick={() =>
              save.run(async () => {
                await put("/atc/config", { ...form, updatedBy: "md-console" });
                return "Algorithm saved. The queue was re-evaluated instantly.";
              })
            }
          >
            Save algorithm
          </Btn>
          <Msg m={save.msg} />
        </div>
        <div>
          <div className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">Lagos bay capacity (max trucks inside, per product)</div>
          <div className="space-y-2">
            {PRODUCTS.map((p) => {
              const row = lagosBays.find((b) => b.productType === p);
              const val = capDraft[p] ?? row?.maxConcurrent ?? 3;
              return (
                <div key={p} className="flex items-center gap-2">
                  <span className="w-32 text-sm text-slate-700">{p.replace(/_/g, " ")}</span>
                  <input type="number" min={0} max={100} className={`${inputCls} w-20`} value={val} onChange={(e) => setCapDraft({ ...capDraft, [p]: Number(e.target.value) })} />
                  <Btn
                    tone="slate"
                    busy={saveBay.busy}
                    onClick={() =>
                      saveBay.run(async () => {
                        await put("/atc/bays", { facilityCode: "LAGOS", productType: p, maxConcurrent: val });
                        return `${p} capacity set to ${val}.`;
                      })
                    }
                  >
                    Set
                  </Btn>
                </div>
              );
            })}
          </div>
          <Msg m={saveBay.msg} />
        </div>
      </div>
    </Card>
  );
}
