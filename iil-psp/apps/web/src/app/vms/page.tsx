"use client";
import React, { useEffect, useRef, useState } from "react";
import { post } from "@/lib/api";
import { useData } from "@/lib/live";
import { DEMO_CONTRACTORS, ZONES, demoActions, hhmm } from "@/lib/demo";
import { Badge, Btn, Card, Empty, Field, Msg, inputCls, td, th, useAction, type Tone, PageHeader, Tabs } from "@/components/ui";
import DemoOnly from "@/components/DemoOnly";

const EVENTS = ["vms:checked-in", "vms:approval-requested", "vms:approval-decided", "vms:gate-denied", "vms:overstay-list", "vms:zone-violation", "vms:checkpoint-denied"];
const FACES = [...DEMO_CONTRACTORS.map((c) => ({ key: c.key, label: c.name })), { key: "stranger", label: "Unknown person (should be denied)" }];

/** Webcam preview + still capture. Falls back gracefully when no camera is available. */
function Webcam({ onCapture }: { onCapture: (dataUrl: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [on, setOn] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const start = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 480, height: 360 } });
      if (video.current) video.current.srcObject = stream;
      setOn(true);
      setErr(null);
    } catch (e: any) {
      setErr(e.message ?? "Camera unavailable");
    }
  };
  const stop = () => {
    (video.current?.srcObject as MediaStream | null)?.getTracks().forEach((t) => t.stop());
    setOn(false);
  };
  useEffect(() => stop, []);

  const capture = () => {
    const v = video.current;
    if (!v) return;
    const c = document.createElement("canvas");
    c.width = 320;
    c.height = 240;
    c.getContext("2d")?.drawImage(v, 0, 0, 320, 240);
    onCapture(c.toDataURL("image/jpeg", 0.7));
  };

  return (
    <div className="space-y-2">
      <video ref={video} autoPlay muted playsInline className="aspect-[4/3] w-full rounded-lg border border-slate-300 bg-black" />
      <div className="flex gap-2">
        {!on ? <Btn tone="slate" onClick={start}>Start camera</Btn> : <Btn tone="slate" onClick={stop}>Stop</Btn>}
        <Btn tone="blue" disabled={!on} onClick={capture}>Capture face</Btn>
      </div>
      {err && <p className="text-xs text-amber-700">Camera: {err}. Use a demo face instead.</p>}
    </div>
  );
}

