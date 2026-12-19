export const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:5000/api";
export class ApiError extends Error {}
let csrfToken: string | undefined;
async function getCsrfToken(forceRefresh = false) {
  if (!forceRefresh && csrfToken) return csrfToken;
  const response = await fetch(`${apiUrl}/auth/csrf`, { credentials: "include", cache: "no-store" });
  const body = await response.json() as { data?: { csrfToken?: string } };
  if (!response.ok || !body.data?.csrfToken) throw new ApiError("Could not establish a secure session");
  csrfToken = body.data.csrfToken;
  return csrfToken;
}
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (!(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
  if (["POST", "PUT", "PATCH", "DELETE"].includes(options.method?.toUpperCase() ?? "GET")) {
    headers.set("X-CSRF-Token", await getCsrfToken(true));
  }
  const response = await fetch(`${apiUrl}${path}`, { ...options, credentials: "include", headers, cache: "no-store" });
  const body = await response.json() as { success: boolean; data?: T; message?: string };
  if (response.status === 403 && body.message === "CSRF validation failed") {
    csrfToken = undefined;
  }
  if (!response.ok || !body.success) throw new ApiError(body.message ?? "Request failed");
  return body.data as T;
}
export async function downloadFile(path: string, filename: string) {
  const response = await fetch(`${apiUrl}${path}`, { credentials: "include", cache: "no-store" });
  if (!response.ok) { const body = await response.json() as { message?: string }; throw new ApiError(body.message ?? "Download failed"); }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(await response.blob());
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}
