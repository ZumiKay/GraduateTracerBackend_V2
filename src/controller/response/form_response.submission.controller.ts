import { Response } from "express";
import {
  AddQuestionNumbering,
  ReturnCode,
  SendResponse,
} from "../../utilities/helper";
import Zod from "zod";
import { Types } from "mongoose";
import Form, { FormType, TypeForm } from "../../model/Form.model";
import {
  ProcessNormalFormSubmissionType,
  ResponseProcessingService,
} from "../../services/ResponseProcessingService";
import { RespondentTrackingService } from "../../services/RespondentTrackingService";
import { ResponseQueryService } from "../../services/ResponseQueryService";
import Formsession from "../../model/Formsession.model";
import {
  FormResponseType,
  ResponseSetType,
  SubmitionProcessionReturnType,
} from "../../model/Response.model";
import {
  GetPublicFormDataTyEnum,
  GetPublicFormDataType,
} from "../../middleware/User.middleware";
import { CustomRequest } from "../../types/customType";
import { NotificationController } from "../utils/notification.controller";
import { FingerprintService } from "../../utilities/fingerprint";
import { getClearCookieOptions } from "../../utilities/cookieHelper";
import {
  getLastQuestionIdx,
  hasFormAccess,
  isValidObjectIdString,
} from "../../utilities/formHelpers";
import Content from "../../model/Content.model";
import { SubmissionError } from "../../services/SubmissionPreparation";

export interface SubmitResponseBodyType {
  responseSet?: Array<ResponseSetType>;
  respondentEmail?: string;
  respondentName?: string;
}

export class FormResponseSubmissionController {
  static publicSubmitValidate = Zod.object({
    body: Zod.object({
      formId: Zod.string().min(1, "Form is required"),
      respondentEmail: Zod.email().optional(),
      respondentName: Zod.string().optional(),
    }),
  });

  public SubmitFormResponse = async (req: CustomRequest, res: Response) => {
    const submissionId = `submission_${Date.now()}_${Math.random()
      .toString(36)
      .substring(2, 11)}`;

    try {
      const validationResult = this.validateSubmissionInput(req.body);
      if (!validationResult.isValid) {
        return res.status(400).json({
          ...ReturnCode(400, validationResult.message),
          validationErrors: validationResult.errors,
          submissionId,
        });
      }

      const { responseSet = [], respondentName: bodyName } =
        req.body as SubmitResponseBodyType;

      const { formId } = req.params as { formId: string };

      const form = await Form.findById(formId)
        .select("setting type title totalscore")
        .lean();

      if (!form) {
        return res.status(404).json(ReturnCode(404, "Form not found"));
      }

      //Verified FormSession
      const session = req.formsession?.sub
        ? await Formsession.findOne({
            session_id: req.formsession.sub,
            form: formId,
          })
            .select("respondentEmail respondentName")
            .lean()
        : null;

      if (form.setting?.email && !session?.respondentEmail) {
        return res.status(401).json(ReturnCode(401, "Please log in to submit"));
      }

      const respondentEmail = session?.respondentEmail;
      const respondentName =
        session?.respondentName ??
        (typeof bodyName === "string" ? bodyName : undefined);

      //Prepare submission data
      let submissionDataWithTracking: ProcessNormalFormSubmissionType;

      const baseSubmissionData: Partial<FormResponseType> = {
        formId: new Types.ObjectId(formId),
        responseset: responseSet,
        respondentEmail,
        respondentName,
      };

      submissionDataWithTracking =
        RespondentTrackingService.createSubmissionWithTracking(
          baseSubmissionData,
          req,
        );

      // Answering again is only blocked on submit-once forms
      const checkResponseExist = form.setting?.submitonce
        ? await RespondentTrackingService.checkRespondentExists(
            submissionDataWithTracking,
          )
        : undefined;

      if (checkResponseExist?.hasResponded) {
        return SendResponse.badRequest(res, "Form already submitted", {
          isResponded: true,
        });
      }

      let result: Partial<SubmitionProcessionReturnType | null>;
      try {
        //Quiz type process
        if (form.type === TypeForm.Quiz) {
          result = await ResponseProcessingService.processFormSubmission(
            submissionDataWithTracking,
            form,
          );
        }
        //Normal type process
        else {
          result = await ResponseProcessingService.processNormalFormSubmission(
            submissionDataWithTracking,
          );
        }
      } catch (processingError) {
        if (processingError instanceof SubmissionError) {
          return res.status(400).json({
            ...ReturnCode(400, processingError.message),
            submissionId,
          });
        }

        console.error(
          `[${submissionId}] Error during form processing:`,
          processingError,
        );

        return res.status(500).json({
          ...ReturnCode(500, "Failed to process form submission"),
          error:
            processingError instanceof Error
              ? processingError.message
              : "Unknown processing error",
        });
      }

      //Loggout current user for submitonce form
      if (form.setting?.submitonce && req.formsession) {
        if (process.env.USE_NGROK === "true") {
          const clearOpts = getClearCookieOptions({ sameSite: "strict" });
          res.clearCookie(
            process.env.ACCESS_RESPONDENT_COOKIE as string,
            clearOpts,
          );
          res.clearCookie(process.env.RESPONDENT_COOKIE as string, clearOpts);
        } else {
          res.clearCookie(process.env.ACCESS_RESPONDENT_COOKIE as string);
          res.clearCookie(process.env.RESPONDENT_COOKIE as string);
        }
        await Formsession.deleteOne({ session_id: req.formsession.sub });
      }

      //Create Notification for formOwner
      if (!result || !result.responseId) {
        throw new Error("Failed to submit the form");
      }

      // The response is already saved, so a notification problem must not fail it
      try {
        await NotificationController.NotifyNewResponse(
          formId,
          result.responseId,
          {
            name: respondentName,
            email: respondentEmail,
          },
        );
      } catch (notifyError) {
        console.error(
          `[${submissionId}] Notify new response error:`,
          notifyError,
        );
      }

      return res.status(200).json({
        ...ReturnCode(200, "Form submitted successfully"),
        data: result,
        submissionId,
        meta: {
          formId,
          formType: form.type,
          submittedAt: new Date().toISOString(),
        },
      });
    } catch (error) {
      if (error instanceof Error) {
        //Catch validation error
        if (error.name === "ValidationError") {
          return res.status(400).json({
            ...ReturnCode(400, "Invalid data provided"),
            submissionId,
            error: error.message,
          });
        }

        //Handle timeout error
        if (
          error.message.includes("timeout") ||
          error.name === "TimeoutError"
        ) {
          return res.status(408).json({
            code: 408,
            message: "Request timeout - please try again",
            submissionId,
          });
        }
      }

      //Critical Error
      return res.status(500).json({
        ...ReturnCode(
          500,
          "An unexpected error occurred during form submission",
        ),
        submissionId,
        timestamp: new Date().toISOString(),
        supportMessage:
          "Please contact support with the submission ID if this problem persists",
      });
    }
  };

