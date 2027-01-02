"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const User_model_1 = __importDefault(require("../../model/User.model"));
const helper_1 = require("../../utilities/helper");
const bcrypt_1 = __importDefault(require("bcrypt"));
const Usersession_model_1 = __importDefault(require("../../model/Usersession.model"));
const email_1 = __importDefault(require("../../utilities/email"));
const sessionCache_1 = __importDefault(require("../../utilities/sessionCache"));
const cookieHelper_1 = require("../../utilities/cookieHelper");
const verificationCode_1 = require("../../utilities/verificationCode");
const VerificationCodeEmail_1 = require("../../utilities/EmailTemplate/VerificationCodeEmail");
class AuthenticationController {
    Login = async (req, res) => {
        const { email, password, rememberMe } = req.body;
        if (typeof email !== "string" || typeof password !== "string") {
            return res.status(400).json((0, helper_1.ReturnCode)(400));
        }
        try {
            const user = await User_model_1.default.findOne({ email })
                .select("email name password role")
                .lean();
            if (!user || !bcrypt_1.default.compareSync(password, user.password)) {
                return res.status(404).json((0, helper_1.ReturnCode)(404, "Incorrect Credential"));
            }
            //Login session creation
            const TokenPayload = { sub: user._id, role: user.role };
            const AccessToken = (0, helper_1.GenerateToken)(TokenPayload, "15m");
            const RefreshToken = (0, helper_1.GenerateToken)(TokenPayload, rememberMe ? "7d" : "1d");
            const sessionExpireAt = rememberMe
                ? (0, helper_1.getDateByNumDay)(7)
                : (0, helper_1.getDateByNumDay)(1);
            //Create Login Session
            await Usersession_model_1.default.create({
                session_id: RefreshToken,
                expireAt: sessionExpireAt,
                user: user._id,
            });
            //Set Authentication Cookie
            this.setAccessTokenCookie(res, AccessToken);
            this.setRefreshTokenCookie(res, RefreshToken, sessionExpireAt);
            // Never send the password hash to the client
            const { password: _passwordHash, ...publicUser } = user;
            return res.status(200).json({
                ...(0, helper_1.ReturnCode)(200),
                data: {
                    ...publicUser,
                    expiresAt: sessionExpireAt.toISOString(),
                },
            });
        }
        catch (error) {
            console.error(`Login Error:`, error);
            return res.status(500).json((0, helper_1.ReturnCode)(500));
        }
    };
    Logout = async (req, res) => {
        try {
            const refresh_token = req.cookies?.[process.env.REFRESH_TOKEN_COOKIE ?? ""];
            if (!refresh_token)
                return res.status(204).json((0, helper_1.ReturnCode)(204));
            // Invalidate cache for this session
            sessionCache_1.default.invalidate(refresh_token);
            await Usersession_model_1.default.deleteOne({ session_id: refresh_token });
            this.clearAccessTokenCookie(res);
            this.clearRefreshTokenCookie(res);
            return res.status(200).json((0, helper_1.ReturnCode)(200));
        }
        catch (error) {
            console.log(`Logout Error`, error);
            return res.status(500).json((0, helper_1.ReturnCode)(500));
        }
    };
    /**
     * Password reset in three steps, all tied to one email address:
     *  vfy     – email a one-time code (built here, never from client HTML)
     *  confirm – check the code
     *  change  – check the code again and set the new password
     * Every step after the first needs the code, so knowing an email address
     * is not enough to change its password.
     */
    ForgotPassword = async (req, res) => {
        const { ty, email, code, password } = req.body;
        // Plain strings only: an object here could become a query operator
        if (typeof email !== "string" || !email.trim()) {
            return res.status(400).json((0, helper_1.ReturnCode)(400));
        }
        try {
            switch (ty) {
                case "vfy":
                    {
                        const user = await User_model_1.default.findOne({ email }).select("_id").lean();
                        if (user) {
                            const newCode = await (0, verificationCode_1.issueVerificationCode)(user._id, "password-reset");
                            const sendemail = await (0, email_1.default)(email, "Reset Password", (0, VerificationCodeEmail_1.VerificationCodeEmail)(newCode, "reset your password"));
                            if (!sendemail.success) {
                                return res
                                    .status(500)
                                    .json((0, helper_1.ReturnCode)(500, "Fail to send email"));
                            }
                        }
                    }
                    break;
                case "confirm":
                    {
                        const verified = await (0, verificationCode_1.checkVerificationCode)({ email }, "password-reset", code);
                        if (!verified)
                            return res
                                .status(404)
                                .json((0, helper_1.ReturnCode)(404, "Invalid or expired code"));
                    }
                    break;
                case "change":
                    {
                        if (typeof password !== "string" || !(0, helper_1.ValidatePassword)(password)) {
                            return res.status(400).json((0, helper_1.ReturnCode)(400, "Invalid password"));
                        }
                        const verified = await (0, verificationCode_1.checkVerificationCode)({ email }, "password-reset", code);
                        if (!verified)
                            return res
                                .status(404)
                                .json((0, helper_1.ReturnCode)(404, "Invalid or expired code"));
                        await User_model_1.default.updateOne({ _id: verified.userId }, { password: (0, helper_1.hashedPassword)(password) });
                        await (0, verificationCode_1.clearVerificationCode)(verified.userId);
                        // Sign the account out everywhere: whoever had the old password
                        // must not keep a session
                        await Usersession_model_1.default.deleteMany({ user: verified.userId });
                        sessionCache_1.default.invalidateUser(verified.userId.toString());
                    }
                    break;
                default: {
                    return res.status(400).json((0, helper_1.ReturnCode)(400, "Invalid request type"));
                }
            }
            return res.status(200).json((0, helper_1.ReturnCode)(200));
        }
        catch (error) {
            console.log("Authentication Error: ", error);
            return res.status(500).json((0, helper_1.ReturnCode)(500));
        }
    };
    /**
     * Check session for valid user session
     * - In-memory caching (2-minute TTL)
     * - Lean queries for better performance
     * - Reduced field selection
     * - Early returns to minimize processing
     */
    CheckSession = async (req, res) => {
        // "Not logged in" is a normal answer to "am I logged in?", not an error.
        // Sending it as 200 keeps every logged-out page view from logging a
        // failed request in the browser console.
        const notAuthenticated = (message) => res.status(200).json({
            ...(0, helper_1.ReturnCode)(200, message),
            data: { user: null, isAuthenticated: false },
        });
        try {
            const refreshToken = req?.cookies[process.env.REFRESH_TOKEN_COOKIE ?? ""];
            if (!refreshToken) {
                return notAuthenticated("No session found");
            }
            // Check cache first
            const cachedSession = sessionCache_1.default.get(refreshToken);
            if (cachedSession) {
                return res.status(200).json({
                    ...(0, helper_1.ReturnCode)(200),
                    data: {
                        user: {
                            _id: cachedSession.userId,
                            email: cachedSession.email,
                            name: cachedSession.name,
                            role: cachedSession.role,
                        },
                        expiresAt: cachedSession.expiresAt,
                        isAuthenticated: true,
                    },
                });
            }
            const userSession = await Usersession_model_1.default.findOne({
                session_id: refreshToken,
                expireAt: { $gte: new Date() },
                respondent: null,
            })
                .populate({
                path: "user",
                select: "_id email name role",
            })
                .select("session_id expireAt createdAt user")
                .lean()
                .exec();
            Usersession_model_1.default.deleteMany({
                expireAt: { $lt: new Date() },
            })
                .exec()
                .catch((err) => {
                console.error(`Background cleanup error:`, err);
            });
            if (!userSession?.user) {
                this.clearAccessTokenCookie(res);
                this.clearRefreshTokenCookie(res);
                return notAuthenticated("Session expired");
            }
            const user = userSession.user;
            const expireAtStr = userSession.expireAt
                ? new Date(userSession.expireAt).toISOString()
                : undefined;
            // Cache the session data for future requests
            sessionCache_1.default.set(refreshToken, {
                userId: user._id.toString(),
                email: user.email,
                name: user.name,
                role: user.role,
                expiresAt: expireAtStr,
            });
            return res.status(200).json({
                ...(0, helper_1.ReturnCode)(200),
                data: {
                    user: {
                        _id: user._id,
                        email: user.email,
                        name: user.name,
                        role: user.role,
                    },
                    expiresAt: expireAtStr,
                    isAuthenticated: true,
                },
            });
        }
        catch (error) {
            console.log("User session: ", error);
            return res.status(500).json((0, helper_1.ReturnCode)(500, "Internal server error"));
        }
    };
    RefreshToken = async (req, res) => {
        //Generate MongoDB operation ID
        if (!process.env.REFRESH_TOKEN_COOKIE) {
            return res.status(500).json((0, helper_1.ReturnCode)(500));
        }
        try {
            const refresh_token = req.cookies?.[process.env.REFRESH_TOKEN_COOKIE];
            const user = await Usersession_model_1.default.findOne({
                session_id: refresh_token,
            })
                .populate("user")
                .exec();
            if (!user || !user.user)
                return res.status(404).json((0, helper_1.ReturnCode)(404));
            const TokenPayload = { sub: user.user._id, role: user.user.role };
            const newToken = (0, helper_1.GenerateToken)(TokenPayload, "30m");
            this.setAccessTokenCookie(res, newToken);
            return res.status(200).json({ ...(0, helper_1.ReturnCode)(200) });
        }
        catch (error) {
            return res.status(500).json((0, helper_1.ReturnCode)(500));
        }
    };
    setAccessTokenCookie(res, token) {
        res.cookie(process.env.ACCESS_TOKEN_COOKIE || "access_token", token, (0, cookieHelper_1.getCookieOptions)({ expires: (0, helper_1.getDateByMinute)(30) }));
    }
    setRefreshTokenCookie(res, refreshToken, expires) {
        res.cookie(process.env.REFRESH_TOKEN_COOKIE || "refresh_token", refreshToken, (0, cookieHelper_1.getCookieOptions)({ expires: expires ?? (0, helper_1.getDateByNumDay)(1) }));
    }
    clearAccessTokenCookie(res) {
        res.clearCookie(process.env.ACCESS_TOKEN_COOKIE || "access_token", (0, cookieHelper_1.getClearCookieOptions)());
    }
    clearRefreshTokenCookie(res) {
        res.clearCookie(process.env.REFRESH_TOKEN_COOKIE || "refresh_token", (0, cookieHelper_1.getClearCookieOptions)());
    }
}
exports.default = new AuthenticationController();
