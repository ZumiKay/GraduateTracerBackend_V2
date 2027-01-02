import { rateLimit } from "express-rate-limit";

class TrafficControl {
  // Login rate limiter 
  public LoginRateLimit = rateLimit({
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
  public ApiRateLimit = rateLimit({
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
  public RespondentLoginRateLimit = rateLimit({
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

  // Session removal codes have 6 digits: limit wrong guesses
  public SessionRemovalRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 20,
    message: {
      code: 429,
      message: "Too many attempts, please try again later",
    },
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
  });

  // "Send me a copy" emails after submitting a form
  public ResponseCopyRateLimit = rateLimit({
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
  public PasswordResetRateLimit = rateLimit({
    windowMs: 60 * 60 * 1000, // 1 hour
    max: 10,
    message: {
      code: 429,
      message: "Too many password reset attempts, please try again later",
    },
    standardHeaders: true,
    legacyHeaders: false,
  });
}

export default new TrafficControl();
