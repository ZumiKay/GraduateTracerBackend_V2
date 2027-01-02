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
import Content from "../model/Content.model";
import Form, { FormType, returnscore } from "../model/Form.model";
import SolutionValidationService from "./ResponseContentValidationService";
import EmailService from "./EmailService";
import User from "../model/User.model";
import { RespondentTrackingService } from "./RespondentTrackingService";
import { CustomRequest } from "../types/customType";
import { prepareSubmission } from "./SubmissionPreparation";
import {
  applySharedScores,
  applySplitScoreParents,
  calculateResponseTotal,
  mirrorSharedScoreEdits,
  setSplitScores,
} from "./ConditionalScoringService";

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

    //Check the answers against the questions the respondent could see
    const contents = await Content.find({ formId: formId }).lean();
    const answers = prepareSubmission(contents, responseset);

    //Save response

    const savedResponse = await FormResponse.create({
      formId: new Types.ObjectId(formId),
      responseset: answers,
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
      responseId: savedResponse._id.toString(),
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

    const allFormQuestions = await Content.find({ formId }).lean();
    const answers = prepareSubmission(allFormQuestions, responseset);

    // Without auto-scoring the answers are saved as they are, for the owner to score
    let scoredResponses: ResponseSetType[] = answers;
    let totalScore = 0;
    let isAutoScored = false;
    let isNonScore = false;
    let hasUnansweredScoredQuestion = false;

    if (form.setting?.returnscore === returnscore.partial) {
      const addscore = await this.addScore(answers);
      isAutoScored = true;
      isNonScore = addscore.isNonScore || false;
      hasUnansweredScoredQuestion =
        addscore.hasUnansweredScoredQuestion || false;
      scoredResponses = addscore.response;
    }

    // Conditional questions: shared or split scores, and children counted
    // inside their parent rather than on top of it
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
        // The response is already saved, so a mail problem must not fail it
        try {
          await emailService.sendResponseResults({
            to: email,
            formTitle: form.title,
            totalScore,
            maxScore: form.totalscore || 0,
            responseId: savedResponse._id.toString(),
            isAutoScored: true,
          });
        } catch (error) {
          console.error("Send response results error:", error);
        }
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
}
