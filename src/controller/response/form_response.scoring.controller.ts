import { Response } from "express";
import { ReturnCode, SendResponse } from "../../utilities/helper";
import { ResponseValidationService } from "../../services/ResponseValidationService";
import { ResponseProcessingService } from "../../services/ResponseProcessingService";
import FormResponse, { UpdateResponseScoretype } from "../../model/Response.model";
import Form from "../../model/Form.model";
import { hasFormAccess, isValidObjectIdString } from "../../utilities/formHelpers";
import { Types } from "mongoose";
import { CustomRequest } from "../../types/customType";

export class FormResponseScoringController {
  public UpdateResponseScore = async (req: CustomRequest, res: Response) => {
    try {
      const validation = ResponseValidationService.validateRequest({
        req,
        res,
        requireFormId: false,
      });
      if (!validation.isValid || !validation.user?.sub) return;

      const { responseId, scores } = req.body as UpdateResponseScoretype;

      if (!responseId) {
        return res.status(400).json(ReturnCode(400, "Response ID is required"));
      }

      if (!scores || !Array.isArray(scores) || scores.length === 0) {
        return res
          .status(400)
          .json(
            ReturnCode(400, "Scores array is required and must not be empty"),
          );
      }

      for (const scoreEntry of scores) {
        if (!scoreEntry.questionId || scoreEntry.score === undefined) {
          return res
            .status(400)
            .json(
              ReturnCode(
                400,
                "Each score entry must have questionId and score",
              ),
            );
        }
      }

      const access = await ResponseValidationService.validateResponseAccess(
        responseId,
        validation.user.sub,
        res,
      );
      if (!access) return;

      const result = await ResponseProcessingService.updateResponseScores({
        responseId,
        scores,
      });

      SendResponse.success(res, result, "Scores updated successfully");
    } catch (error) {
      console.error("Update Response Score Error:", error);
      SendResponse.error(res, "Failed To Update Score");
    }
  };

  public UpdateQuestionScore = async (req: CustomRequest, res: Response) => {
    try {
      const validation = ResponseValidationService.validateRequest({
        req,
        res,
        requireFormId: false,
      });
      if (!validation.isValid || !validation.user?.sub) return;

      const { responseId, questionId, score } = req.body;

      if (!responseId || !questionId || score === undefined) {
        return res
          .status(400)
          .json(
            ReturnCode(400, "Response ID, question ID, and score are required"),
          );
      }

      const access = await ResponseValidationService.validateResponseAccess(
        responseId,
        validation.user.sub,
        res,
      );
      if (!access) return;

      await ResponseProcessingService.updateResponseScores({
        responseId,
        scores: [{ questionId, score: Number(score) }],
      });

      res
        .status(200)
        .json(ReturnCode(200, "Question score updated successfully"));
    } catch (error) {
      console.error("Update Question Score Error:", error);
      res.status(500).json(ReturnCode(500, "Failed to update question score"));
    }
  };

  public BatchUpdateScores = async (req: CustomRequest, res: Response) => {
    try {
      const validation = ResponseValidationService.validateRequest({
        req,
        res,
        requireFormId: false,
      });
      if (!validation.isValid || !validation.user?.sub) return;

      const { updates } = req.body;

      if (!updates || !Array.isArray(updates) || updates.length === 0) {
        return res
          .status(400)
          .json(ReturnCode(400, "Updates array is required"));
      }

      for (const update of updates) {
        if (
          !update.responseId ||
          (!update.scores && typeof update.score !== "number")
        ) {
          return res
            .status(400)
            .json(
              ReturnCode(
                400,
                "Each update must have responseId and either scores array or score number",
              ),
            );
        }
        if (
          update.scores &&
          (!Array.isArray(update.scores) || update.scores.length === 0)
        ) {
          return res
            .status(400)
            .json(ReturnCode(400, "Scores must be a non-empty array"));
        }
      }

      const responseIds: unknown[] = updates.map((u) => u.responseId);
      if (!responseIds.every((id) => isValidObjectIdString(id as string))) {
        return res.status(400).json(ReturnCode(400, "Invalid response ID"));
      }

      // Every response must belong to a form this user can access, not just
      // the first one
      const formIds = await FormResponse.distinct("formId", {
        _id: { $in: responseIds as string[] },
      });
      const forms = await Form.find({ _id: { $in: formIds } })
        .select("user owners editors")
        .lean();
      const userId = new Types.ObjectId(validation.user.sub);
      if (
        forms.length !== formIds.length ||
        !forms.every((form) => hasFormAccess(form as any, userId))
      ) {
        return res
          .status(403)
          .json(
            ReturnCode(403, "Access denied to update scores for this form"),
          );
      }

      const result =
        await ResponseProcessingService.batchUpdateResponseScores(updates);

      res.status(200).json({
        ...ReturnCode(200, "Batch update completed"),
        data: result,
      });
    } catch (error) {
      console.error("Batch Update Scores Error:", error);
      res.status(500).json(ReturnCode(500, "Failed to batch update scores"));
    }
  };
}

export default new FormResponseScoringController();
