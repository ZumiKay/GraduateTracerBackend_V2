import { Response } from "express";
import { ReturnCode, SendResponse } from "../../utilities/helper";
import { Types } from "mongoose";
import FormResponse from "../../model/Response.model";
import Form, { FormType } from "../../model/Form.model";
import { ResponseValidationService } from "../../services/ResponseValidationService";
import {
  ResponseFilterType,
  ResponseQueryService,
} from "../../services/ResponseQueryService";
import {
  hasFormAccess,
  isValidObjectIdString,
} from "../../utilities/formHelpers";
import { CustomRequest } from "../../types/customType";
import { FormOverViewAnalyticsService } from "../../services/ResponseAnalyticsService";

export class FormResponseQueryController {

  public GetResponsesInfo = async (req: CustomRequest, res: Response) => {
    if (!req.user) return res.status(403).json(ReturnCode(403));

    const { formId } = req.params as { formId: string };

    if (!formId || !isValidObjectIdString(formId))
      return res.status(400).json(ReturnCode(400));

    try {
      const form = await Form.findById(formId).select(
        "_id owners editors user",
      );

      const hasAccess = hasFormAccess(
        form as FormType,
        new Types.ObjectId(req.user.sub),
      );

      if (!hasAccess) return res.status(403).json(ReturnCode(403));

      const respondents = await FormResponse.aggregate([
        {
          $match: {
            formId: new Types.ObjectId(formId),
          },
        },
        {
          $sort: { submittedAt: -1 },
        },
        {
          $group: {
            _id: "$respondentEmail",
            count: { $sum: 1 },
            lastSubmitted: { $max: "$submittedAt" },
            respondentName: { $first: "$respondentName" },
          },
        },
        {
          $project: {
            _id: 0,
            respondentEmail: "$_id",
            respondentName: 1,
            responseCount: "$count",
            lastSubmitted: 1,
          },
        },
        {
          $sort: { lastSubmitted: -1 },
        },
      ]);

      return res.status(200).json({ ...ReturnCode(200), data: respondents });
    } catch (error) {
      console.log("Fetching respondentList", error);
      res.status(500).json(ReturnCode(500));
    }
  };

  public GetResponsesWithFilters = async (
    req: CustomRequest,
    res: Response,
  ) => {
    try {
      const validation = ResponseValidationService.validateRequest({
        req,
        res,
      });
      if (!validation.isValid || !validation.user?.sub) return;

      const form = await ResponseValidationService.validateFormAccess(
        validation.formId!,
        validation.user.sub,
        res,
      );
      if (!form) return;

      const filters: ResponseFilterType = {
        formId: validation.formId!,
        searchTerm: req.query.q as string,
        completionStatus: req.query.status as string,
        startDate: req.query.startD as string,
        endDate: req.query.endD as string,
        minScore: req.query.startS as string,
        maxScore: req.query.endS as string,
        email: req.query.email as string,
        sortBy: req.query.sortBy as string,
        sortOrder: req.query.sortOrder as string,
        page: validation.page!,
        limit: validation.limit!,
        id: validation.rid as string,
        userId: validation.uid as string,
        group: req.query.group as string,
      };

      const result =
        await ResponseQueryService.getResponsesWithFilters(filters);

      if (!result) {
        SendResponse.notFound(res, "Response not found");
        return;
      }

      SendResponse.success(res, result);
    } catch (error) {
      SendResponse.error(res, "Error occured");
    }
  };

  public GetResponseByID = async (req: CustomRequest, res: Response) => {
    const { id, formId } = req.params as { id: string; formId: string };
    if (!isValidObjectIdString(id) || !isValidObjectIdString(formId)) {
      SendResponse.badRequest(res);
      return;
    }
    if (!req.user?.sub) {
      SendResponse.unauthorized(res);
      return;
    }

    try {
      const form = await ResponseValidationService.validateFormAccess(
        formId,
        req.user.sub,
        res,
      );
      if (!form) return;

      const result = await ResponseQueryService.GetResponseById({ id, formId });

      if (!result) {
        SendResponse.notFound(res);
        return;
      }

      SendResponse.success(res, result);
    } catch (error) {
      SendResponse.error(res, "Can't Get Response");
    }
  };

