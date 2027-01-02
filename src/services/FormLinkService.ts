import crypto from "crypto";
import Form from "../model/Form.model";
import { getFrontendBaseUrl } from "../utilities/frontendUrl";

export interface FormLinkData {
  formId: string;
  accessToken?: string;
  expiresAt?: Date;
  isSecure?: boolean;
}

export interface InviteLinkData {
  inviteCode: string;
  formId?: string;
  expiresAt?: number;
  [key: string]: unknown;
}

export interface GeneratedLink {
  url: string;
  accessToken?: string;
  expiresAt?: Date;
  isSecure: boolean;
}

export interface InviteLink {
  url: string;
  encryptedCode: string;
  inviteCode: string;
  expiresAt?: Date;
}

class FormLinkService {
  private baseUrl: string;
  private encryptionKey: Buffer;
  private algorithm = "aes-256-gcm" as const;

  constructor() {
    this.baseUrl = getFrontendBaseUrl();
    const secret =
      process.env.INVITE_LINK_SECRET || "default-invite-secret-key";
    this.encryptionKey = crypto.scryptSync(secret, "salt", 32);
  }

  // Encrypt data using AES-256-GCM
  private encrypt(data: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(
      this.algorithm,
      this.encryptionKey,
      iv,
    );

    let encrypted = cipher.update(data, "utf8", "hex");
    encrypted += cipher.final("hex");

    const authTag = cipher.getAuthTag();

    const combined = Buffer.concat([
      iv,
      authTag,
      Buffer.from(encrypted, "hex"),
    ]);

    return combined
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=/g, "");
  }

  // Decrypt data using AES-256-GCM
  decrypt(encryptedData: string): string {
    try {
      if (!encryptedData || typeof encryptedData !== "string") {
        throw new Error("Invalid encrypted data format");
      }

      let restored = encryptedData.replace(/-/g, "+").replace(/_/g, "/");
      const paddingNeeded = 4 - (restored.length % 4);
      if (paddingNeeded !== 4) {
        restored += "=".repeat(paddingNeeded);
      }

      const combined = Buffer.from(restored, "base64");

      // Minimum valid payload: 12 bytes IV + 16 bytes AuthTag = 28 bytes
      if (combined.length < 28) {
        throw new Error("Invalid encrypted payload length");
      }

      const iv = combined.subarray(0, 12);
      const authTag = combined.subarray(12, 28);
      const encrypted = combined.subarray(28);

      const decipher = crypto.createDecipheriv(
        this.algorithm,
        this.encryptionKey,
        iv,
      );
      decipher.setAuthTag(authTag);

      let decrypted = decipher.update(encrypted.toString("hex"), "hex", "utf8");
      decrypted += decipher.final("utf8");

      return decrypted;
    } catch (error) {
      if (process.env.NODE_ENV !== "TEST") {
        console.warn("Decryption failed:", (error as Error).message);
      }
      throw new Error("Failed to decrypt invite code");
    }
  }

  // Generate an invite code
  generateInviteCode(): string {
    return crypto.randomBytes(8).readBigUInt64BE().toString();
  }

  // Generate invite link with encrypted invite code
  generateInviteLink(
    data: InviteLinkData,
    path: string = "/",
    expiresInHours?: number,
  ): InviteLink {
    const payload: InviteLinkData = { ...data };

    if (expiresInHours) {
      const expiresAt = new Date();
      expiresAt.setHours(expiresAt.getHours() + expiresInHours);
      payload.expiresAt = expiresAt.getTime();
    }

    const jsonPayload = JSON.stringify(payload);
    const encryptedCode = this.encrypt(jsonPayload);

    const url = `${this.baseUrl}${path}?invite=${encryptedCode}`;

    return {
      url,
      encryptedCode,
      inviteCode: data.inviteCode,
      expiresAt: payload.expiresAt ? new Date(payload.expiresAt) : undefined,
    };
  }

  // Validate and decode invite link
  validateInviteLink(encryptedCode: string): {
    valid: boolean;
    data?: InviteLinkData;
    error?: string;
  } {
    try {
      const decrypted = this.decrypt(encryptedCode);
      const data = JSON.parse(decrypted) as InviteLinkData;

      // Check expiration
      if (data.expiresAt && Date.now() > data.expiresAt) {
        return { valid: false, error: "Invite link has expired" };
      }

      return { valid: true, data };
    } catch (error) {
      if (process.env.NODE_ENV !== "TEST") {
        console.warn("Invite link validation failed:", (error as Error).message);
      }
      return { valid: false, error: "Invalid invite link" };
    }
  }

  // Generate a basic form link
  generateFormLink(formId: string): GeneratedLink {
    const url = `${this.baseUrl}/form-access/${formId}`;
    return {
      url,
      isSecure: false,
    };
  }

  async getValidatedFormLink(formId: string): Promise<GeneratedLink | null> {
    try {
      const form = await Form.findById(formId);
      const isFormActive = form?.setting?.acceptResponses;
      if (!form || !isFormActive) {
        throw new Error("Form is close");
      }
      return this.generateFormLink(formId);
    } catch (error) {
      console.error("Error generating validated form link:", error);
      return null;
    }
  }
}

export default FormLinkService;
