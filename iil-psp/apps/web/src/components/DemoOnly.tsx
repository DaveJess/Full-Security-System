"use client";
import React from "react";
import { useSession } from "@/lib/session";
import { canUseDemo } from "@/lib/perms";

/** Simulator controls only appear for MD/Admin while the server has demo tools enabled. */
export default function DemoOnly({ children }: { children: React.ReactNode }) {
  const { user, status } = useSession();
  if (!status?.demoTools) return null;
  if (user ? !canUseDemo(user.role) : !status.demoOpen) return null;
  return <>{children}</>;
}
