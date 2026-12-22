import { Types } from "mongoose";
import FormResponse, {
  ResponseSetType,
  FormResponseType,
  ScoringMethod,
  RespondentType,
  SubmitionProcessionReturnType,
  ResponseCompletionStatus,
  ResponseAnswerType,
  UpdateResponseScoretype,
} from "../model/Response.model";
import Content, { ContentType, QuestionType } from "../model/Content.model";
import Form, { FormType, returnscore } from "../model/Form.model";
import SolutionValidationService from "./ResponseContentValidationService";
import EmailService from "./EmailService";
import User from "../model/User.model";
import { RespondentTrackingService } from "./RespondentTrackingService";
import { CustomRequest } from "../types/customType";
import {
  applySharedScores,
  applySplitScoreParents,
  calculateResponseTotal,
  mirrorSharedScoreEdits,
  setSplitScores,
} from "./ConditionalScoringService";

interface ValidateResultReturnType {
  errormess?: string;
  content?: string;
}

interface AddScoreReturnType {
  response: Array<ResponseSetType>;
  isNonScore?: boolean;
  isNeedManuallyScore?: boolean;
  hasUnansweredScoredQuestion?: boolean;
}

export interface ProcessNormalFormSubmissionType extends FormResponseType {
  req: CustomRequest;
}

export class ResponseProcessingService {
  static async processNormalFormSubmission(
    responseData: ProcessNormalFormSubmissionType,
  ) {
    const { formId, responseset, respondentEmail, respondentName } =
      responseData;
    const form = await Form.findById(formId).select("_id setting").lean();

    if (!form) throw new Error("Form not found");

    if (form.setting?.email && !respondentEmail) {
      throw new Error("Email is required for this form");
    }
    let isUser: Types.ObjectId | undefined = undefined;

    if (respondentEmail) {
      isUser = (await User.findOne({ email: respondentEmail }))?._id;
    }

    //Verify if user already responded for single response form
    if (form.setting?.submitonce) {
      const trackingResult =
        await RespondentTrackingService.checkRespondentExists(responseData);

      if (trackingResult.hasResponded) {
        throw new Error("Form already submitted");
      }
    }

    //Check response format

    const contents = await Content.find({ formId: formId }).lean();

    contents.forEach((question) => {
      const response = responseset.find(
        (i) => i.question === question._id.toString(),
      );

      //Verify required question
      if (question.require) {
        if (
          !response ||
          SolutionValidationService.isAnswerisempty(
            response.response as ResponseAnswerType,
          )
        )
          throw new Error("Require");
      }

      if (!response) {
        throw new Error("Question not found");
      }
      const toverify = SolutionValidationService.validateAnswerFormat(
        question.type,
        response.response as ResponseAnswerType,
        question,
      );

      if (!toverify.isValid) throw new Error("Format");
    });

    //Save response

    await FormResponse.create({
      formId: new Types.ObjectId(formId),
      responseset,
      submittedAt: new Date(),
      completionStatus: ResponseCompletionStatus.completed,
      respondentFingerprint: responseData.respondentFingerprint,
      deviceInfo: responseData.deviceInfo,
      respondentIP: responseData.respondentIP,
      fingerprintStrength: responseData.fingerprintStrength,
      ...(form.setting?.email && {
        respondentEmail,
        respondentName,
        respondentType: isUser ? RespondentType.user : RespondentType.guest,
      }),
      userId: isUser,
      completionTime: responseData.completionTime,
    });

    return {
      message: "Form Submitted",
    };
  }

