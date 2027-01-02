"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.issueVerificationCode = issueVerificationCode;
exports.checkVerificationCode = checkVerificationCode;
exports.clearVerificationCode = clearVerificationCode;
const crypto_1 = __importDefault(require("crypto"));
const User_model_1 = __importDefault(require("../model/User.model"));
const CODE_TTL_MINUTES = 15;
const MAX_ATTEMPTS = 5;
const hashCode = (code) => crypto_1.default.createHash("sha256").update(code).digest("hex");
/** Creates and stores a new code for the user and returns it in clear text. */
async function issueVerificationCode(userId, purpose, extra = {}) {
    const code = crypto_1.default.randomInt(100000, 1000000).toString();
    await User_model_1.default.updateOne({ _id: userId }, {
        code: hashCode(code),
        codePurpose: purpose,
        codeExpiresAt: new Date(Date.now() + CODE_TTL_MINUTES * 60 * 1000),
        codeAttempts: 0,
        pendingEmail: extra.pendingEmail ?? null,
    });
    return code;
}
/**
 * Checks a code for the user matching `filter`. A wrong guess counts toward
 * the attempt limit. The code stays valid until clearVerificationCode, so a
 * multi-step flow can check it again on its last step.
 */
async function checkVerificationCode(filter, purpose, code) {
    if (typeof code !== "string" || !/^\d{6}$/.test(code))
        return null;
    const user = await User_model_1.default.findOne(filter)
        .select("+code +codePurpose +codeExpiresAt +codeAttempts +pendingEmail")
        .lean();
    if (!user?.code ||
        user.codePurpose !== purpose ||
        !user.codeExpiresAt ||
        user.codeExpiresAt.getTime() < Date.now() ||
        (user.codeAttempts ?? 0) >= MAX_ATTEMPTS) {
        return null;
    }
    const expected = Buffer.from(user.code, "hex");
    const given = Buffer.from(hashCode(code), "hex");
    if (expected.length !== given.length || !crypto_1.default.timingSafeEqual(expected, given)) {
        await User_model_1.default.updateOne({ _id: user._id }, { $inc: { codeAttempts: 1 } });
        return null;
    }
    return { userId: user._id, pendingEmail: user.pendingEmail };
}
/** Removes the user's code once it has been used. */
async function clearVerificationCode(userId) {
    await User_model_1.default.updateOne({ _id: userId }, {
        code: null,
        codePurpose: null,
        codeExpiresAt: null,
        codeAttempts: 0,
        pendingEmail: null,
    });
}
