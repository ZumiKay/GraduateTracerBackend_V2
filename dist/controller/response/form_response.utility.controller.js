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
exports.FormResponseUtilityController = void 0;
const helper_1 = require("../../utilities/helper");
const ResponseContentValidationService_1 = __importDefault(require("../../services/ResponseContentValidationService"));
const EmailService_1 = __importDefault(require("../../services/EmailService"));
const FormLinkService_1 = __importDefault(require("../../services/FormLinkService"));
const User_model_1 = __importDefault(require("../../model/User.model"));
const mongoose_1 = require("mongoose");
const Form_model_1 = __importStar(require("../../model/Form.model"));
const Response_model_1 = __importDefault(require("../../model/Response.model"));
const Content_model_1 = require("../../model/Content.model");
const ResponseValidationService_1 = require("../../services/ResponseValidationService");
const formHelpers_1 = require("../../utilities/formHelpers");
const respondentUtils_1 = require("../../utilities/respondentUtils");
const SendResponseEmail_1 = require("../../utilities/EmailTemplate/SendResponseEmail");
class FormResponseUtilityController {
    SendFormLinks = async (req, res) => {
        try {
            const validation = ResponseValidationService_1.ResponseValidationService.validateRequest({
                req,
                res,
            });
            if (!validation.isValid || !validation.user?.sub)
                return;
            const { formId, emails, message } = validation;
            if (!formId || !emails || !Array.isArray(emails) || emails.length === 0) {
                return res
                    .status(400)
                    .json((0, helper_1.ReturnCode)(400, "Form ID and email list are required"));
            }
            const form = await Form_model_1.default.findById(formId);
            if (!form || !form.setting?.acceptResponses) {
                return res.status(404).json((0, helper_1.ReturnCode)(404, "Form not found"));
            }
            if (form.user.toString() !== validation.user.sub) {
                return res.status(403).json((0, helper_1.ReturnCode)(403, "Unauthorized"));
            }
            const emailService = new EmailService_1.default();
            const userDetails = await User_model_1.default.findById(new mongoose_1.Types.ObjectId(validation.user.sub));
            const success = await emailService.sendFormLinks({
                formId,
                formTitle: form.title,
                formOwner: userDetails?.email || "Form Owner",
                recipientEmails: emails,
                message,
            });
            //save the invite as pending
            await this.savePendingInvite(formId, emails);
            return res
                .status(200)
                .json((0, helper_1.ReturnCode)(200, success
                ? "Form links sent successfully"
                : "Failed to send form links"));
        }
        catch (error) {
            console.error("Send Form Links Error:", error);
            return res.status(500).json((0, helper_1.ReturnCode)(500, "Failed to send form links"));
        }
    };
    GenerateFormLink = async (req, res) => {
        if (!req.user)
            return res.status(401).json((0, helper_1.ReturnCode)(401));
        try {
            const { formId } = req.body;
            if (!formId) {
                return res.status(400).json((0, helper_1.ReturnCode)(400, "Form ID is required"));
            }
            const form = await Form_model_1.default.findById(formId).select("_id user owners editors");
            if (!form) {
                return res.status(404).json((0, helper_1.ReturnCode)(404, "Form not found"));
            }
            if (!(0, formHelpers_1.hasFormAccess)(form, new mongoose_1.Types.ObjectId(req.user.sub))) {
                return res.status(403).json((0, helper_1.ReturnCode)(403, "No Access"));
            }
            const linkService = new FormLinkService_1.default();
            const link = await linkService.getValidatedFormLink(formId);
            return res.status(200).json({ ...(0, helper_1.ReturnCode)(200), data: link });
        }
        catch (error) {
            const err = error;
            console.error("Generate Form Link Error:", error);
            return res.status(500).json({
                ...(0, helper_1.ReturnCode)(500, "Failed to generate form link"),
                error: err?.message,
            });
        }
    };
    SendResponseCardEmail = async (req, res) => {
        try {
            const { responseId, recipientEmail } = req.body ?? {};
            const includeAnswerKey = req.body?.includeAnswerKey !== false;
            if (typeof responseId !== "string" ||
                !mongoose_1.Types.ObjectId.isValid(responseId) ||
                typeof recipientEmail !== "string") {
                return res
                    .status(400)
                    .json((0, helper_1.ReturnCode)(400, "Response ID and recipient email are required"));
            }
            const response = await Response_model_1.default.findById(responseId)
                .populate("formId")
                .populate({
                path: "responseset.question",
            })
                .lean();
            // This endpoint needs no login, so it only ever sends a response to the
            // person who submitted it: the email stored on the response. A request
            // naming any other address is treated as not found.
            if (!response?.respondentEmail ||
                response.respondentEmail.toLowerCase() !== recipientEmail.trim().toLowerCase()) {
                return res.status(404).json((0, helper_1.ReturnCode)(404, "Response not found"));
            }
            const form = response.formId;
            if (!form) {
                return res.status(404).json((0, helper_1.ReturnCode)(404, "Form not found"));
            }
            const isQuizForm = form.type === Form_model_1.TypeForm.Quiz;
            const questions = [];
            let totalScore = 0;
            let maxScore = 0;
            let correctCount = 0;
            let incorrectCount = 0;
            for (const responseItem of response.responseset) {
                const question = responseItem.question;
                if (!question)
                    continue;
                const questionType = question.type;
                const hasAnswerKey = question.answer &&
                    ResponseContentValidationService_1.default.isAnswerisempty(question.answer.answer);
                const questionMaxScore = question.score || 0;
                const questionScore = responseItem.score || 0;
                maxScore += questionMaxScore;
                totalScore += questionScore;
                const isCorrect = questionScore === questionMaxScore && questionMaxScore > 0;
                if (isCorrect)
                    correctCount++;
                else if (questionMaxScore > 0)
                    incorrectCount++;
                // Extract choices for choice-type questions
                let choices;
                if (questionType === Content_model_1.QuestionType.MultipleChoice && question.multiple) {
                    choices = question.multiple.map((opt) => ({
                        content: opt.content,
                        idx: opt.idx,
                        isCorrect: hasAnswerKey && Array.isArray(question.answer?.answer)
                            ? question.answer.answer.includes(opt.idx)
                            : question.answer?.answer === opt.idx,
                    }));
                }
                else if (questionType === Content_model_1.QuestionType.CheckBox &&
                    question.checkbox) {
                    choices = question.checkbox.map((opt) => ({
                        content: opt.content,
                        idx: opt.idx,
                        isCorrect: hasAnswerKey && Array.isArray(question.answer?.answer)
                            ? question.answer.answer.includes(opt.idx)
                            : false,
                    }));
                }
                else if (questionType === Content_model_1.QuestionType.Selection &&
                    question.selection) {
                    choices = question.selection.map((opt) => ({
                        content: opt.content,
                        idx: opt.idx,
                        isCorrect: hasAnswerKey && question.answer?.answer === opt.idx,
                    }));
                }
                questions.push({
                    title: (0, helper_1.contentTitleToString)(question.title),
                    type: questionType,
                    qIdx: question.qIdx,
                    answer: hasAnswerKey && includeAnswerKey
                        ? question.answer?.answer
                        : null,
                    userResponse: responseItem.response,
                    score: responseItem.splitScore ?? questionScore,
                    maxScore: responseItem.splitMaxScore ?? questionMaxScore,
                    isCorrect,
                    choices,
                });
            }
            // Adding up every answer would count conditional children on top of their
            // parent, so use the totals saved with the response
            if (isQuizForm) {
                totalScore = response.totalScore ?? totalScore;
                maxScore = response.maxScore || form.totalscore || maxScore;
            }
            const scorePercentage = maxScore > 0 ? (totalScore / maxScore) * 100 : 0;
            // Only count questions that have a score (maxScore > 0) for totalQuestions
            const scorableQuestionsCount = questions.filter((q) => q.maxScore > 0).length;
            const emailData = {
                to: response.respondentEmail,
                formTitle: form.title || "Untitled Form",
                formDescription: form.description
                    ? (0, helper_1.contentTitleToString)(form.description)
                    : undefined,
                totalScore,
                maxScore,
                scorePercentage,
                correctCount,
                incorrectCount,
                totalQuestions: scorableQuestionsCount,
                responseId,
                isQuizForm,
                includeAnswerKey,
                questions,
                respondentName: response.respondentName || "Anonymous",
                respondentEmail: response.respondentEmail,
                submittedAt: response.createdAt,
                completionStatus: response.completionStatus,
            };
            const emailService = new EmailService_1.default();
            const success = await emailService.sendResponseCardEmail(emailData);
            if (success) {
                return res.status(200).json({
                    ...(0, helper_1.ReturnCode)(200, "Response card email sent successfully"),
                    data: {
                        sentTo: response.respondentEmail,
                        totalScore,
                        maxScore,
                        scorePercentage: scorePercentage.toFixed(1),
                    },
                });
            }
            else {
                return res.status(500).json((0, helper_1.ReturnCode)(500, "Failed to send email"));
            }
        }
        catch (error) {
            console.error("Send Response Card Email Error:", error);
            return res
                .status(500)
                .json((0, helper_1.ReturnCode)(500, "Failed to send response email"));
        }
    };
    ExportResponsePDF = async (req, res) => {
        try {
            const validation = ResponseValidationService_1.ResponseValidationService.validateRequest({
                req,
                res,
                requireFormId: false,
            });
            if (!validation.isValid || !validation.user?.sub)
                return;
            const { formId, responseId } = req.params;
            const form = await ResponseValidationService_1.ResponseValidationService.validateFormAccess(formId, validation.user.sub, res);
            if (!form)
                return;
            const response = await Response_model_1.default.findOne({
                _id: new mongoose_1.Types.ObjectId(responseId),
                formId: new mongoose_1.Types.ObjectId(formId),
            }).populate({
                path: "responseset.questionId",
                model: "Content",
            });
            if (!response) {
                return res.status(404).json((0, helper_1.ReturnCode)(404, "Response not found"));
            }
            const pdfBuffer = await this.generateResponsePDF(form, response);
            const respondentName = (0, respondentUtils_1.getResponseDisplayName)(response) || "Response";
            const filename = `${respondentName}_${form.title}_Response.pdf`;
            res.setHeader("Content-Type", "application/pdf");
            res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
            res.send(pdfBuffer);
        }
        catch (error) {
            console.error("Export Response PDF Error:", error);
            res.status(500).json((0, helper_1.ReturnCode)(500, "Failed to export response as PDF"));
        }
    };
    async generateResponsePDF(form, response) {
        const puppeteer = require("puppeteer");
        let browser;
        try {
            browser = await puppeteer.launch({
                headless: true,
                args: ["--no-sandbox", "--disable-setuid-sandbox"],
            });
            const page = await browser.newPage();
            // The page holds respondent-written text. Even though it is escaped,
            // give it no way to run script or reach the network or the filesystem.
            await page.setJavaScriptEnabled(false);
            await page.setRequestInterception(true);
            page.on("request", (request) => {
                if (request.url().startsWith("data:")) {
                    request.continue();
                }
                else {
                    request.abort();
                }
            });
            const htmlContent = (0, SendResponseEmail_1.generateResponseHTML)(form, response);
            await page.setContent(htmlContent, { waitUntil: "load" });
            const pdfBuffer = await page.pdf({
                format: "A4",
                printBackground: true,
                margin: {
                    top: "20px",
                    right: "20px",
                    bottom: "20px",
                    left: "20px",
                },
            });
            return pdfBuffer;
        }
        finally {
            if (browser) {
                await browser.close();
            }
        }
    }
    async savePendingInvite(formId, emails) {
        const isForm = await Form_model_1.default.findById(formId).select("_id pendingInvite");
        if (!isForm)
            throw Error("Invalid FormId");
        const filteredEmails = isForm.pendingInvite?.concat([
            ...emails.filter((i) => !isForm.pendingInvite?.includes(i)),
        ]);
        if (filteredEmails) {
            await Form_model_1.default.updateOne({ _id: formId }, { pendingInvite: filteredEmails });
        }
        return { success: true };
    }
}
exports.FormResponseUtilityController = FormResponseUtilityController;
exports.default = new FormResponseUtilityController();