  public DeleteResponse = async (req: CustomRequest, res: Response) => {
    try {
      const { responseId } = req.params;
      if (!req.user) return res.status(401).json(ReturnCode(401));
      if (!responseId) {
        return res.status(400).json(ReturnCode(400, "Response ID is required"));
      }

      const access = await ResponseValidationService.validateResponseAccess(
        responseId,
        req.user?.sub,
        res,
      );
      if (!access) return;

      await ResponseQueryService.deleteResponse(responseId);
      res.status(200).json(ReturnCode(200, "Response deleted successfully"));
    } catch (error) {
      console.error("Delete Response Error:", error);
      res.status(500).json(ReturnCode(500, "Failed to delete response"));
    }
  };

  public BulkDeleteResponses = async (req: CustomRequest, res: Response) => {
    try {
      const { responseIds, formId } = req.body;
      if (
        !responseIds ||
        !Array.isArray(responseIds) ||
        responseIds.length === 0
      ) {
        return res
          .status(400)
          .json(ReturnCode(400, "Response IDs array is required"));
      }

      if (!formId) {
        return res.status(400).json(ReturnCode(400, "Form ID is required"));
      }

      const isValidIds = responseIds.filter((id) => isValidObjectIdString(id));
      if (isValidIds.length === 0) {
        return res.status(400).json(ReturnCode(400, "Invalid Data"));
      }

      const form = await ResponseValidationService.validateFormAccess(
        formId,
        req.user?.sub as never,
        res,
      );
      if (!form) return;

      const result = await ResponseQueryService.bulkDeleteResponses(
        isValidIds,
        formId,
      );
      res.status(200).json({
        ...ReturnCode(200, "Responses deleted successfully"),
        data: result,
      });
    } catch (error) {
      console.error("Bulk Delete Responses Error:", error);
      if (error instanceof Error && error.message.includes("don't exist")) {
        return res.status(400).json(ReturnCode(400, error.message));
      }
      if (error instanceof Error && error.message.includes("Invalid")) {
        return res.status(400).json(ReturnCode(400, error.message));
      }
      res.status(500).json(ReturnCode(500, "Failed to delete responses"));
    }
  };

  public GetFormAnalytics = async (req: CustomRequest, res: Response) => {
    try {
      const validation = ResponseValidationService.validateRequest({
        req,
        res,
      });
      if (!validation.isValid || !validation.user?.sub) return;

      const { formId } = req.params;
      const { period = "7d" } = req.query;

      const form = await ResponseValidationService.validateFormAccess(
        formId,
        validation.user.sub,
        res,
      );
      if (!form) return;

      const analyticsData = await FormOverViewAnalyticsService.getFormAnalytics(
        formId,
        period as string,
      );

      res.status(200).json({ ...ReturnCode(200), data: analyticsData });
    } catch (error) {
      console.error("Get Form Analytics Error:", error);
      res.status(500).json(ReturnCode(500, "Failed to retrieve analytics"));
    }
  };

  public ExportAnalytics = async (req: CustomRequest, res: Response) => {
    try {
      const validation = ResponseValidationService.validateRequest({
        req,
        res,
        requireFormId: false,
      });
      if (!validation.isValid || !validation.user?.sub) return;

      const { formId } = req.params;
      const { format = "pdf" } = req.query;

      const form = await ResponseValidationService.validateFormAccess(
        formId,
        validation.user.sub,
        res,
      );
      if (!form) return;

      const analyticsData =
        await FormOverViewAnalyticsService.getFormAnalytics(formId);

      if (format === "csv") {
        const responses = await ResponseQueryService.getResponsesByFormId(
          formId,
          1,
          1000,
        );
        const csvData = FormOverViewAnalyticsService.generateCSVData(
          responses.responses,
        );

        res.setHeader("Content-Type", "text/csv");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${form.title}-analytics.csv"`,
        );
        res.send(csvData);
      } else {
        res
          .status(400)
          .json(ReturnCode(400, "Only CSV export is currently supported"));
      }
    } catch (error) {
      console.error("Export Analytics Error:", error);
      res.status(500).json(ReturnCode(500, "Failed to export analytics"));
    }
  };
}

export default new FormResponseQueryController();
