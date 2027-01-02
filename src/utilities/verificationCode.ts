import crypto from "crypto";
import { Types } from "mongoose";
import User from "../model/User.model";

/**
 * One-time codes sent by email (password reset, email change).
 *
 * A code belongs to one user and one purpose, is stored only as a hash,
 * expires after CODE_TTL_MINUTES, and stops working after MAX_ATTEMPTS wrong
 * guesses, so a 6-digit code can't be brute-forced.
 */
export type CodePurpose = "password-reset" | "email-change";

const CODE_TTL_MINUTES = 15;
const MAX_ATTEMPTS = 5;

const hashCode = (code: string) =>
  crypto.createHash("sha256").update(code).digest("hex");

/** Creates and stores a new code for the user and returns it in clear text. */
export async function issueVerificationCode(
  userId: Types.ObjectId | string,
  purpose: CodePurpose,
  extra: { pendingEmail?: string } = {},
): Promise<string> {
  const code = crypto.randomInt(100000, 1000000).toString();

  await User.updateOne(
    { _id: userId },
    {
      code: hashCode(code),
      codePurpose: purpose,
      codeExpiresAt: new Date(Date.now() + CODE_TTL_MINUTES * 60 * 1000),
      codeAttempts: 0,
      pendingEmail: extra.pendingEmail ?? null,
    },
  );

  return code;
}

export interface VerifiedCode {
  userId: Types.ObjectId;
  pendingEmail?: string | null;
}

/**
 * Checks a code for the user matching `filter`. A wrong guess counts toward
 * the attempt limit. The code stays valid until clearVerificationCode, so a
 * multi-step flow can check it again on its last step.
 */
export async function checkVerificationCode(
  filter: { _id: Types.ObjectId | string } | { email: string },
  purpose: CodePurpose,
  code: unknown,
): Promise<VerifiedCode | null> {
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) return null;

  const user = await User.findOne(filter)
    .select("+code +codePurpose +codeExpiresAt +codeAttempts +pendingEmail")
    .lean();

  if (
    !user?.code ||
    user.codePurpose !== purpose ||
    !user.codeExpiresAt ||
    user.codeExpiresAt.getTime() < Date.now() ||
    (user.codeAttempts ?? 0) >= MAX_ATTEMPTS
  ) {
    return null;
  }

  const expected = Buffer.from(user.code, "hex");
  const given = Buffer.from(hashCode(code), "hex");
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
    await User.updateOne({ _id: user._id }, { $inc: { codeAttempts: 1 } });
    return null;
  }

  return { userId: user._id, pendingEmail: user.pendingEmail };
}

/** Removes the user's code once it has been used. */
export async function clearVerificationCode(userId: Types.ObjectId | string) {
  await User.updateOne(
    { _id: userId },
    {
      code: null,
      codePurpose: null,
      codeExpiresAt: null,
      codeAttempts: 0,
      pendingEmail: null,
    },
  );
}
