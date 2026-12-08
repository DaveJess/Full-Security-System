"use client";
import Link from "next/link";
import React from "react";
import { useData } from "@/lib/live";
import { naira } from "@/lib/demo";
import { ROLE_LABEL, canAccess } from "@/lib/perms";
import { useSession } from "@/lib/session";
import { Badge, Card, PageHeader, Stat } from "@/components/ui";

function Tile({ title, href, children }: { title: string; href: string; children: React.ReactNode }) {
  return (
    <Card title={title} right={<Link href={href} className="text-sm font-medium text-sky-700 hover:underline">Open</Link>}>
      <div className="grid grid-cols-2 gap-4">{children}</div>
    </Card>
  );
}

function YardTile() {
  const q = useData<any[]>("/atc/queue?facility=LAGOS", ["atc:queue-updated", "sitrep:updated"], 20000);
  const rows = q.data ?? [];
  const n = (s: string) => rows.filter((t) => t.signalState === s).length;
  return (
    <Tile title="Truck yard (Lagos)" href="/atc-queue">
      <Stat label="Cleared (green)" value={n("GREEN")} tone="green" />
      <Stat label="Held (red)" value={n("RED")} tone={n("RED") > 0 ? "red" : "slate"} sub={`${n("AMBER")} in buffer lane`} />
    </Tile>
  );
}

function WeighTile() {
  const r = useData<any[]>("/weighbridge/records", ["weighbridge:settled"]);
  const rows = (r.data ?? []).filter((x) => x.passSequence === "SECOND_PASS");
  const flagged = rows.filter((x) => x.isFlagged).length;
  return (
    <Tile title="Weighbridge" href="/weighbridge">
      <Stat label="Completed tickets" value={rows.length} />
      <Stat label="Flagged for variance" value={flagged} tone={flagged > 0 ? "amber" : "green"} sub="Over 0.5% of waybill" />
    </Tile>
  );
}

function GateTile() {
  const p = useData<any[]>("/vms/bookings?status=PENDING_APPROVAL", ["vms:approval-requested", "vms:approval-decided"]);
  const o = useData<any[]>("/vms/overstays", ["vms:overstay-list"], 30000);
  return (
    <Tile title="Gate & visitors" href="/vms">
      <Stat label="Awaiting host approval" value={p.data?.length ?? 0} tone={(p.data?.length ?? 0) > 0 ? "amber" : "slate"} />
      <Stat label="Overstaying visitors" value={o.data?.length ?? 0} tone={(o.data?.length ?? 0) > 0 ? "red" : "green"} />
    </Tile>
  );
}

function SecurityTile() {
  const rec = useData<any[]>("/security/reconciliation", ["security:post-checkin"], 30000);
  const ev = useData<any[]>("/perimeter/events?status=ACTIVE", ["perimeter:breach", "perimeter:updated"]);
  const worst = [...(rec.data ?? [])].sort((a, b) => b.overbilledGuards - a.overbilledGuards)[0];
  return (
    <Tile title="Security & perimeter" href="/security">
      <Stat label="Guards verified vs billed" value={worst ? `${worst.verifiedCount}/${worst.billedCount}` : "—"} tone={worst && worst.overbilledGuards > 0 ? "red" : "green"} sub={worst ? `${naira(worst.overbillingNgn)} per day unverified` : undefined} />
      <Stat label="Open fence alerts" value={ev.data?.length ?? 0} tone={(ev.data?.length ?? 0) > 0 ? "red" : "green"} />
    </Tile>
  );
}

export default function Overview() {
  const { user, status } = useSession();
  const role = user?.role;
  const open = !!status?.demoOpen;
  const can = (p: string) => canAccess(role, p, open);
  const alerts = useData<any>("/alerts/summary", ["sitrep:updated", "perimeter:breach", "perimeter:updated"], 30000);
  const stopped = (alerts.data?.production?.departments ?? []).filter((d: any) => d.status === "STOP_WORK");
  const fence = alerts.data?.fence ?? [];
  const first = user?.fullName.split(" ")[0] ?? "there";

  return (
    <>
      <PageHeader title={`Welcome, ${first}`} subtitle={role ? ROLE_LABEL[role] : "Open demo"} />

      <Card title="Needs attention">
        {stopped.length === 0 && fence.length === 0 ? (
          <div className="flex items-center gap-2 text-sm text-slate-600"><Badge tone="green">All clear</Badge> Production is running and the perimeter is quiet.</div>
        ) : (
          <ul className="space-y-2 text-sm">
            {stopped.map((d: any) => <li key={d.id} className="flex items-center gap-2"><Badge tone="red">Stop work</Badge>{d.departmentName}: {String(d.reasonCode).replace(/_/g, " ").toLowerCase()}</li>)}
            {fence.map((e: any) => <li key={e.id} className="flex items-center gap-2"><Badge tone="red">Fence</Badge>{e.sectorCode} ({String(e.sensorType).replace(/_/g, " ").toLowerCase()}), {e.status.toLowerCase()}</li>)}
          </ul>
        )}
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        {can("/atc-queue") && <YardTile />}
        {can("/weighbridge") && <WeighTile />}
        {can("/vms") && <GateTile />}
        {can("/security") && <SecurityTile />}
      </div>
    </>
  );
}
