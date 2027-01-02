"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_rate_limit_1 = require("express-rate-limit");
class TrafficControl {
    // Login rate limiter 
    LoginRateLimit = (0, express_rate_limit_1.rateLimit)({
        windowMs: 15 * 60 * 1000, // 15 minutes
        max: process.env.LOGIN_ATTEMPT ? Number(process.env.LOGIN_ATTEMPT) : 5, // Limit each IP to 5 login attempts per windowMs
        message: {
            code: 429,
            message: "Too many login attempts, please try again later",
        },
        standardHeaders: true, // Return rate limit info in headers
        legacyHeaders: false,
        skipSuccessfulRequests: true,
    });
    // General API rate limiter
    ApiRateLimit = (0, express_rate_limit_1.rateLimit)({
        windowMs: 15 * 60 * 1000, // 15 minutes
        max: 100, // Limit each IP to 100 requests per windowMs
        message: {
            code: 429,
            message: "Too many requests, please try again later",
        },
        standardHeaders: true,
        legacyHeaders: false,
    });
    // Respondent login: counts failed attempts only, so a classroom behind one
    // address isn't blocked by its own successful logins
    RespondentLoginRateLimit = (0, express_rate_limit_1.rateLimit)({
        windowMs: 15 * 60 * 1000, // 15 minutes
        max: 20,
        message: {
            code: 429,
            message: "Too many login attempts, please try again later",
        },
        standardHeaders: true,
        legacyHeaders: false,
        skipSuccessfulRequests: true,
    });
    // "Send me a copy" emails after submitting a form
    ResponseCopyRateLimit = (0, express_rate_limit_1.rateLimit)({
        windowMs: 60 * 60 * 1000, // 1 hour
        max: 5,
        message: {
            code: 429,
            message: "Too many email requests, please try again later",
        },
        standardHeaders: true,
        legacyHeaders: false,
    });
    // Password reset rate limiter. Each of the three steps (send code,
    // confirm, change) counts; guessing is limited per code as well
    PasswordResetRateLimit = (0, express_rate_limit_1.rateLimit)({
        windowMs: 60 * 60 * 1000, // 1 hour
        max: 10,
        message: {
            code: 429,
            message: "Too many password reset attempts, please try again later",
        },
        standardHeaders: true,
        legacyHeaders: false,
    });
    Ratelimit = (req, res, next) => {
        return this.LoginRateLimit(req, res, next);
    };
}
exports.default = new TrafficControl();