function GateKiosk({ approved }: { approved: any[] }) {
  const [ref, setRef] = useState("");
  const [nin, setNin] = useState("");
  const [mode, setMode] = useState<"demo" | "webcam">("demo");
  const [face, setFace] = useState("emeka");
  const [shot, setShot] = useState<string | null>(null);
  const [result, setResult] = useState<any>(null);
  const a = useAction();

  const pick = (r: string) => {
    setRef(r);
    const c = DEMO_CONTRACTORS.find((x) => x.ref === r);
    if (c) {
      setNin(c.nin);
      setFace(c.key);
    }
  };

  const verify = () =>
    a.run(async () => {
      const img = mode === "demo" ? `demo:${face}` : shot;
      if (!img) throw new Error("Capture a face first, or switch to a demo face.");
      const r = await post("/vms/gate/verify", { bookingRef: ref, nin, liveImageBase64: img, zoneCode: "LAGOS-GATE" });
      setResult(r);
      return r.cleared ? `Cleared via ${r.via}` : `Denied: ${r.reason}`;
    });

  const fast = result?.latencyMs != null && result.latencyMs < 2000;
  return (
    <Card title="Gate Kiosk: live verification">
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-3">
          <Field label="Approved booking">
            <select className={inputCls} value={ref} onChange={(e) => pick(e.target.value)}>
              <option value="">Select a booking…</option>
              {approved.map((b) => (
                <option key={b.bookingRef} value={b.bookingRef}>
                  {b.bookingRef} · {b.visitor.fullName}
                </option>
              ))}
            </select>
          </Field>
          <Field label="National Identification Number (NIN)">
            <input className={inputCls} value={nin} onChange={(e) => setNin(e.target.value)} placeholder="11 digits" />
          </Field>
          <div className="flex gap-2 text-sm">
            <Btn tone={mode === "demo" ? "blue" : "slate"} onClick={() => setMode("demo")}>Demo face</Btn>
            <Btn tone={mode === "webcam" ? "blue" : "slate"} onClick={() => setMode("webcam")}>Webcam</Btn>
          </div>
          {mode === "demo" ? (
            <Field label="Simulated face">
              <select className={inputCls} value={face} onChange={(e) => setFace(e.target.value)}>
                {FACES.map((f) => (
                  <option key={f.key} value={f.key}>{f.label}</option>
                ))}
              </select>
            </Field>
          ) : (
            <>
              <Webcam onCapture={setShot} />
              <p className="text-xs text-slate-400">{shot ? "Face captured." : "No capture yet."} Demo mode note: the stand-in face engine only recognises repeat visitors from the demo faces; real webcam frames enroll on the first visit only.</p>
            </>
          )}
          <Btn tone="green" busy={a.busy} disabled={!ref || nin.length !== 11} onClick={verify}>Verify at gate</Btn>
          <Msg m={a.msg} />
        </div>
        <div>
          {result ? (
            <div className={`rounded-xl border p-4 ${result.cleared ? "border-emerald-300 bg-emerald-50" : "border-red-300 bg-red-50"}`}>
              <div className={`text-2xl font-bold ${result.cleared ? "text-emerald-700" : "text-red-700"}`}>{result.cleared ? "ACCESS GRANTED" : "ACCESS DENIED"}</div>
              {result.cleared ? (
                <dl className="mt-3 space-y-1 text-sm">
                  <div className="flex justify-between"><dt className="text-slate-500">Method</dt><dd>{result.via === "MATCH_LOCAL" ? "Local biometric cache (no NIMC fee)" : "First visit: NIMC NIN + face match"}</dd></div>
                  <div className="flex justify-between"><dt className="text-slate-500">Similarity</dt><dd>{(result.similarity * 100).toFixed(1)}%</dd></div>
                  <div className="flex justify-between"><dt className="text-slate-500">Clearance time</dt><dd className={fast ? "text-emerald-700" : "text-amber-700"}>{result.latencyMs} ms {fast ? "(under 2 s target)" : ""}</dd></div>
                  <div className="flex justify-between"><dt className="text-slate-500">Pass valid until</dt><dd>{hhmm(result.passExpiresAt)}</dd></div>
                  <div className="flex justify-between"><dt className="text-slate-500">Allowed zones</dt><dd>{result.allowedZones?.length ? result.allowedZones.join(", ") : "Gate area only"}</dd></div>
                </dl>
              ) : (
                <p className="mt-2 text-sm text-red-800">Reason: {String(result.reason).replace(/_/g, " ")}{result.similarity != null ? ` (match ${(result.similarity * 100).toFixed(1)}%)` : ""}</p>
              )}
            </div>
          ) : (
            <Empty>The verification result appears here.</Empty>
          )}
        </div>
      </div>
    </Card>
  );
}

