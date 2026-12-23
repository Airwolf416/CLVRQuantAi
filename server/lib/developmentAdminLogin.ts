// This reserved test identity must never authenticate outside development,
// even if a development database is accidentally copied into production.
export const DEVELOPMENT_ADMIN_EMAIL = "admin@clvrquant.test";

export function resolveSignInEmail(value: unknown, environment = process.env.NODE_ENV): string {
  const identifier = typeof value === "string" ? value.trim().toLowerCase() : "";
  return environment === "development" && identifier === "admin"
    ? DEVELOPMENT_ADMIN_EMAIL
    : identifier;
}

export function developmentIdentityAllowed(email: string, environment = process.env.NODE_ENV): boolean {
  return email.toLowerCase() !== DEVELOPMENT_ADMIN_EMAIL || environment === "development";
}