  /** Process Quiz Type Form
   * @description
   * - Validate Responses
   * - Add Score
   * - Send Copy of Response
   * - Save Response to DB
   */
  static async processFormSubmission(
    submissionData: Partial<FormResponseType>,
    form: FormType,
  ): Promise<SubmitionProcessionReturnType | null> {
    const { formId, responseset, respondentEmail, respondentName } =
      submissionData;

    if (
      !responseset ||
      responseset.length === 0 ||
      (form.setting?.email && !respondentEmail)
    ) {
      return null;
    }

    const user = await User.findOne({
      email: submissionData.respondentEmail,
    })
      .lean()
      .select("_id email");

    //Score calculate process

    let scoredResponses: ResponseSetType[] = [];
    let totalScore = 0;
    let isAutoScored = false;
    let isNonScore = false;
    let hasUnansweredScoredQuestion = false;

    if (form.setting?.returnscore === returnscore.partial) {
      const addscore = await this.addScore(responseset);
      isAutoScored = true;
      isNonScore = addscore.isNonScore || false;
      hasUnansweredScoredQuestion =
        addscore.hasUnansweredScoredQuestion || false;
      scoredResponses = addscore.response;
    } else {
      const contents = await Content.find({ formId: formId }).lean();

      contents.forEach((question) => {
        const response = responseset?.find((i) =>
          question._id.equals(i.question as never),
        );

        //Verify required question
        if (question.require) {
          if (
            !response ||
            SolutionValidationService.isAnswerisempty(
              response.response as ResponseAnswerType,
            )
          )
            throw new Error("Require");
        }

        if (!response) {
          throw new Error("Question not found");
        }
        const toverify = SolutionValidationService.validateAnswerFormat(
          question.type,
          response.response as ResponseAnswerType,
          question,
        );

        if (!toverify.isValid) throw new Error("Format");
      });
    }

    // Conditional questions: shared or split scores, and children counted
    // inside their parent rather than on top of it
    const allFormQuestions =
      scoredResponses.length > 0 ? await Content.find({ formId }).lean() : [];
    if (isAutoScored && scoredResponses.length > 0) {
      scoredResponses = applySharedScores(
        applySplitScoreParents(scoredResponses, allFormQuestions),
        allFormQuestions,
      );
      setSplitScores(scoredResponses, allFormQuestions);
    }
    totalScore = calculateResponseTotal(scoredResponses, allFormQuestions);

    //?Condition question extraScore procession
    let extraScore: number | undefined;
    if (isAutoScored && scoredResponses.length > 0) {
      const extraScoreQIds = new Set<string>();
      for (const q of allFormQuestions) {
        if (!q.parentcontent) continue;
        const parentQ = allFormQuestions.find(
          (p) => p._id.toString() === (q.parentcontent!.qId?.toString() ?? ""),
        );

        //Extract extraScore question with parentQuestion flag isBonusScore
        if (parentQ && parentQ.isBonusScore && (parentQ.score ?? 0) === 0) {
          extraScoreQIds.add(q._id.toString());
        }
      }
      if (extraScoreQIds.size > 0) {
        const scoredEntries = scoredResponses.filter(
          (i) => typeof i.score === "number" && (i.score as number) > 0,
        );
        const baseScore = Math.min(
          calculateResponseTotal(
            scoredResponses,
            allFormQuestions,
            extraScoreQIds,
          ),
          form.totalscore ?? 0,
        );
        const extra = scoredEntries
          .filter((i) => extraScoreQIds.has(i.question.toString()))
          .reduce((s, r) => s + (r.score ?? 0), 0);
        totalScore = baseScore;
        if (extra > 0) extraScore = extra;
      }
    }

    //Assign status to response
    let completionStatus = ResponseCompletionStatus.submitted;
    if (isAutoScored) {
      const hasManualScoring = scoredResponses.some(
        (i) => i.scoringMethod === ScoringMethod.MANUAL,
      );
      if (!hasManualScoring)
        completionStatus = ResponseCompletionStatus.completed;
    }

    // Create response data
    const responseData: Partial<FormResponseType> = {
      formId: new Types.ObjectId(formId),
      responseset: scoredResponses,
      maxScore: form.totalscore,
      totalScore,
      extraScore,
      submittedAt: new Date(),
      completionStatus: completionStatus,
      respondentType: user ? RespondentType.user : RespondentType.guest,
      respondentEmail: user ? user.email : respondentEmail,
      respondentName: respondentName,
      respondentFingerprint: submissionData.respondentFingerprint,
      deviceInfo: submissionData.deviceInfo,
      respondentIP: submissionData.respondentIP,
      fingerprintStrength: submissionData.fingerprintStrength,
      userId: user?._id,
      completionTime: submissionData.completionTime,
    };

    if (user?._id) {
      responseData.userId = new Types.ObjectId(user._id);
    }

    const savedResponse = await FormResponse.create(responseData);

    // Send results email if auto-scored
    if (isAutoScored && respondentEmail && !isNonScore) {
      const emailService = new EmailService();
      const email = user ? user.email : respondentEmail;
      if (email) {
        await emailService.sendResponseResults({
          to: email,
          formTitle: form.title,
          totalScore,
          maxScore: form.totalscore || 0,
          responseId: savedResponse._id.toString(),
          isAutoScored: true,
        });
      }
    }

    const isHavePartialScore = scoredResponses.some(
      (i) => i.scoringMethod === ScoringMethod.MANUAL,
    );

    let message: string;
    if (!isAutoScored) {
      message = "Score will be return by form owner";
    } else if (isHavePartialScore && hasUnansweredScoredQuestion) {
      message =
        "Some questions were left unanswered and could not be auto-scored. This is not your final score — the form owner will review and complete your score.";
    } else if (isHavePartialScore) {
      message =
        "Totalscore is partial only might change when form owner return your score.";
    } else {
      message = "This your final score";
    }

    const isManualScoring = form.setting?.returnscore === returnscore.manual;

    return {
      isNonScore,
      totalScore: isManualScoring ? undefined : totalScore,
      extraScore: isManualScoring ? undefined : extraScore,
      respondentEmail,
      responseId: savedResponse._id.toString(),
      maxScore: form.totalscore || 0,
      message: isManualScoring
        ? "Score will be returned by form owner after review."
        : message,
      isScoreReleased: !isManualScoring,
      isComplete: isManualScoring
        ? false
        : completionStatus === ResponseCompletionStatus.completed,
      hasUnansweredScoredQuestion,
    };
  }

