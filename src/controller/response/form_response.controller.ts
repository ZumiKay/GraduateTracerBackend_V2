
export { FormResponseQueryController } from "./form_response.query.controller";
export { FormResponseScoringController } from "./form_response.scoring.controller";
export { FormResponseSubmissionController } from "./form_response.submission.controller";
export { FormResponseUtilityController } from "./form_response.utility.controller";

import FormResponseQueryController from "./form_response.query.controller";
import FormResponseScoringController from "./form_response.scoring.controller";
import FormResponseSubmissionController from "./form_response.submission.controller";
import FormResponseUtilityController from "./form_response.utility.controller";

class FormResponseController {
  // Query methods
  public GetResponsesInfo = FormResponseQueryController.GetResponsesInfo;
  public GetResponsesWithFilters =
    FormResponseQueryController.GetResponsesWithFilters;
  public GetResponseByID = FormResponseQueryController.GetResponseByID;
  public DeleteResponse = FormResponseQueryController.DeleteResponse;
  public BulkDeleteResponses = FormResponseQueryController.BulkDeleteResponses;
  public GetFormAnalytics = FormResponseQueryController.GetFormAnalytics;
  public ExportAnalytics = FormResponseQueryController.ExportAnalytics;

  // Scoring methods
  public UpdateResponseScore =
    FormResponseScoringController.UpdateResponseScore;
  public UpdateQuestionScore =
    FormResponseScoringController.UpdateQuestionScore;
  public BatchUpdateScores = FormResponseScoringController.BatchUpdateScores;

  // Submission methods
  public GetFormForRespondent =
    FormResponseSubmissionController.GetPublicFormData;
  public SubmitFormResponse =
    FormResponseSubmissionController.SubmitFormResponse;

  // Utility methods
  public SendFormLinks = FormResponseUtilityController.SendFormLinks;
  public GenerateFormLink = FormResponseUtilityController.GenerateFormLink;
  public SendResponseCardEmail =
    FormResponseUtilityController.SendResponseCardEmail;
  public ExportResponsePDF = FormResponseUtilityController.ExportResponsePDF;
}

export default new FormResponseController();
export { FormResponseController };
