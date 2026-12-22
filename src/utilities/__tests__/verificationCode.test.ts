import crypto from "crypto";
import User from "../../model/User.model";
import {
  checkVerificationCode,
  clearVerificationCode,
  issueVerificationCode,
} from "../verificationCode";

jest.mock("../../model/User.model");

const hash = (code: string) =>
  crypto.createHash("sha256").update(code).digest("hex");

/** Makes User.findOne(...).select(...).lean() resolve to `user` */
const mockStoredUser = (user: unknown) =>
  (User.findOne as jest.Mock).mockReturnValue({
    select: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(user),
    }),
  });

const validUser = (overrides: Record<string, unknown> = {}) => ({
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
    (User.updateOne as jest.Mock).mockResolvedValue({});
  });

  test("issues a 6-digit code and stores only its hash, with an expiry", async () => {
    const code = await issueVerificationCode("user-1", "password-reset");

    expect(code).toMatch(/^\d{6}$/);
    const [filter, update] = (User.updateOne as jest.Mock).mock.calls[0];
    expect(filter).toEqual({ _id: "user-1" });
    expect(update.code).toBe(hash(code));
    expect(update.code).not.toContain(code);
    expect(update.codePurpose).toBe("password-reset");
    expect(update.codeAttempts).toBe(0);
    expect(update.codeExpiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  test("accepts the right code for the right purpose", async () => {
    mockStoredUser(validUser());

    const result = await checkVerificationCode(
      { email: "a@example.com" },
      "password-reset",
      "123456",
    );

    expect(result).toEqual({ userId: "user-1", pendingEmail: null });
  });

  test("rejects a wrong code and counts the attempt", async () => {
    mockStoredUser(validUser());

    const result = await checkVerificationCode(
      { email: "a@example.com" },
      "password-reset",
      "654321",
    );

    expect(result).toBeNull();
    expect(User.updateOne).toHaveBeenCalledWith(
      { _id: "user-1" },
      { $inc: { codeAttempts: 1 } },
    );
  });

  test("rejects an expired code", async () => {
    mockStoredUser(validUser({ codeExpiresAt: new Date(Date.now() - 1000) }));

    expect(
      await checkVerificationCode({ email: "a@example.com" }, "password-reset", "123456"),
    ).toBeNull();
  });

  test("rejects the right code once the attempt limit is reached", async () => {
    mockStoredUser(validUser({ codeAttempts: 5 }));

    expect(
      await checkVerificationCode({ email: "a@example.com" }, "password-reset", "123456"),
    ).toBeNull();
  });

  test("rejects a code issued for another purpose", async () => {
    mockStoredUser(validUser({ codePurpose: "email-change" }));

    expect(
      await checkVerificationCode({ email: "a@example.com" }, "password-reset", "123456"),
    ).toBeNull();
  });

  test("rejects non-string and malformed codes without a lookup", async () => {
    for (const bad of [{ $ne: null }, 123456, "12345", "abcdef", undefined]) {
      expect(
        await checkVerificationCode({ email: "a@example.com" }, "password-reset", bad),
      ).toBeNull();
    }
    expect(User.findOne).not.toHaveBeenCalled();
  });

  test("clears every code field", async () => {
    await clearVerificationCode("user-1");

    expect(User.updateOne).toHaveBeenCalledWith(
      { _id: "user-1" },
      {
        code: null,
        codePurpose: null,
        codeExpiresAt: null,
        codeAttempts: 0,
        pendingEmail: null,
      },
    );
  });
});
