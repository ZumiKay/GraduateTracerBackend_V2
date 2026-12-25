// Keep tests independent of secrets in the local .env file.
// An empty value counts as "set" for dotenv, so .env can't fill it in later,
// and the Turnstile check is skipped (its own tests set a test secret).
process.env.TURNSTILE_SECRET = "";

// Fake values, so the tests run the same on any machine and in CI (no .env there)
process.env.API_BASEURL = "/v0/api";
process.env.JWT_SECRET = "test_jwt_secret";
process.env.ACCESS_TOKEN_COOKIE = "test_access_token";
process.env.REFRESH_TOKEN_COOKIE = "test_refresh_token";
