/**
 * Environment helpers shared by the app.
 *
 * NODE_ENV has been written as both "PROD" (docker-compose, .env) and
 * "production" (Dockerfile, most hosts). Both mean production here, so a
 * deploy can't fall back to dev behaviour (open CORS, skipped bot checks)
 * because of how the value was spelled.
 */
export const isProduction = (): boolean => {
  const value = (process.env.NODE_ENV ?? "").trim().toLowerCase();
  return value === "prod" || value === "production";
};

/**
 * Returns a secret from the environment, or throws if it is missing.
 * There is deliberately no default: a guessable fallback would let anyone
 * sign their own tokens.
 */
export const getSecret = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not configured`);
  }
  return value;
};

/** Variables the app cannot run safely without in production. */
const REQUIRED_IN_PRODUCTION = [
  "DATABASE_URL",
  "JWT_SECRET",
  "RESPONDENT_TOKEN_JWT_SECRET",
  "INVITE_LINK_SECRET",
  "ACCESS_TOKEN_COOKIE",
  "REFRESH_TOKEN_COOKIE",
  "RESPONDENT_COOKIE",
  "ACCESS_RESPONDENT_COOKIE",
  "FRONTEND_URL",
  "TURNSTILE_SECRET",
  "ADMIN_EMAIL",
  "EMAIL_APP_PASSWORD",
] as const;

/** Signing secrets, which must be long enough not to be guessed. */
const SIGNING_SECRETS = [
  "JWT_SECRET",
  "RESPONDENT_TOKEN_JWT_SECRET",
  "INVITE_LINK_SECRET",
] as const;

const MIN_SECRET_LENGTH = 32;

/**
 * Checks the environment at startup. In production a missing variable or a
 * short signing secret stops the server with a list of what to fix; outside
 * production it only warns.
 */
export const checkEnvironment = (): void => {
  const production = isProduction();
  const problems: string[] = [];

  const required = production
    ? REQUIRED_IN_PRODUCTION
    : (["DATABASE_URL", "JWT_SECRET", "RESPONDENT_TOKEN_JWT_SECRET"] as const);

  for (const name of required) {
    if (!process.env[name]) problems.push(`${name} is not set`);
  }

  for (const name of SIGNING_SECRETS) {
    const value = process.env[name];
    if (value && value.length < MIN_SECRET_LENGTH) {
      problems.push(`${name} is shorter than ${MIN_SECRET_LENGTH} characters`);
    }
  }

  if (production && process.env.USE_NGROK === "true") {
    console.warn(
      "[env] USE_NGROK=true in production: ngrok origins are not allowed by CORS in production, " +
        "and cookies will use SameSite=None. Remove USE_NGROK unless you mean it.",
    );
  }

  if (problems.length === 0) return;

  const message = `[env] ${problems.join("; ")}`;
  if (production) {
    throw new Error(`Refusing to start in production: ${message}`);
  }
  console.warn(message);
};
