declare namespace NodeJS {
  interface ProcessEnv {
    PORT?: string;
    DATABASE_URL: string;
    /** "PROD" and "production" both mean production (see utilities/env.ts) */
    NODE_ENV?: "DEV" | "PROD" | "TEST" | "production";
    ADMIN_EMAIL: string;
    ADMIN_KEY: string;
    EMAIL_APP_PASSWORD: string;
    JWT_SECRET: string;
    REFRESH_TOKEN_COOKIE: string;
    ACCESS_TOKEN_COOKIE: string;
    TURNSTILE_SECRET?: string;
    /** Comma-separated hostnames allowed for Turnstile tokens (defaults to FRONTEND_URL) */
    TURNSTILE_HOSTNAMES?: string;
    LOGIN_ATTEMPT: string;
    RESPONDENT_COOKIE: string;
    ACCESS_RESPONDENT_COOKIE: string;
    RESPONDENT_TOKEN_JWT_SECRET: string;
    // Email service configuration
    SMTP_HOST: string;
    SMTP_PORT: string;
    SMTP_USER: string;
    SMTP_PASSWORD: string;
    SMTP_FROM: string;
    // Frontend URL for form links
    FRONTEND_URL: string;
    // Form link expiration
    FORM_LINK_EXPIRATION: string;
    INVITE_LINK_SECRET: string;
    RSA_PUBLIC_KEY: string;
    RSA_PRIVATE_KEY: string;
    API_BASEURL: string;
    // Ngrok & Cross-Site settings
    USE_NGROK?: string;
    ALLOW_NGROK?: string;
    COOKIE_SAMESITE?: "lax" | "strict" | "none";
    COOKIE_SECURE?: string;
    TRUST_PROXY?: string;
    [key: string]: string | undefined; // Optional: For additional dynamic environment variables
  }
}
