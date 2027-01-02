import { ContentType, QuestionType } from "../model/Content.model";
import { ResponseAnswerType, ResponseSetType } from "../model/Response.model";
import { AddQuestionNumbering } from "../utilities/helper";
import { questionIdOf, wasChildShown } from "./ConditionalScoringService";
import SolutionValidationService from "./ResponseContentValidationService";

/** The respondent can fix this: its message is shown to them */
export class SubmissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SubmissionError";
  }
}

const isAnswered = (response?: ResponseSetType): boolean =>
  !!response &&
  !SolutionValidationService.isAnswerisempty(response.response as ResponseAnswerType);

/**
 * Checks a submission against the form's questions and returns the answers to
 * keep. Only questions the respondent could see count: display text, hidden
 * follow-ups and skipped optional questions are never an error, and answers to
 * hidden follow-ups or unknown questions are dropped. Only the question and
 * the answer are taken from the request, never a score.
 */
export const prepareSubmission = (
  contents: ContentType[],
  responseset: ResponseSetType[],
): ResponseSetType[] => {
  const questions = AddQuestionNumbering({
    questions: [...contents].sort(
      (a, b) => (a.page ?? 1) - (b.page ?? 1) || (a.qIdx ?? 0) - (b.qIdx ?? 0),
    ),
  });
  const questionById = new Map(questions.map((q) => [String(q._id), q] as const));
  const responseById = new Map(
    responseset.map((r) => [questionIdOf(r.question), r] as const),
  );

  const isVisible = (question: ContentType, seen = new Set<string>()): boolean => {
    const parentId = question.parentcontent?.qId?.toString();
    if (!parentId || parentId === String(question._id)) return true;
    const parent = questionById.get(parentId);
    if (!parent || seen.has(parentId)) return false;
    seen.add(parentId);
    return (
      wasChildShown(
        question,
        responseById.get(parentId),
        responseById.get(String(question._id)),
      ) && isVisible(parent, seen)
    );
  };

  const labelOf = (question: ContentType): string => {
    const isMultiPage = questions.some((q) => (q.page ?? 1) > 1);
    return `Question ${question.questionId}${isMultiPage ? ` (page ${question.page ?? 1})` : ""}`;
  };

  const missing: string[] = [];
  const invalid: string[] = [];
  const answers: ResponseSetType[] = [];

  for (const question of questions) {
    if (question.type === QuestionType.Text || !isVisible(question)) continue;

    const response = responseById.get(String(question._id));
    if (!response || !isAnswered(response)) {
      if (question.require) missing.push(labelOf(question));
      continue;
    }

    const { isValid } = SolutionValidationService.validateAnswerFormat(
      question.type,
      response.response as ResponseAnswerType,
      question,
    );
    if (!isValid) invalid.push(labelOf(question));
    else answers.push({ question: response.question, response: response.response });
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
