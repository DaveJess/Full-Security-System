"use client";
import React from "react";
import { demoActions } from "@/lib/demo";
import { Btn, Card, Msg, useAction, type Tone } from "./ui";

interface Item {
  label: string;
  tone: Tone;
  run: () => Promise<string>;
}

const GROUPS: { title: string; items: Item[] }[] = [
  {
    title: "Yard ATC: MD timing & proximity reordering",
    items: [
      { label: "1. Simulate Delayed Truck Arrival", tone: "amber", run: demoActions.delayedTruck },
      { label: "2. Delayed truck arrives", tone: "blue", run: demoActions.delayedArrives },
      { label: "3. Free the bay", tone: "green", run: demoActions.freeBay },
    ],
  },
  {
    title: "Gate VMS: biometrics",
    items: [{ label: "Scan Repeat Contractor Face", tone: "blue", run: demoActions.scanRepeatFace }],
  },
  {
    title: "Weighbridge: tamper-proof scale",
    items: [{ label: "Simulate Weighbridge Truck Scale Lock", tone: "blue", run: demoActions.scaleLock }],
  },
  {
    title: "Factory floor SITREP",
    items: [
      { label: "Trigger STOP WORK (Conveyor)", tone: "red", run: demoActions.stopWork },
      { label: "Resume Work", tone: "green", run: demoActions.resumeWork },
    ],
  },
  {
    title: "Security & perimeter",
    items: [
      { label: "Trigger Fence-Tripping Breach", tone: "red", run: () => demoActions.breach() },
      { label: "Run Guard Missed Check-in Sweep", tone: "amber", run: demoActions.guardSweep },
    ],
  },
];

function Group({ title, items }: { title: string; items: Item[] }) {
  const { busy, msg, run } = useAction();
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
      <div className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-500">{title}</div>
      <div className="flex flex-wrap gap-2">
        {items.map((i) => (
          <Btn key={i.label} tone={i.tone} busy={busy} onClick={() => run(i.run)}>
            {i.label}
          </Btn>
        ))}
      </div>
      <Msg m={msg} />
    </div>
  );
}

export default function DemoPanel() {
  return (
    <Card title="Demo Simulation Controls" right={<span className="text-xs text-slate-400">No hardware needed. Everything below runs against the live API.</span>}>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {GROUPS.map((g) => (
          <Group key={g.title} {...g} />
        ))}
      </div>
    </Card>
  );
}
