export type CookieSameSite = "lax" | "strict" | "none";

export function cookieSecurityOptions(nodeEnv: string, sameSite: CookieSameSite) {
  return {
    sameSite,
    secure: nodeEnv === "production" || sameSite === "none",
  };
}
