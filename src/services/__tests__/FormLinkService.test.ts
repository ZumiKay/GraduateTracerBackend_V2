import { ROLE } from "../../model/User.model";
import { MockContentFactory } from "../../utilities/mockdata";
import FormLinkService, { InviteLinkData } from "../FormLinkService";

// Mock configuration
const baseUrl = "http://localhost:5173";
const secret = "invite-secret-test-key";

export interface ExpirationOptions {
  days?: number;
  hours?: number;
  minutes?: number;
  minute?: number; // Alias for minutes
  seconds?: number;
  second?: number; // Alias for seconds
  milliseconds?: number;
  baseDate?: Date | number;
}

export const generateExpirationDate = ({
  days = 0,
  hours = 0,
  minutes = 0,
  minute = 0,
  seconds = 0,
  second = 0,
  milliseconds = 0,
  baseDate = Date.now(),
}: ExpirationOptions = {}): number => {
  const baseMs = baseDate instanceof Date ? baseDate.getTime() : baseDate;
  const totalMinutes = minutes || minute;
  const totalSeconds = seconds || second;

  const offsetMs =
    days * 24 * 60 * 60 * 1000 +
    hours * 60 * 60 * 1000 +
    totalMinutes * 60 * 1000 +
    totalSeconds * 1000 +
    milliseconds;

  return baseMs + offsetMs;
};

describe("FormLinkService", () => {
  const formId = MockContentFactory.createFormId();
  let formLinkService: FormLinkService;

  beforeAll(() => {
    process.env.FRONTEND_URL = baseUrl;
    process.env.INVITE_LINK_SECRET = secret;
    formLinkService = new FormLinkService();
  });

  describe("generateInviteLink & validateInviteLink", () => {
    test("generates and validates an active invite link with future expiration", () => {
      const payload: InviteLinkData = {
        inviteCode: formLinkService.generateInviteCode(),
        formId: formId.toString(),
        role: ROLE.USER,
      };

      //Generate invite link with expiration in (2hrs)
      const inviteLink = formLinkService.generateInviteLink(
        payload,
        "/invite",
        2,
      );

      expect(inviteLink.url).toContain(`${baseUrl}/invite?invite=`);
      expect(inviteLink.encryptedCode).toBeTruthy();
      expect(inviteLink.expiresAt).toBeInstanceOf(Date);
      expect(inviteLink.expiresAt!.getTime()).toBeGreaterThan(Date.now());

      //Validate the gerneated invite link with encryptCode
      const validation = formLinkService.validateInviteLink(
        inviteLink.encryptedCode,
      );
      expect(validation.valid).toBe(true);
      expect(validation.data?.inviteCode).toBe(payload.inviteCode);
      expect(validation.data?.formId).toBe(payload.formId);
      expect(validation.data?.role).toBe(ROLE.USER);
    });

    test("correctly rejects expired invite link created with past expiration", () => {
      //Expiration date with minus hours
      const expiredTimestamp = generateExpirationDate({ hours: -2 });
      const payload: InviteLinkData = {
        inviteCode: "expired-code",
        formId: formId.toString(),
        expiresAt: expiredTimestamp,
      };

      const encrypted = (formLinkService as any).encrypt(
        JSON.stringify(payload),
      );
      const validation = formLinkService.validateInviteLink(encrypted);

      expect(validation.valid).toBe(false);
      expect(validation.error).toBe("Invite link has expired");
    });

    test("returns invalid when encryptedCode is corrupted or invalid", () => {
      const errorSpy = jest
        .spyOn(console, "error")
        .mockImplementation(() => {});

      const validation = formLinkService.validateInviteLink(
        "corrupted-token-string",
      );

      expect(validation.valid).toBe(false);
      expect(validation.error).toBe("Invalid invite link");

      //Restore mock to the initial
      errorSpy.mockRestore();
    });
  });

  describe("Form Link Utilities", () => {
    test("generateFormLink generates correct basic form url", () => {
      const link = formLinkService.generateFormLink(formId.toString());

      expect(link.url).toBe(`${baseUrl}/form-access/${formId.toString()}`);
      expect(link.isSecure).toBe(false);
    });
  });
});