  /**
   *Add Score Method
   *@description
   * - Verify answer format
   * - All questions must have score and answer key to autoscored else isNonScore will be true
   * - Only avaliable if form returntype is PARTIAL
   */
  static async addScore(
    response: Array<ResponseSetType>,
  ): Promise<AddScoreReturnType> {
    if (response.length === 0) {
      return { response };
    }
    try {
      //Fetch all content responsible in the qids
      const content = await Content.find({
        _id: {
          $in: response.map((i) => new Types.ObjectId(i.question as string)),
        },
      }).lean();

      if (content.length === 0) {
        return { response };
      }

      let result: Array<ResponseSetType> = [];
      let hasAnyScore = false;
      let hasUnansweredScoredQuestion = false;

      //Scoring process
      for (let i = 0; i < content.length; i++) {
        const question = content[i];
        const userresponse = response.find((resp) =>
          question._id.equals(resp.question as string),
        );

        if (!userresponse) {
          throw new Error("Question not found");
        }

        //Verify requried question
        if (question.require) {
          if (
            !userresponse ||
            SolutionValidationService.isAnswerisempty(
              userresponse.response as ResponseAnswerType,
            )
          ) {
            throw new Error("Require");
          }
        }

        const isEmpty = SolutionValidationService.isAnswerisempty(
          userresponse.response as ResponseAnswerType,
        );

        // Only validate format when there is an answer
        if (!isEmpty) {
          const isVerify = SolutionValidationService.validateAnswerFormat(
            question.type,
            userresponse.response as ResponseAnswerType,
            question,
          );

          if (!isVerify.isValid) {
            throw new Error(isVerify.errors.join("||"));
          }
        }

        const maxScore = question.score || 0;

        // Track if any question has a score
        if (maxScore > 0) {
          hasAnyScore = true;
        }

        if (isEmpty && maxScore > 0 && question.answer?.answer !== undefined) {
          hasUnansweredScoredQuestion = true;
          result.push({
            ...userresponse,
            score: 0,
            scoringMethod: ScoringMethod.MANUAL,
          });
        }
        //Automically Score All Scoreable Questions
        else if (
          !isEmpty &&
          question.answer &&
          question.answer?.answer !== undefined
        ) {
          const partialScored =
            SolutionValidationService.calculateResponseScore(
              userresponse.response as ResponseAnswerType,
              question.answer.answer,
              question.type,
              maxScore,
            );

          result.push({
            ...userresponse,
            score: partialScored,
            scoringMethod: ScoringMethod.AUTO,
          });
        }
        //If unscoreable mark to score manually
        else
          result.push({
            ...userresponse,
            score: undefined,
            scoringMethod: ScoringMethod.MANUAL,
          });
      }

      // isNonScore is true when NO questions have scores (all maxScore = 0)
      const isNonScore = !hasAnyScore;
      const isNeedManuallyScore = result.some(
        (i) => i.scoringMethod === ScoringMethod.MANUAL,
      );
      return {
        response: result,
        isNonScore,
        isNeedManuallyScore,
        hasUnansweredScoredQuestion,
      };
    } catch (error) {
      console.error("AddScore Error:", error);
      throw error;
    }
  }

