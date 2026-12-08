"use client";
import React, { useState } from "react";
import { api, post } from "@/lib/api";
import { useData } from "@/lib/live";
import { ROLES, ROLE_LABEL, type Role } from "@/lib/perms";
import { useSession } from "@/lib/session";
import { Badge, Btn, Card, Field, Msg, PageHeader, inputCls, td, th, useAction } from "@/components/ui";

export default function UsersPage() {
  const { user: me } = useSession();
  const users = useData<any[]>("/users");
  const [f, setF] = useState({ fullName: "", email: "", role: "GATE_SECURITY" as Role, password: "" });
  const create = useAction();
  const row = useAction();

  return (
    <>
      <PageHeader title="Users" subtitle="Create accounts, set each person's role, and reset passwords. A person's role decides which modules they can open." />
      <Card title="Add a user">
        <div className="grid gap-3 md:grid-cols-5">
          <Field label="Full name"><input className={inputCls} value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></Field>
          <Field label="Email"><input className={inputCls} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Role"><select className={inputCls} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>{ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}</select></Field>
          <Field label="Temporary password"><input type="text" className={inputCls} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} placeholder="8+ chars, letter + number" /></Field>
          <div className="flex items-end">
            <Btn busy={create.busy} onClick={() => create.run(async () => { await post("/users", f); setF({ ...f, fullName: "", email: "", password: "" }); users.reload(); return "User created. Ask them to change the password after the first sign-in."; })}>Add user</Btn>
          </div>
        </div>
        <Msg m={create.msg} />
      </Card>

      <Card title={`Accounts (${users.data?.length ?? 0})`}>
        <Msg m={row.msg} />
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead><tr><th className={th}>Name</th><th className={th}>Email</th><th className={th}>Role</th><th className={th} /></tr></thead>
            <tbody>
              {(users.data ?? []).map((u) => (
                <tr key={u.id} className="border-t border-slate-200">
                  <td className={td}>{u.fullName} {me?.id === u.id && <Badge tone="blue">you</Badge>}</td>
                  <td className={td}>{u.email}</td>
                  <td className={td}>
                    <select className={`${inputCls} w-52`} value={u.role} onChange={(e) => row.run(async () => { await api("PATCH", `/users/${u.id}`, { role: e.target.value }); users.reload(); return `${u.fullName} is now ${ROLE_LABEL[e.target.value as Role]}.`; })}>
                      {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                    </select>
                  </td>
                  <td className={`${td} text-right`}>
                    <span className="inline-flex gap-2">
                      <Btn tone="slate" onClick={() => { const p = prompt(`New password for ${u.fullName} (8+ chars, letter and number):`); if (p) row.run(async () => { await post(`/users/${u.id}/reset-password`, { password: p }); return `Password reset for ${u.fullName}.`; }); }}>Reset password</Btn>
                      {me?.id !== u.id && <Btn tone="red" onClick={() => { if (confirm(`Delete ${u.fullName}?`)) row.run(async () => { await api("DELETE", `/users/${u.id}`); users.reload(); return `${u.fullName} deleted.`; }); }}>Delete</Btn>}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
