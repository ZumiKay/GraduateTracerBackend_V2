"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.VerificationCodeEmail = void 0;
/**
 * Email with a one-time verification code. Built on the server: the code is
 * the only variable part, and it is always six digits.
 */
const VerificationCodeEmail = (code, purpose) => `
<div style="font-family: Arial, sans-serif; font-size: 16px; color: #333; background-color: #ffffff; padding: 20px; margin: 0 auto; max-width: 600px; border: 1px solid #ddd; border-radius: 8px; text-align: center;">
  <h1 style="color: #000000; width: 100%; text-align: center; margin-bottom: 20px;">Graduate Tracer Study</h1>
  <h1 style="color: #555; margin-bottom: 20px;">Your Verification Code</h1>
  <p style="margin-bottom: 20px;">Please use the following code to ${purpose}:</p>
  <div style="display: inline-block; background-color: #f9f9f9; color: #222; padding: 10px 20px; font-size: 18px; font-weight: bold; border: 1px solid #ddd; border-radius: 4px; letter-spacing: 1px;">${code.replace(/\D/g, "")}</div>
  <p style="margin-top: 20px; font-size: 14px; color: #666;">This code expires in 15 minutes.</p>
  <p style="margin-top: 30px; font-size: 14px; color: #666;">If you didn’t request this, please ignore this email.</p>
</div>`;
exports.VerificationCodeEmail = VerificationCodeEmail;
