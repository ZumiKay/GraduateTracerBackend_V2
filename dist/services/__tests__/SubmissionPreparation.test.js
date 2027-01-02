"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const mongoose_1 = require("mongoose");
const Content_model_1 = require("../../model/Content.model");
const SubmissionPreparation_1 = require("../SubmissionPreparation");
const [P, C, G, T, O] = Array.from({ length: 5 }, () => new mongoose_1.Types.ObjectId().toString());
const contents = [
    { _id: P, qIdx: 1, type: Content_model_1.QuestionType.MultipleChoice, require: true },
    { _id: C, qIdx: 2, type: Content_model_1.QuestionType.MultipleChoice, require: true, parentcontent: { qId: P, optIdx: 1 } },
    { _id: G, qIdx: 3, type: Content_model_1.QuestionType.ShortAnswer, require: true, parentcontent: { qId: C, optIdx: 0 } },
    { _id: T, qIdx: 4, type: Content_model_1.QuestionType.Text, require: true },
    { _id: O, qIdx: 5, type: Content_model_1.QuestionType.Number },
];
const a = (question, response) => ({ question, response });
const kept = (set) => (0, SubmissionPreparation_1.prepareSubmission)(contents, set).map((r) => r.question);
describe("prepareSubmission", () => {
    it("accepts hidden follow-ups, text blocks and skipped optional questions", () => {
        expect(kept([a(P, [0])])).toEqual([P]);
        expect(kept([a(P, [0]), a(C, ""), a(O, "")])).toEqual([P]);
    });
    it("requires follow-ups that were shown, at every level", () => {
        expect(() => kept([a(P, [1])])).toThrow("required questions: Question 1.1");
        expect(() => kept([a(P, [1]), a(C, [0])])).toThrow("required questions: Question 1.1.1");
        expect(kept([a(P, [1]), a(C, [0]), a(G, "x")])).toEqual([P, C, G]);
    });
    it("drops leftover answers to hidden follow-ups and unknown questions", () => {
        const unknown = new mongoose_1.Types.ObjectId().toString();
        expect(kept([a(P, [0]), a(C, [0]), a(G, "old"), a(unknown, "x")])).toEqual([P]);
    });
    it("rejects missing required answers, bad formats and empty submissions", () => {
        expect(() => kept([a(O, 3)])).toThrow(SubmissionPreparation_1.SubmissionError);
        expect(() => kept([a(P, [0]), a(O, "abc")])).toThrow("check your answers to: Question 3");
        expect(() => (0, SubmissionPreparation_1.prepareSubmission)([contents[4]], [])).toThrow("at least one question");
    });
    it("never takes a score from the request", () => {
        const sent = { ...a(P, [0]), score: 99, scoringMethod: "manual" };
        expect((0, SubmissionPreparation_1.prepareSubmission)(contents, [sent])).toEqual([{ question: P, response: [0] }]);
    });
});
