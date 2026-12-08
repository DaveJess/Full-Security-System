"use client";
import React from "react";
import { post } from "@/lib/api";
import DemoPanel from "@/components/DemoPanel";
import { Btn, Card, Msg, PageHeader, useAction } from "@/components/ui";

export default function DemoLab() {
  const reset = useAction();
  return (
    <>
      <PageHeader title="Demo Lab" subtitle="Simulators for presentations. They drive the same live system a real device would, so no hardware is needed. Visible to the MD and administrators only, and removable in production with ENABLE_DEMO_TOOLS=false." />
      <DemoPanel />
      <Card title="Reset demo data">
        <p className="text-sm text-slate-500">Restores the starting scenario: trucks, visitors, guards and tickets. Takes up to a minute.</p>
        <div className="mt-3">
          <Btn
            tone="slate"
            busy={reset.busy}
            onClick={() => {
              if (!confirm("Reset all demo data?")) return;
              reset.run(async () => {
                const r = await post("/demo/reset");
                return r.summary;
              });
            }}
          >
            Reset demo data
          </Btn>
        </div>
        <Msg m={reset.msg} />
      </Card>
    </>
  );
}
