export type Role = "MD" | "CSO" | "SUPPLY_CHAIN_MANAGER" | "PRODUCTION_SUPERVISOR" | "GATE_SECURITY" | "YARD_MARSHAL" | "ADMIN";

export const ROLES: Role[] = ["MD", "CSO", "SUPPLY_CHAIN_MANAGER", "PRODUCTION_SUPERVISOR", "GATE_SECURITY", "YARD_MARSHAL", "ADMIN"];

export const ROLE_LABEL: Record<Role, string> = {
  MD: "Managing Director",
  CSO: "Chief Security Officer",
  SUPPLY_CHAIN_MANAGER: "Supply Chain Manager",
  PRODUCTION_SUPERVISOR: "Production Supervisor",
  GATE_SECURITY: "Gate Security",
  YARD_MARSHAL: "Yard Marshal",
  ADMIN: "System Administrator",
};

// Mirrors the API's moduleGuard lists. ADMIN can open everything.
const ACCESS: Record<string, Role[] | "all"> = {
  "/": "all",
  "/vms": ["MD", "CSO", "GATE_SECURITY"],
  "/atc-queue": ["MD", "SUPPLY_CHAIN_MANAGER", "YARD_MARSHAL", "GATE_SECURITY"],
  "/weighbridge": ["MD", "SUPPLY_CHAIN_MANAGER", "PRODUCTION_SUPERVISOR"],
  "/security": ["MD", "CSO"],
  "/rules": ["MD", "SUPPLY_CHAIN_MANAGER"],
  "/demo-lab": ["MD"],
  "/admin/users": [],
};

export function canAccess(role: Role | undefined, path: string, demoOpen = false): boolean {
  if (!role) return demoOpen;
  if (role === "ADMIN") return true;
  const key = Object.keys(ACCESS)
    .filter((k) => (k === "/" ? path === "/" : path === k || path.startsWith(k + "/")))
    .sort((a, b) => b.length - a.length)[0];
  if (!key) return true;
  const rule = ACCESS[key]!;
  return rule === "all" || rule.includes(role);
}

export const canResolveAlerts = (role?: Role) => role === "ADMIN" || role === "MD" || role === "CSO" || role === "GATE_SECURITY";
export const canUseDemo = (role?: Role) => role === "MD" || role === "ADMIN";
