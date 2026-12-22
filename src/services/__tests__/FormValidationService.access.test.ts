import { Request, Response } from "express";
import { Types } from "mongoose";
import { FormValidationService } from "../FormValidationService";
import Form from "../../model/Form.model";
import Content from "../../model/Content.model";

jest.mock("../../model/Form.model");
jest.mock("../../model/Content.model");

/**
 * GET /validateform returns a form's questions and answer keys, so it must
 * only answer the form's creator, owners and editors.
 */
describe("FormValidationService.validationFormHandler access", () => {
  const formId = new Types.ObjectId().toString();
  const ownerId = new Types.ObjectId();
  const strangerId = new Types.ObjectId().toString();

  let mockStatus: jest.Mock;
  let mockJson: jest.Mock;
  let mockRes: Partial<Response>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockJson = jest.fn();
    mockStatus = jest.fn().mockReturnValue({ json: mockJson });
    mockRes = { status: mockStatus, json: mockJson };

    (Form.findById as jest.Mock).mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: formId,
          user: ownerId,
          owners: [],
          editors: [],
        }),
      }),
    });
  });

  test.each(["solution", "question"])(
    "returns 403 to a user without access (action=%s) and reads no content",
    async (action) => {
      const req = {
        query: { formId, action },
        user: { sub: strangerId, role: "USER" },
      } as unknown as Request;

      await FormValidationService.validationFormHandler(req, mockRes as Response);

      expect(mockStatus).toHaveBeenCalledWith(403);
      expect(Content.find).not.toHaveBeenCalled();
    },
  );
});
