"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const crypto_1 = __importDefault(require("crypto"));
const User_model_1 = __importDefault(require("../../model/User.model"));
const verificationCode_1 = require("../verificationCode");
jest.mock("../../model/User.model");
const hash = (code) => crypto_1.default.createHash("sha256").update(code).digest("hex");
/** Makes User.findOne(...).select(...).lean() resolve to `user` */
const mockStoredUser = (user) => User_model_1.default.findOne.mockReturnValue({
    select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(user),
    }),
});
const validUser = (overrides = {}) => ({
    _id: "user-1",
    code: hash("123456"),
    codePurpose: "password-reset",
    codeExpiresAt: new Date(Date.now() + 60_000),
    codeAttempts: 0,
    pendingEmail: null,
    ...overrides,
});
describe("verificationCode", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        User_model_1.default.updateOne.mockResolvedValue({});
    });
    test("issues a 6-digit code and stores only its hash, with an expiry", async () => {
        const code = await (0, verificationCode_1.issueVerificationCode)("user-1", "password-reset");
        expect(code).toMatch(/^\d{6}$/);
        const [filter, update] = User_model_1.default.updateOne.mock.calls[0];
        expect(filter).toEqual({ _id: "user-1" });
        expect(update.code).toBe(hash(code));
        expect(update.code).not.toContain(code);
        expect(update.codePurpose).toBe("password-reset");
        expect(update.codeAttempts).toBe(0);
        expect(update.codeExpiresAt.getTime()).toBeGreaterThan(Date.now());
    });
    test("accepts the right code for the right purpose", async () => {
        mockStoredUser(validUser());
        const result = await (0, verificationCode_1.checkVerificationCode)({ email: "a@example.com" }, "password-reset", "123456");
        expect(result).toEqual({ userId: "user-1", pendingEmail: null });
    });
    test("rejects a wrong code and counts the attempt", async () => {
        mockStoredUser(validUser());
        const result = await (0, verificationCode_1.checkVerificationCode)({ email: "a@example.com" }, "password-reset", "654321");
        expect(result).toBeNull();
        expect(User_model_1.default.updateOne).toHaveBeenCalledWith({ _id: "user-1" }, { $inc: { codeAttempts: 1 } });
    });
    test("rejects an expired code", async () => {
        mockStoredUser(validUser({ codeExpiresAt: new Date(Date.now() - 1000) }));
        expect(await (0, verificationCode_1.checkVerificationCode)({ email: "a@example.com" }, "password-reset", "123456")).toBeNull();
    });
    test("rejects the right code once the attempt limit is reached", async () => {
        mockStoredUser(validUser({ codeAttempts: 5 }));
        expect(await (0, verificationCode_1.checkVerificationCode)({ email: "a@example.com" }, "password-reset", "123456")).toBeNull();
    });
    test("rejects a code issued for another purpose", async () => {
        mockStoredUser(validUser({ codePurpose: "email-change" }));
        expect(await (0, verificationCode_1.checkVerificationCode)({ email: "a@example.com" }, "password-reset", "123456")).toBeNull();
    });
    test("rejects non-string and malformed codes without a lookup", async () => {
        for (const bad of [{ $ne: null }, 123456, "12345", "abcdef", undefined]) {
            expect(await (0, verificationCode_1.checkVerificationCode)({ email: "a@example.com" }, "password-reset", bad)).toBeNull();
        }
        expect(User_model_1.default.findOne).not.toHaveBeenCalled();
    });
    test("clears every code field", async () => {
        await (0, verificationCode_1.clearVerificationCode)("user-1");
        expect(User_model_1.default.updateOne).toHaveBeenCalledWith({ _id: "user-1" }, {
            code: null,
            codePurpose: null,
            codeExpiresAt: null,
            codeAttempts: 0,
            pendingEmail: null,
        });
    });
});