  static async updateResponseScores({
    responseId,
    scores,
  }: UpdateResponseScoretype) {
    // Validate input
    if (!scores || !Array.isArray(scores) || scores.length === 0) {
      throw new Error("Invalid scores data");
    }

    const response = await FormResponse.findById(responseId).select(
      "responseset totalScore maxScore formId",
    );

    if (!response) {
      throw new Error("Response not found");
    }

    const formContents = await Content.find({ formId: response.formId })
      .select("_id score isBonusScore useChildScoreSum useSharedScore isStrictSharedScore parentcontent")
      .lean();

    const [questionScoreMap, questionCommentMap] = [
      new Map(scores.map((s) => [s.questionId.toString(), s.score])),
      new Map(scores.map((c) => [c.questionId.toString(), c.comment])),
    ];

    let updatedCount = 0;

    response.responseset.forEach((responseItem) => {
      const questionId =
        typeof responseItem.question === "string"
          ? responseItem.question
          : (responseItem.question as Types.ObjectId).toString();

      const newScore = questionScoreMap.get(questionId);
      const newComment = questionCommentMap.get(questionId);

      if (newScore !== undefined || newComment) {
        if (newScore !== undefined) {
          responseItem.score = newScore;
          responseItem.scoringMethod = ScoringMethod.MANUAL;
        }
        if (newComment) responseItem.comment = newComment;
        updatedCount++;
      }
    });

    if (updatedCount === 0) {
      return {
        success: true,
        message: "No matching questions found to update",
      };
    }

    // A shared score is one score for the parent and its answered children
    const editedScores = new Map<string, number>();
    for (const [questionId, score] of questionScoreMap) {
      if (typeof score === "number") editedScores.set(questionId, score);
    }
    mirrorSharedScoreEdits(response.responseset, formContents, editedScores);
    setSplitScores(response.responseset, formContents);
    response.markModified("responseset");

    const updatedTotalScore = calculateResponseTotal(
      response.responseset,
      formContents,
    );
    response.totalScore = updatedTotalScore;
    response.completionStatus = ResponseCompletionStatus.completed;

    await response.save({ validateBeforeSave: false });

    return {
      success: true,
      updatedScores: updatedCount,
      totalScore: updatedTotalScore,
    };
  }