function Registration({ onDone }: { onDone: () => void }) {
  const [f, setF] = useState({ fullName: "", phone: "", nin: "", company: "", hostName: "Mrs Bello", purpose: "Site visit", offset: 0, walkIn: false, wh: true, prod: false });
  const a = useAction();
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  return (
    <Card title="Pre-registration / walk-in request">
      <div className="grid grid-cols-2 gap-2">
        <Field label="Full name"><input className={inputCls} value={f.fullName} onChange={(e) => set("fullName", e.target.value)} /></Field>
        <Field label="Phone"><input className={inputCls} value={f.phone} onChange={(e) => set("phone", e.target.value)} /></Field>
        <Field label="NIN (11 digits)"><input className={inputCls} value={f.nin} onChange={(e) => set("nin", e.target.value)} /></Field>
        <Field label="Company"><input className={inputCls} value={f.company} onChange={(e) => set("company", e.target.value)} /></Field>
        <Field label="Host"><input className={inputCls} value={f.hostName} onChange={(e) => set("hostName", e.target.value)} /></Field>
        <Field label="Purpose"><input className={inputCls} value={f.purpose} onChange={(e) => set("purpose", e.target.value)} /></Field>
        <Field label="Slot (minutes from now)"><input type="number" className={inputCls} value={f.offset} onChange={(e) => set("offset", Number(e.target.value))} /></Field>
        <div className="flex flex-col justify-end gap-1 text-sm">
          <label><input type="checkbox" className="mr-2" checked={f.walkIn} onChange={(e) => set("walkIn", e.target.checked)} />Walk-in at gate tablet</label>
          <label><input type="checkbox" className="mr-2" checked={f.wh} onChange={(e) => set("wh", e.target.checked)} />Warehouse access</label>
          <label><input type="checkbox" className="mr-2" checked={f.prod} onChange={(e) => set("prod", e.target.checked)} />Production floor access</label>
        </div>
      </div>
      <div className="mt-3">
        <Btn
          busy={a.busy}
          onClick={() =>
            a.run(async () => {
              const r = await post("/vms/bookings", {
                fullName: f.fullName, phone: f.phone, nin: f.nin, company: f.company || undefined, hostStaffId: "HOST-1", hostName: f.hostName,
                facilityCode: "LAGOS", allowedZones: [f.wh && "LAGOS-WH", f.prod && "LAGOS-PROD"].filter(Boolean), purpose: f.purpose,
                slotTime: new Date(Date.now() + f.offset * 60000).toISOString(), isWalkIn: f.walkIn,
              });
              onDone();
              return `Booking ${r.bookingRef} created and sent to the host for approval.`;
            })
          }
        >
          Submit request
        </Btn>
        <Msg m={a.msg} />
      </div>
    </Card>
  );
}

