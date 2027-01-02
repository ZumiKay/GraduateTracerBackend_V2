"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const env_1 = require("../env");
// Plain string map, so tests can set values outside the typed env
const env = () => process.env;
describe("env helpers", () => {
    const originalEnv = process.env;
    const longSecret = "x".repeat(40);
    const fullProductionEnv = {
        NODE_ENV: "production",
        DATABASE_URL: "mongodb://db/app",
        JWT_SECRET: longSecret,
        RESPONDENT_TOKEN_JWT_SECRET: longSecret,
        INVITE_LINK_SECRET: longSecret,
        ACCESS_TOKEN_COOKIE: "a",
        REFRESH_TOKEN_COOKIE: "r",
        RESPONDENT_COOKIE: "rc",
        ACCESS_RESPONDENT_COOKIE: "arc",
        FRONTEND_URL: "https://example.com",
        TURNSTILE_SECRET: "t",
        ADMIN_EMAIL: "admin@example.com",
        EMAIL_APP_PASSWORD: "p",
    };
    beforeEach(() => {
        process.env = { ...originalEnv };
        jest.spyOn(console, "warn").mockImplementation(() => { });
    });
    afterEach(() => {
        jest.restoreAllMocks();
    });
    afterAll(() => {
        process.env = originalEnv;
    });
    test.each(["PROD", "production", "Production", " prod "])("treats NODE_ENV=%p as production", (value) => {
        env().NODE_ENV = value;
        expect((0, env_1.isProduction)()).toBe(true);
    });
    test.each(["DEV", "TEST", "development", "", undefined])("treats NODE_ENV=%p as not production", (value) => {
        if (value === undefined)
            delete env().NODE_ENV;
        else
            env().NODE_ENV = value;
        expect((0, env_1.isProduction)()).toBe(false);
    });
    test("getSecret throws instead of falling back when a secret is missing", () => {
        delete env().JWT_SECRET;
        expect(() => (0, env_1.getSecret)("JWT_SECRET")).toThrow("JWT_SECRET is not configured");
        process.env.JWT_SECRET = "abc";
        expect((0, env_1.getSecret)("JWT_SECRET")).toBe("abc");
    });
    test("starts in production when everything is set", () => {
        process.env = { ...fullProductionEnv };
        expect(() => (0, env_1.checkEnvironment)()).not.toThrow();
    });
    test("refuses to start in production with a missing variable", () => {
        process.env = { ...fullProductionEnv };
        delete env().TURNSTILE_SECRET;
        expect(() => (0, env_1.checkEnvironment)()).toThrow(/TURNSTILE_SECRET is not set/);
    });
    test("refuses to start in production with a short signing secret", () => {
        process.env = { ...fullProductionEnv, JWT_SECRET: "short" };
        expect(() => (0, env_1.checkEnvironment)()).toThrow(/JWT_SECRET is shorter than 32/);
    });
    test("only warns outside production", () => {
        process.env = { NODE_ENV: "DEV" };
        expect(() => (0, env_1.checkEnvironment)()).not.toThrow();
        expect(console.warn).toHaveBeenCalled();
    });
});