  static async batchUpdateResponseScores(
    updates: Array<{
      responseId: string;
      scores?: Array<{ questionId: string; score: number; comment?: string }>;
      score?: number;
    }>,
  ) {
    const results = await Promise.allSettled(
      updates.map(async (update) => {
        if (update.scores && Array.isArray(update.scores) && update.scores.length > 0) {
          return this.updateResponseScores({
            responseId: update.responseId,
            scores: update.scores,
          });
        } else if (typeof update.score === "number") {
          const result = await FormResponse.updateOne(
            { _id: update.responseId },
            {
              $set: {
                totalScore: update.score,
                completionStatus: ResponseCompletionStatus.completed,
              },
            },
          );
          if (result.matchedCount === 0) throw new Error("Response not found");
          return { success: true, totalScore: update.score };
        } else {
          throw new Error("Either scores array or total score must be provided");
        }
      }),
    );

    const successful = results.filter((r) => r.status === "fulfilled").length;
    const failed = results.filter((r) => r.status === "rejected").length;

    return {
      success: failed === 0,
      total: updates.length,
      successful,
      failed,
      results: results.map((r, idx) => ({
        responseId: updates[idx].responseId,
        status: r.status,
        data: r.status === "fulfilled" ? r.value : undefined,
        error: r.status === "rejected" ? r.reason?.message : undefined,
      })),
    };
  }

  static async recalculateResponseTotalScore(responseId: string) {
    const response = await FormResponse.findById(responseId).select(
      "responseset totalScore formId",
    );

    if (!response) {
      throw new Error("Response not found");
    }

    const formContents = await Content.find({ formId: response.formId })
      .select("_id score isBonusScore useChildScoreSum useSharedScore isStrictSharedScore parentcontent")
      .lean();
    const calculatedTotal = calculateResponseTotal(
      response.responseset,
      formContents,
    );

    if (calculatedTotal !== response.totalScore) {
      response.totalScore = calculatedTotal;
      await response.save({ validateBeforeSave: false });

      return {
        success: true,
        previousTotal: response.totalScore,
        newTotal: calculatedTotal,
        corrected: true,
      };
    }

    return {
      success: true,
      totalScore: calculatedTotal,
      corrected: false,
    };
  }

