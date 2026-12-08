export const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api/v1";

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const token = typeof window !== "undefined" ? localStorage.getItem("iil_token") : null;
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }
  if (res.status === 401 && typeof window !== "undefined" && path !== "/auth/login" && !window.location.pathname.startsWith("/login")) {
    // Only force a login when the server says sign-in is required (DEMO_OPEN=false)
    const needs = json?.error === "AUTH_REQUIRED";
    if (needs) {
      localStorage.removeItem("iil_token");
      localStorage.removeItem("iil_user");
      window.location.href = "/login";
    }
  }
  if (!res.ok) {
    const details = json?.details ? " " + JSON.stringify(json.details) : "";
    throw new Error((json?.error ?? res.statusText ?? "Request failed") + details);
  }
  return json as T;
}

export const get = <T = any>(p: string) => api<T>("GET", p);
export const post = <T = any>(p: string, b?: unknown) => api<T>("POST", p, b ?? {});
export const put = <T = any>(p: string, b?: unknown) => api<T>("PUT", p, b ?? {});
export const patch = <T = any>(p: string, b?: unknown) => api<T>("PATCH", p, b ?? {});
