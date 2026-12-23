"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.FormResponseSubmissionController = void 0;
const helper_1 = require("../../utilities/helper");
const zod_1 = __importDefault(require("zod"));
const mongoose_1 = require("mongoose");
const Form_model_1 = __importStar(require("../../model/Form.model"));
const ResponseProcessingService_1 = require("../../services/ResponseProcessingService");
const RespondentTrackingService_1 = require("../../services/RespondentTrackingService");
const ResponseQueryService_1 = require("../../services/ResponseQueryService");
const Formsession_model_1 = __importDefault(require("../../model/Formsession.model"));
const User_middleware_1 = require("../../middleware/User.middleware");
const notification_controller_1 = require("../utils/notification.controller");
const fingerprint_1 = require("../../utilities/fingerprint");
const cookieHelper_1 = require("../../utilities/cookieHelper");
const formHelpers_1 = require("../../utilities/formHelpers");
const Content_model_1 = __importDefault(require("../../model/Content.model"));
const SubmissionPreparation_1 = require("../../services/SubmissionPreparation");
class FormResponseSubmissionController {
    static publicSubmitValidate = zod_1.default.object({
        body: zod_1.default.object({
            formId: zod_1.default.string().min(1, "Form is required"),
            respondentEmail: zod_1.default.string().email().optional(),
            respondentName: zod_1.default.string().optional(),
        }),
    });
    SubmitFormResponse = async (req, res) => {
        const submissionId = `submission_${Date.now()}_${Math.random()
            .toString(36)
            .substring(2, 11)}`;
        try {
            const validationResult = this.validateSubmissionInput(req.body);
            if (!validationResult.isValid) {
                return res.status(400).json({
                    ...(0, helper_1.ReturnCode)(400, validationResult.message),
                    validationErrors: validationResult.errors,
                    submissionId,
                });
            }
            const { responseSet = [], respondentName: bodyName } = req.body;
            const { formId } = req.params;
            const form = await Form_model_1.default.findById(formId)
                .select("setting type title totalscore")
                .lean();
            if (!form) {
                return res.status(404).json((0, helper_1.ReturnCode)(404, "Form not found"));
            }
            // Who is submitting comes from the respondent's verified session, never
            // from the request body: otherwise anyone could submit as any email.
            // Forms that don't ask for email have no session and record no email.
            const session = req.formsession?.sub
                ? await Formsession_model_1.default.findOne({
                    session_id: req.formsession.sub,
                    form: formId,
                })
                    .select("respondentEmail respondentName")
                    .lean()
                : null;
            if (form.setting?.email && !session?.respondentEmail) {
                return res.status(401).json((0, helper_1.ReturnCode)(401, "Please log in to submit"));
            }
            const respondentEmail = session?.respondentEmail;
            const respondentName = session?.respondentName ??
                (typeof bodyName === "string" ? bodyName : undefined);
            //Prepare submission data
            let submissionDataWithTracking;
            const baseSubmissionData = {
                formId: new mongoose_1.Types.ObjectId(formId),
                responseset: responseSet,
                respondentEmail,
                respondentName,
            };
            submissionDataWithTracking =
                RespondentTrackingService_1.RespondentTrackingService.createSubmissionWithTracking(baseSubmissionData, req);
            // Answering again is only blocked on submit-once forms
            const checkResponseExist = form.setting?.submitonce
                ? await RespondentTrackingService_1.RespondentTrackingService.checkRespondentExists(submissionDataWithTracking)
                : undefined;
            if (checkResponseExist?.hasResponded) {
                return helper_1.SendResponse.badRequest(res, "Form already submitted", {
                    isResponded: true,
                });
            }
            let result;
            try {
                //Quiz type process
                if (form.type === Form_model_1.TypeForm.Quiz) {
                    result = await ResponseProcessingService_1.ResponseProcessingService.processFormSubmission(submissionDataWithTracking, form);
                }
                //Normal type process
                else {
                    result = await ResponseProcessingService_1.ResponseProcessingService.processNormalFormSubmission(submissionDataWithTracking);
                }
            }
            catch (processingError) {
                if (processingError instanceof SubmissionPreparation_1.SubmissionError) {
                    return res.status(400).json({
                        ...(0, helper_1.ReturnCode)(400, processingError.message),
                        submissionId,
                    });
                }
                console.error(`[${submissionId}] Error during form processing:`, processingError);
                return res.status(500).json({
                    ...(0, helper_1.ReturnCode)(500, "Failed to process form submission"),
                    error: processingError instanceof Error
                        ? processingError.message
                        : "Unknown processing error",
                });
            }
            //Loggout current user for submitonce form
            if (form.setting?.submitonce && req.formsession) {
                if (process.env.USE_NGROK === "true") {
                    const clearOpts = (0, cookieHelper_1.getClearCookieOptions)({ sameSite: "strict" });
                    res.clearCookie(process.env.ACCESS_RESPONDENT_COOKIE, clearOpts);
                    res.clearCookie(process.env.RESPONDENT_COOKIE, clearOpts);
                }
                else {
                    res.clearCookie(process.env.ACCESS_RESPONDENT_COOKIE);
                    res.clearCookie(process.env.RESPONDENT_COOKIE);
                }
                await Formsession_model_1.default.deleteOne({ session_id: req.formsession.sub });
            }
            //Create Notification for formOwner
            if (!result || !result.responseId) {
                throw new Error("Failed to submit the form");
            }
            // The response is already saved, so a notification problem must not fail it
            try {
                await notification_controller_1.NotificationController.NotifyNewResponse(formId, result.responseId, {
                    name: respondentName,
                    email: respondentEmail,
                });
            }
            catch (notifyError) {
                console.error(`[${submissionId}] Notify new response error:`, notifyError);
            }
            return res.status(200).json({
                ...(0, helper_1.ReturnCode)(200, "Form submitted successfully"),
                data: result,
                submissionId,
                meta: {
                    formId,
                    formType: form.type,
                    submittedAt: new Date().toISOString(),
                },
            });
        }
        catch (error) {
            if (error instanceof Error) {
                //Catch validation error
                if (error.name === "ValidationError") {
                    return res.status(400).json({
                        ...(0, helper_1.ReturnCode)(400, "Invalid data provided"),
                        submissionId,
                        error: error.message,
                    });
                }
                //Handle timeout error
                if (error.message.includes("timeout") ||
                    error.name === "TimeoutError") {
                    return res.status(408).json({
                        code: 408,
                        message: "Request timeout - please try again",
                        submissionId,
                    });
                }
            }
            //Critical Error
            return res.status(500).json({
                ...(0, helper_1.ReturnCode)(500, "An unexpected error occurred during form submission"),
                submissionId,
                timestamp: new Date().toISOString(),
                supportMessage: "Please contact support with the submission ID if this problem persists",
            });
        }
    };
    validateSubmissionInput(body) {
        const errors = [];
        if (!body) {
            return {
                isValid: false,
                message: "Request body is required",
                errors: ["Request body is missing"],
            };
        }
        const { responseSet, respondentEmail, respondentName } = body;
        if (!responseSet) {
            errors.push("Response set is required");
        }
        else if (!Array.isArray(responseSet)) {
            errors.push("Response set must be an array");
        }
        else if (responseSet.length === 0) {
            errors.push("At least one response is required");
        }
        else {
            responseSet.forEach((response, index) => {
                if (!response.question) {
                    errors.push(`Response ${index + 1}: Question ID is required`);
                }
                if (response.response === undefined || response.response === null) {
                    errors.push(`Response ${index + 1}: Answer is required`);
                }
            });
        }
        if (respondentEmail && typeof respondentEmail === "string") {
            const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            if (!emailRegex.test(respondentEmail)) {
                errors.push("Invalid email format");
            }
        }
        if (respondentName &&
            (typeof respondentName !== "string" || respondentName.trim().length === 0)) {
            errors.push("Respondent name must be a non-empty string if provided");
        }
        return {
            isValid: errors.length === 0,
            message: errors.length > 0 ? "Validation failed" : "Validation passed",
            errors,
        };
    }
    async GetInititalFormData(formId, res) {
        if (!formId)
            return res.status(400).json((0, helper_1.ReturnCode)(400));
        try {
            const formdata = await Form_model_1.default.findById(formId)
                .select("_id setting.acceptResponses")
                .exec();
            if (!formdata) {
                return res.status(404).json((0, helper_1.ReturnCode)(404));
            }
            return res.status(200).json({ data: formdata });
        }
        catch (error) {
            console.log("Get Initial Formdata", error);
            return res.status(500).json((0, helper_1.ReturnCode)(500));
        }
    }
    GetPublicFormData = async (req, res) => {
        try {
            if (!process.env.REFRESH_TOKEN_COOKIE ||
                !process.env.ACCESS_TOKEN_COOKIE ||
                !process.env.RESPONDENT_COOKIE) {
                throw new Error("Missing important Environment");
            }
            const { formId } = req.params;
            let { p, ty } = req.query;
            const page = Number(p ?? "1");
            const isUserAlreadyAuthenticated = !!req.formsession;
            switch (ty) {
                case "initial": {
                    const initialData = await Form_model_1.default.findById(formId)
                        .select("_id title type totalpage totalscore setting.email setting.acceptResponses setting.acceptGuest setting.submitonce")
                        .lean();
                    if (!initialData || !initialData.setting?.acceptResponses) {
                        return helper_1.SendResponse.notFound(res, initialData ? "Form is closed" : "Form not found");
                    }
                    //Check if the respondent already response. Forms that ask for an
                    //email can only tell once the respondent has logged in.
                    if (initialData.setting.submitonce &&
                        (isUserAlreadyAuthenticated || !initialData.setting.email)) {
                        const respondentFingerPrint = fingerprint_1.FingerprintService.extractFingerprintFromRequest(req);
                        const fingerprintHash = fingerprint_1.FingerprintService.generateFingerprint(respondentFingerPrint);
                        const trackingResult = await RespondentTrackingService_1.RespondentTrackingService.checkRespondentExists({
                            formId: new mongoose_1.Types.ObjectId(formId),
                            ...(!isUserAlreadyAuthenticated
                                ? {
                                    respondentFingerprint: fingerprintHash,
                                    respondentIP: fingerprint_1.FingerprintService.getClientIP(req),
                                    fingerprintStrength: fingerprint_1.FingerprintService.getFingerprintStrength(respondentFingerPrint),
                                }
                                : {}),
                            respondentEmail: isUserAlreadyAuthenticated
                                ? req.formsession?.access_payload?.email
                                : undefined,
                        });
                        if (trackingResult?.hasResponded) {
                            return helper_1.SendResponse.success(res, {
                                ...initialData,
                                isAuthenticated: true,
                                isResponsed: trackingResult.hasResponded,
                            });
                        }
                    }
                    let isAuthenticated = false;
                    if (initialData.setting?.email) {
                        if (isUserAlreadyAuthenticated) {
                            const formData = await ResponseQueryService_1.ResponseQueryService.getPublicFormData(formId, page, req);
                            if (formData.contentValidation?.some((i) => !i.isValid)) {
                                return (0, helper_1.SendResponse)(res, 400, {
                                    data: {
                                        contentValidation: formData.contentValidation.filter((i) => !i.isValid),
                                    },
                                });
                            }
                            return helper_1.SendResponse.success(res, {
                                ...initialData,
                                isAuthenticated: true,
                                isLoggedin: true,
                                ...formData,
                            });
                        }
                        isAuthenticated = false;
                    }
                    else {
                        isAuthenticated = true;
                    }
                    return helper_1.SendResponse.success(res, { ...initialData, isAuthenticated });
                }
                case "data": {
                    if (!mongoose_1.Types.ObjectId.isValid(formId)) {
                        return res.status(400).json((0, helper_1.ReturnCode)(400, "Invalid form ID"));
                    }
                    const formData = await ResponseQueryService_1.ResponseQueryService.getPublicFormData(formId, page, req);
                    if (formData.contentValidation?.some((i) => !i.isValid)) {
                        return (0, helper_1.SendResponse)(res, 400, {
                            data: {
                                contentValidation: formData.contentValidation.filter((i) => !i.isValid),
                            },
                        });
                    }
                    return res.status(200).json({
                        ...(0, helper_1.ReturnCode)(200),
                        data: {
                            ...formData,
                            isAuthenticated: true,
                            ...(req.formsession && { isLoggedIn: true }),
                        },
                    });
                }
                case User_middleware_1.GetPublicFormDataTyEnum.preview: {
                    if (!req.user?.sub || !(0, formHelpers_1.isValidObjectIdString)(req.user?.sub)) {
                        return helper_1.SendResponse.unauthorized(res);
                    }
                    const isForm = await Form_model_1.default.findById(formId).lean();
                    const isAccess = (0, formHelpers_1.hasFormAccess)(isForm, new mongoose_1.Types.ObjectId(req.user.sub));
                    if (!isAccess)
                        return helper_1.SendResponse.forbidden(res);
                    const contents = await Content_model_1.default.find({ formId, page })
                        .select("_id qIdx title type text multiple selection checkbox rangedate rangenumber date require page conditional parentcontent score")
                        .lean();
                    const resultContents = contents.map((content) => ({
                        ...content,
                        parentcontent: content.parentcontent?.qId === content._id.toString()
                            ? undefined
                            : content.parentcontent,
                        answer: undefined,
                    }));
                    const lastQuestionIdx = await (0, formHelpers_1.getLastQuestionIdx)(new mongoose_1.Types.ObjectId(formId), page);
                    const numberedContents = (0, helper_1.AddQuestionNumbering)({
                        questions: resultContents,
                        lastIdx: lastQuestionIdx,
                    });
                    return helper_1.SendResponse.success(res, {
                        ...isForm,
                        contents: numberedContents,
                        isAuthenticated: true,
                    });
                }
                default:
                    return helper_1.SendResponse.badRequest(res);
            }
        }
        catch (error) {
            if (process.env.NODE_ENV === "DEV")
                console.error("Get Public Form Data Error:", error);
            if (error instanceof Error) {
                if (error.message === "You already submitted this form") {
                    return helper_1.SendResponse.badRequest(res, error.message);
                }
            }
            return helper_1.SendResponse.error(res);
        }
    };
}
exports.FormResponseSubmissionController = FormResponseSubmissionController;
exports.default = new FormResponseSubmissionController();