  private validateSubmissionInput(body: SubmitResponseBodyType): {
    isValid: boolean;
    message: string;
    errors: string[];
  } {
    const errors: string[] = [];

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
    } else if (!Array.isArray(responseSet)) {
      errors.push("Response set must be an array");
    } else if (responseSet.length === 0) {
      errors.push("At least one response is required");
    } else {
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

    if (
      respondentName &&
      (typeof respondentName !== "string" || respondentName.trim().length === 0)
    ) {
      errors.push("Respondent name must be a non-empty string if provided");
    }

    return {
      isValid: errors.length === 0,
      message: errors.length > 0 ? "Validation failed" : "Validation passed",
      errors,
    };
  }

  public async GetInititalFormData(formId: string, res: Response) {
    if (!formId) return res.status(400).json(ReturnCode(400));

    try {
      const formdata = await Form.findById(formId)
        .select("_id setting.acceptResponses")
        .exec();

      if (!formdata) {
        return res.status(404).json(ReturnCode(404));
      }

      return res.status(200).json({ data: formdata });
    } catch (error) {
      console.log("Get Initial Formdata", error);
      return res.status(500).json(ReturnCode(500));
    }
  }

  public GetPublicFormData = async (req: CustomRequest, res: Response) => {
    try {
      if (
        !process.env.REFRESH_TOKEN_COOKIE ||
        !process.env.ACCESS_TOKEN_COOKIE ||
        !process.env.RESPONDENT_COOKIE
      ) {
        throw new Error("Missing important Environment");
      }

      const { formId } = req.params;
      let { p, ty } = req.query as GetPublicFormDataType;

      const page = Number(p ?? "1");

      const isUserAlreadyAuthenticated = !!req.formsession;

      switch (ty) {
        case "initial": {
          const initialData = await Form.findById(formId)
            .select(
              "_id title type totalpage totalscore setting.email setting.acceptResponses setting.acceptGuest setting.submitonce",
            )
            .lean();

          if (!initialData || !initialData.setting?.acceptResponses) {
            return SendResponse.notFound(
              res,
              initialData ? "Form is closed" : "Form not found",
            );
          }

          //Check if the respondent already response. Forms that ask for an
          //email can only tell once the respondent has logged in.
          if (
            initialData.setting.submitonce &&
            (isUserAlreadyAuthenticated || !initialData.setting.email)
          ) {
            const respondentFingerPrint =
              FingerprintService.extractFingerprintFromRequest(req);
            const fingerprintHash = FingerprintService.generateFingerprint(
              respondentFingerPrint,
            );
            const trackingResult =
              await RespondentTrackingService.checkRespondentExists({
                formId: new Types.ObjectId(formId),
                ...(!isUserAlreadyAuthenticated
                  ? {
                      respondentFingerprint: fingerprintHash,
                      respondentIP: FingerprintService.getClientIP(req),
                      fingerprintStrength:
                        FingerprintService.getFingerprintStrength(
                          respondentFingerPrint,
                        ),
                    }
                  : {}),
                respondentEmail: isUserAlreadyAuthenticated
                  ? req.formsession?.access_payload?.email
                  : undefined,
              });

            if (trackingResult?.hasResponded) {
              return SendResponse.success(res, {
                ...initialData,
                isAuthenticated: true,
                isResponsed: trackingResult.hasResponded,
              });
            }
          }

          let isAuthenticated = false;

          if (initialData.setting?.email) {
            if (isUserAlreadyAuthenticated) {
              const formData = await ResponseQueryService.getPublicFormData(
                formId,
                page,
                req,
              );

              if (formData.contentValidation?.some((i) => !i.isValid)) {
                return SendResponse(res, 400, {
                  data: {
                    contentValidation: formData.contentValidation.filter(
                      (i) => !i.isValid,
                    ),
                  },
                });
              }

              return SendResponse.success(res, {
                ...initialData,
                isAuthenticated: true,
                isLoggedin: true,
                ...formData,
              });
            }
            isAuthenticated = false;
          } else {
            isAuthenticated = true;
          }

          return SendResponse.success(res, { ...initialData, isAuthenticated });
        }

        case "data": {
          if (!Types.ObjectId.isValid(formId)) {
            return res.status(400).json(ReturnCode(400, "Invalid form ID"));
          }

          const formData = await ResponseQueryService.getPublicFormData(
            formId,
            page,
            req,
          );

          if (formData.contentValidation?.some((i) => !i.isValid)) {
            return SendResponse(res, 400, {
              data: {
                contentValidation: formData.contentValidation.filter(
                  (i) => !i.isValid,
                ),
              },
            });
          }

          return res.status(200).json({
            ...ReturnCode(200),
            data: {
              ...formData,
              isAuthenticated: true,
              ...(req.formsession && { isLoggedIn: true }),
            },
          });
        }

        case GetPublicFormDataTyEnum.preview: {
          if (!req.user?.sub || !isValidObjectIdString(req.user?.sub)) {
            return SendResponse.unauthorized(res);
          }

          const isForm = await Form.findById(formId).lean();
          const isAccess = hasFormAccess(
            isForm as FormType,
            new Types.ObjectId(req.user.sub),
          );

          if (!isAccess) return SendResponse.forbidden(res);

          const contents = await Content.find({ formId, page })
            .select(
              "_id qIdx title type text multiple selection checkbox rangedate rangenumber date require page conditional parentcontent score",
            )
            .lean();

          const resultContents = contents.map((content) => ({
            ...content,
            parentcontent:
              content.parentcontent?.qId === content._id.toString()
                ? undefined
                : content.parentcontent,
            answer: undefined,
          }));

          const lastQuestionIdx = await getLastQuestionIdx(
            new Types.ObjectId(formId),
            page,
          );

          const numberedContents = AddQuestionNumbering({
            questions: resultContents,
            lastIdx: lastQuestionIdx,
          });

          return SendResponse.success(res, {
            ...isForm,
            contents: numberedContents,
            isAuthenticated: true,
          });
        }

        default:
          return SendResponse.badRequest(res);
      }
    } catch (error) {
      if (process.env.NODE_ENV === "DEV")
        console.error("Get Public Form Data Error:", error);
      if (error instanceof Error) {
        if (error.message === "You already submitted this form") {
          return SendResponse.badRequest(res, error.message);
        }
      }
      return SendResponse.error(res);
    }
  };
}

export default new FormResponseSubmissionController();
