"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.prepareSubmission = exports.SubmissionError = void 0;
const Content_model_1 = require("../model/Content.model");
const helper_1 = require("../utilities/helper");
const ConditionalScoringService_1 = require("./ConditionalScoringService");
const ResponseContentValidationService_1 = __importDefault(require("./ResponseContentValidationService"));
/** The respondent can fix this: its message is shown to them */
class SubmissionError extends Error {
    constructor(message) {
        super(message);
        this.name = "SubmissionError";
    }
}
exports.SubmissionError = SubmissionError;
const isAnswered = (response) => !!response &&
    !ResponseContentValidationService_1.default.isAnswerisempty(response.response);
/**
 * Checks a submission against the form's questions and returns the answers to
 * keep. Only questions the respondent could see count: display text, hidden
 * follow-ups and skipped optional questions are never an error, and answers to
 * hidden follow-ups or unknown questions are dropped. Only the question and
 * the answer are taken from the request, never a score.
 */
const prepareSubmission = (contents, responseset) => {
    const questions = (0, helper_1.AddQuestionNumbering)({
        questions: [...contents].sort((a, b) => (a.page ?? 1) - (b.page ?? 1) || (a.qIdx ?? 0) - (b.qIdx ?? 0)),
    });
    const questionById = new Map(questions.map((q) => [String(q._id), q]));
    const responseById = new Map(responseset.map((r) => [(0, ConditionalScoringService_1.questionIdOf)(r.question), r]));
    const isVisible = (question, seen = new Set()) => {
        const parentId = question.parentcontent?.qId?.toString();
        if (!parentId || parentId === String(question._id))
            return true;
        const parent = questionById.get(parentId);
        if (!parent || seen.has(parentId))
            return false;
        seen.add(parentId);
        return ((0, ConditionalScoringService_1.wasChildShown)(question, responseById.get(parentId), responseById.get(String(question._id))) && isVisible(parent, seen));
    };
    const labelOf = (question) => {
        const isMultiPage = questions.some((q) => (q.page ?? 1) > 1);
        return `Question ${question.questionId}${isMultiPage ? ` (page ${question.page ?? 1})` : ""}`;
    };
    const missing = [];
    const invalid = [];
    const answers = [];
    for (const question of questions) {
        if (question.type === Content_model_1.QuestionType.Text || !isVisible(question))
            continue;
        const response = responseById.get(String(question._id));
        if (!response || !isAnswered(response)) {
            if (question.require)
                missing.push(labelOf(question));
            continue;
        }
        const { isValid } = ResponseContentValidationService_1.default.validateAnswerFormat(question.type, response.response, question);
        if (!isValid)
            invalid.push(labelOf(question));
        else
            answers.push({ question: response.question, response: response.response });
    }
    if (missing.length > 0) {
        throw new SubmissionError(`Please answer the required questions: ${missing.join(", ")}`);
    }
    if (invalid.length > 0) {
        throw new SubmissionError(`Please check your answers to: ${invalid.join(", ")}`);
    }
    if (answers.length === 0) {
        throw new SubmissionError("Please answer at least one question before submitting");
    }
    return answers;
};
exports.prepareSubmission = prepareSubmission;