  private static deepEqual(a: any, b: any): boolean {
    if (a === b) return true;
    if (typeof a !== "object" || typeof b !== "object" || !a || !b)
      return false;

    const keysA = Object.keys(a);
    const keysB = Object.keys(b);

    if (keysA.length !== keysB.length) return false;

    return keysA.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(b, key) &&
        this.deepEqual(a[key], b[key]),
    );
  }

  private static validateResponset({
    responseSet,
    questionSet,
  }: {
    responseSet: Array<ResponseSetType>;
    questionSet: Array<ContentType>;
  }): ValidateResultReturnType | boolean {
    if (responseSet.length === 0 || questionSet.length === 0) {
      return { errormess: "No responses or questions found" };
    }

    for (let i = 0; i < responseSet.length; i++) {
      const response = responseSet[i];
      const question = questionSet.find(
        (i) => i._id?.toString() === response.question.toString(),
      );

      //If one of the response question is not found in the question set, return error reponse should alway have response question
      if (!question) {
        return { errormess: "Response format is inccorect" };
      }

      //Required Question

      const isRequired = question.require || false;
      if (isRequired) {
        const isEmptyResponse =
          response.response === null ||
          response.response === undefined ||
          (typeof response.response === "string" &&
            response.response.trim() === "") ||
          (Array.isArray(response.response) && response.response.length === 0);
        if (isEmptyResponse) {
          return {
            errormess: "Missing required question",
          };
        }

        //Verify if the response type matches the question type
        const validationResult = this.validateResponseType(response, question);
        if (validationResult !== true) {
          return validationResult;
        }
      }
    }

    return true;
  }

  private static validateResponseType(
    response: ResponseSetType,
    question: ContentType,
  ): ValidateResultReturnType | boolean {
    const { type } = question;
    const responseValue = response.response;

    switch (type) {
      case QuestionType.Text:
      case QuestionType.ShortAnswer:
      case QuestionType.Paragraph:
      case QuestionType.Date:
        if (typeof responseValue !== "string") {
          return {
            errormess: `Invalid response type for ${type} question. Expected string.`,
          };
        }
        break;

      case QuestionType.Number:
        if (typeof responseValue !== "number") {
          return {
            errormess: `Invalid response type for ${type} question. Expected number.`,
          };
        }
        break;

      case QuestionType.MultipleChoice:
      case QuestionType.Selection:
        if (
          typeof responseValue !== "string" &&
          typeof responseValue !== "number"
        ) {
          return {
            errormess: `Invalid response type for ${type} question. Expected string or number.`,
          };
        }
        break;

      case QuestionType.CheckBox:
        if (!Array.isArray(responseValue)) {
          return {
            errormess:
              "Invalid response type for checkbox question. Expected array.",
          };
        }
        break;

      case QuestionType.RangeDate:
        if (
          !Array.isArray(responseValue) ||
          responseValue.length !== 2 ||
          !responseValue.every(
            (val) =>
              typeof val === "string" || (val && typeof val === "object"),
          )
        ) {
          return {
            errormess:
              "Invalid response type for date range question. Expected array of 2 dates.",
          };
        }
        break;

      case QuestionType.RangeNumber:
        if (
          !Array.isArray(responseValue) ||
          responseValue.length !== 2 ||
          !responseValue.every((val) => typeof val === "number")
        ) {
          return {
            errormess:
              "Invalid response type for number range question. Expected array of 2 numbers.",
          };
        }
        break;

      default:
        // For any other question types, allow any response
        break;
    }

    return true;
  }

  /**
   * Validates form submission data before processing
   */
  static async validateFormSubmission(submissionData: {
    formId: string;
    responseset: ResponseSetType[];
    userId?: string;
    respondentEmail?: string;
    respondentName?: string;
  }): Promise<ValidateResultReturnType | boolean> {
    const { formId, responseset } = submissionData;

    const form = await Form.findById(formId);
    if (!form) {
      return { errormess: "Form not found" };
    }

    if (!form.setting?.acceptResponses) {
      return { errormess: "Form is no longer accepting responses" };
    }

    const questions = await Content.find({ formId }).lean();
    if (!questions || questions.length === 0) {
      return { errormess: "No questions found for this form" };
    }

    // Validate response set
    const validationResult = this.validateResponset({
      responseSet: responseset,
      questionSet: questions,
    });

    return validationResult;
  }

  static async checkExistingResponse(
    formId: string,
    userId?: string,
    guestEmail?: string,
  ): Promise<any> {
    const query: any = { formId };

    if (userId) {
      query.userId = new Types.ObjectId(userId);
    } else if (guestEmail) {
      query["guest.email"] = guestEmail;
    } else {
      return null;
    }

    return await FormResponse.findOne(query).lean();
  }

  static async getFormMaxScore(formId: string): Promise<number> {
    const questions = await Content.find({ formId }).select("score").lean();
    return questions.reduce(
      (total, question) => total + (question.score || 0),
      0,
    );
  }

  static async getResponseStatistics(formId: string) {
    const totalResponses = await FormResponse.countDocuments({ formId });
    const completedResponses = await FormResponse.countDocuments({
      formId,
      completionStatus: ResponseCompletionStatus.completed,
    });

    const responses = await FormResponse.find({ formId })
      .select("totalScore")
      .lean();
    const scores = responses.map((r) => r.totalScore || 0);

    const averageScore =
      scores.length > 0
        ? scores.reduce((sum, score) => sum + score, 0) / scores.length
        : 0;

    const maxScore = scores.length > 0 ? Math.max(...scores) : 0;
    const minScore = scores.length > 0 ? Math.min(...scores) : 0;

    return {
      totalResponses,
      completedResponses,
      completionRate:
        totalResponses > 0 ? (completedResponses / totalResponses) * 100 : 0,
      averageScore,
      maxScore,
      minScore,
    };
  }
}
