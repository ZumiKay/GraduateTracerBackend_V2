"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const mongoose_1 = require("mongoose");
const FormValidationService_1 = require("../FormValidationService");
const Form_model_1 = __importDefault(require("../../model/Form.model"));
const Content_model_1 = __importDefault(require("../../model/Content.model"));
jest.mock("../../model/Form.model");
jest.mock("../../model/Content.model");
/**
 * GET /validateform returns a form's questions and answer keys, so it must
 * only answer the form's creator, owners and editors.
 */
describe("FormValidationService.validationFormHandler access", () => {
    const formId = new mongoose_1.Types.ObjectId().toString();
    const ownerId = new mongoose_1.Types.ObjectId();
    const strangerId = new mongoose_1.Types.ObjectId().toString();
    let mockStatus;
    let mockJson;
    let mockRes;
    beforeEach(() => {
        jest.clearAllMocks();
        mockJson = jest.fn();
        mockStatus = jest.fn().mockReturnValue({ json: mockJson });
        mockRes = { status: mockStatus, json: mockJson };
        Form_model_1.default.findById.mockReturnValue({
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
    test.each(["solution", "question"])("returns 403 to a user without access (action=%s) and reads no content", async (action) => {
        const req = {
            query: { formId, action },
            user: { sub: strangerId, role: "USER" },
        };
        await FormValidationService_1.FormValidationService.validationFormHandler(req, mockRes);
        expect(mockStatus).toHaveBeenCalledWith(403);
        expect(Content_model_1.default.find).not.toHaveBeenCalled();
    });
});