function Checkpoint() {
  const [zone, setZone] = useState("LAGOS-WH");
  const [dir, setDir] = useState("ENTRY");
  const [face, setFace] = useState("emeka");
  const [res, setRes] = useState<any>(null);
  const a = useAction();
  return (
    <Card title="Internal checkpoint (zone-based biometric access)">
      <div className="grid grid-cols-3 gap-2">
        <Field label="Zone"><select className={inputCls} value={zone} onChange={(e) => setZone(e.target.value)}>{ZONES.map((z) => <option key={z}>{z}</option>)}</select></Field>
        <Field label="Direction"><select className={inputCls} value={dir} onChange={(e) => setDir(e.target.value)}><option>ENTRY</option><option>EXIT</option></select></Field>
        <Field label="Face"><select className={inputCls} value={face} onChange={(e) => setFace(e.target.value)}>{FACES.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select></Field>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <Btn busy={a.busy} onClick={() => a.run(async () => { const r = await post("/vms/checkpoint/scan", { zoneCode: zone, direction: dir, liveImageBase64: `demo:${face}` }); setRes(r); return r.granted ? `GRANTED in ${r.latencyMs} ms` : `DENIED: ${String(r.reason).replace(/_/g, " ")}`; })}>Scan</Btn>
        {res && <Badge tone={res.granted ? "green" : "red"}>{res.granted ? "GRANTED" : String(res.reason).replace(/_/g, " ")}</Badge>}
      </div>
      <p className="mt-2 text-xs text-slate-400">Only visitors who have passed the gate (status CHECKED_IN) can be identified inside. Try Tunde Bakare for an expired pass, or Emeka in the production floor for a zone violation.</p>
      <Msg m={a.msg} />
    </Card>
  );
}

export default function VmsPage() {
  const approved = useData<any[]>("/vms/bookings?status=APPROVED", EVENTS);
  const pending = useData<any[]>("/vms/bookings?status=PENDING_APPROVAL", EVENTS);
  const overstays = useData<any[]>("/vms/overstays", EVENTS, 30000);
  const scans = useData<any[]>("/vms/scans", EVENTS);
  const dec = useAction();
  const demo = useAction();
  const [tab, setTab] = useState("gate");
  const nPending = pending.data?.length ?? 0;
  const nOver = overstays.data?.length ?? 0;

  const refresh = () => { approved.reload(); pending.reload(); };
  const decide = (ref: string, decision: "approve" | "reject") =>
    dec.run(async () => { await post(`/vms/bookings/${ref}/decision`, { decision }); refresh(); return `${ref} ${decision === "approve" ? "approved" : "rejected"}.`; });
  const scanTone = (r: string): Tone => (r === "GRANTED" ? "green" : r === "DENIED_ZONE" || r === "DENIED_EXPIRED" ? "amber" : "red");

  return (
    <>
      <PageHeader title="Gate & Visitors" subtitle="First visit: live face and NIN check. Repeat visit: instant local match with no repeat NIMC fee.">
        <DemoOnly><Btn tone="slate" busy={demo.busy} onClick={() => demo.run(demoActions.scanRepeatFace)}>Quick demo: repeat contractor</Btn></DemoOnly>
      </PageHeader>
      <Msg m={demo.msg} />
      <Tabs tabs={[{ id: "gate", label: "Gate check-in" }, { id: "approvals", label: "Approvals", badge: nPending }, { id: "inside", label: "Inside the site", badge: nOver }]} value={tab} onChange={setTab} />

      {tab === "gate" && <GateKiosk approved={approved.data ?? []} />}

      {tab === "approvals" && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card title={`Waiting for host approval (${nPending})`}>
            {nPending === 0 ? <Empty>No requests waiting.</Empty> : (
              <ul className="space-y-2">
                {(pending.data ?? []).map((b) => (
                  <li key={b.bookingRef} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                    <div>
                      <div className="font-medium text-slate-900">{b.visitor.fullName} {b.isWalkIn && <Badge tone="amber">walk-in</Badge>}</div>
                      <div className="text-xs text-slate-500">{b.bookingRef} · host {b.hostName} · {b.visitor.company ?? "no company"}</div>
                    </div>
                    <div className="flex gap-2">
                      <Btn tone="green" onClick={() => decide(b.bookingRef, "approve")}>Approve</Btn>
                      <Btn tone="slate" onClick={() => decide(b.bookingRef, "reject")}>Reject</Btn>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <Msg m={dec.msg} />
          </Card>
          <Registration onDone={refresh} />
        </div>
      )}

      {tab === "inside" && (
        <>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card title={`Overstaying visitors (${nOver})`}>
              {nOver === 0 ? <Empty>Nobody is past their pass time.</Empty> : (
                <ul className="space-y-2">
                  {(overstays.data ?? []).map((s) => (
                    <li key={s.bookingRef} className="flex justify-between rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm">
                      <span className="text-slate-900">{s.visitor.fullName} <span className="text-xs text-slate-500">({s.bookingRef})</span></span>
                      <span className="text-xs text-red-700">pass expired {hhmm(s.passExpiresAt)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Checkpoint />
          </div>
          <Card title="Recent checkpoint activity">
            {(scans.data ?? []).length === 0 ? <Empty>No scans yet.</Empty> : (
              <div className="max-h-80 overflow-auto">
                <table className="w-full">
                  <thead><tr><th className={th}>Time</th><th className={th}>Zone</th><th className={th}>Direction</th><th className={th}>Result</th><th className={th}>Match</th><th className={th}>Speed</th></tr></thead>
                  <tbody>
                    {(scans.data ?? []).slice(0, 30).map((s) => (
                      <tr key={s.id} className="border-t border-slate-200">
                        <td className={td}>{hhmm(s.scannedAt)}</td><td className={td}>{s.zone.code}</td><td className={td}>{s.direction}</td>
                        <td className={td}><Badge tone={scanTone(s.result)}>{s.result.replace(/_/g, " ").toLowerCase()}</Badge></td>
                        <td className={td}>{s.similarity != null ? `${(s.similarity * 100).toFixed(1)}%` : "—"}</td>
                        <td className={td}>{s.latencyMs != null ? `${s.latencyMs} ms` : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </>
  );
}
