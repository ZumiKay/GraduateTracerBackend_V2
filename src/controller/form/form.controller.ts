import { Response } from "express";
import { ReturnCode } from "../../utilities/helper";
import Form, { FormType } from "../../model/Form.model";
import { CustomRequest } from "../../types/customType";
import { Types } from "mongoose";
import QuestionService from "../../services/Question.Service";
import Content from "../../model/Content.model";
import {
  hasFormAccess,
  isPrimaryOwner,
  validateFormRequest,
  buildBumpedPageVersions,
} from "../../utilities/formHelpers";
import { formCollaboration } from "../../services/FormCollaborationService";
export {
  ManageFormCollaborator,
  GetFormCollaborators,
  RemoveSelfFromForm,
  ChangePrimaryOwner,
  ConfirmOwnershipTransfer,
  CancelOwnershipTransfer,
  ResendPendingInvitation,
  DeletePendingCollaborator,
} from "./form.collaborator.controller";
export { GetFilledForm, GetFormDetails } from "./form.response.controller";
export { GetFilterForm } from "./form.query.controller";

/**
 * Fields a client may set when creating or editing a form. Everything else
 * (user, owners, editors, pending invites and transfers, scores, content) is
 * managed by the server; copying the request body would let an editor make
 * themselves the owner.
 */
const CLIENT_FORM_FIELDS = ["title", "type", "submittype", "requiredemail"] as const;
const CLIENT_SETTING_KEYS = new Set([
  "qcolor",
  "bg",
  "navbar",
  "text",
  "submitonce",
  "email",
  "returnscore",
  "autosave",
  "acceptResponses",
  "acceptGuest",
]);

const pickFormFields = (data: unknown): Record<string, unknown> => {
  const source = (data ?? {}) as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  for (const key of CLIENT_FORM_FIELDS) {
    if (source[key] !== undefined) picked[key] = source[key];
  }
  return picked;
};

const pickSettings = (setting: unknown): Record<string, unknown> => {
  if (!setting || typeof setting !== "object" || Array.isArray(setting)) return {};
  const picked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(setting)) {
    if (CLIENT_SETTING_KEYS.has(key)) picked[key] = value;
  }
  return picked;
};

export async function CreateForm(req: CustomRequest, res: Response) {
  const formdata = pickFormFields(req.body);
  const setting = pickSettings((req.body as FormType | undefined)?.setting);
  const user = req.user;

  if (!user) return res.status(401).json(ReturnCode(401, "Unauthorized"));

  try {
    const createdForm = await Form.create({
      ...formdata,
      ...(Object.keys(setting).length > 0 && { setting }),
      user: new Types.ObjectId(user.sub),
    });
    return res.status(201).json({
      ...ReturnCode(201, "Form Created"),
      data: { ...formdata, setting: createdForm.setting, _id: createdForm._id },
    });
  } catch (error: any) {
    console.error("Create Form Error:", error);
    return res.status(500).json(ReturnCode(500, "Failed to create form"));
  }
}

export async function EditForm(req: CustomRequest, res: Response) {
  const { _id, setting, ...rest } = (req.body?.data ?? {}) as FormType;
  const updateData = pickFormFields(rest);
  const user = req.user;

  if (!user) return res.status(401).json(ReturnCode(401, "Unauthorized"));

  const validation = validateFormRequest(_id?.toString() || "");
  if (!validation.isValid)
    return res.status(400).json(ReturnCode(400, validation.error));

  try {
    const form = await Form.findById(_id);
    if (!form) return res.status(404).json(ReturnCode(404, "Form not found"));
    if (!hasFormAccess(form, new Types.ObjectId(user.sub)))
      return res.status(403).json(ReturnCode(403, "Access denied"));

    const updateQuery: Record<string, unknown> = { ...updateData };
    for (const [key, value] of Object.entries(pickSettings(setting))) {
      updateQuery[`setting.${key}`] = value;
    }

    await Form.findByIdAndUpdate(_id, { $set: updateQuery }, { new: true });
    return res.status(200).json(ReturnCode(200, "Form Updated"));
  } catch (error: any) {
    console.error("Edit Form Error:", error);
    return res.status(500).json(ReturnCode(500, "Failed to update form"));
  }
}

export async function DeleteForm(req: CustomRequest, res: Response) {
  const { ids } = req.body as { ids: string[] };
  const user = req.user;

  if (!user) return res.status(401).json(ReturnCode(401, "Unauthorized"));
  if (!Array.isArray(ids) || ids.length === 0)
    return res.status(400).json(ReturnCode(400, "No IDs provided"));

  try {
    const forms = await Form.find({ _id: { $in: ids } });

    // Verify if form access (only primary owner can delete forms)
    for (const form of forms) {
      if (!isPrimaryOwner(form, user.sub))
        return res
          .status(403)
          .json(ReturnCode(403, "Access denied: only primary owner can delete forms"));
    }

    //Delete Process
    await Form.deleteMany({
      _id: { $in: ids.map((id) => new Types.ObjectId(id)) },
    });

    return res.status(200).json(ReturnCode(200, "Forms deleted successfully"));
  } catch (error) {
    console.error("Delete Form Error:", error);
    return res.status(500).json(ReturnCode(500, "Failed to delete forms"));
  }
}

export async function PageHandler(req: CustomRequest, res: Response) {
  const { ty, formId, deletepage } = req.body as {
    ty: "add" | "delete";
    formId: string;
    deletepage?: number;
  };
  const user = req.user;

  if (!user) {
    return res.status(401).json(ReturnCode(401, "Unauthorized"));
  }

  const validation = validateFormRequest(formId);
  if (!validation.isValid) {
    return res.status(400).json(ReturnCode(400, validation.error));
  }

  if (!ty) {
    return res.status(400).json(ReturnCode(400, "Missing operation type"));
  }

  if (
    ty === "delete" &&
    (!Number.isInteger(deletepage) || (deletepage as number) < 1)
  ) {
    return res
      .status(400)
      .json(ReturnCode(400, "Valid page number required for delete"));
  }

  try {
    const form = await Form.findById(formId);
    if (!form) {
      return res.status(404).json(ReturnCode(404, "Form not found"));
    }

    if (!hasFormAccess(form, new Types.ObjectId(user.sub))) {
      return res
        .status(403)
        .json(ReturnCode(403, "You have no access for this"));
    }

    if (ty === "add") {
      await Form.updateOne({ _id: formId }, { $inc: { totalpage: 1 } });
    } else if (ty === "delete") {
      const toBeDeleteContent = await Content.find({
        formId: new Types.ObjectId(formId),
        page: deletepage,
      })
        .select("_id")
        .lean();

      //update form totalpage and delete questions
      // Pages shift after a delete, so invalidate every page version
      await Form.updateOne(
        { _id: formId },
        {
          $inc: { totalpage: -1 },
          $pull: { contentIds: { $in: toBeDeleteContent.map((i) => i._id) } },
          $set: {
            pageVersions: buildBumpedPageVersions(form, form.totalpage ?? 1),
          },
        },
      );
      await Content.deleteMany({
        formId: new Types.ObjectId(formId),
        page: deletepage,
      });

      // Shift subsequent pages down by 1
      await Content.updateMany(
        {
          formId: new Types.ObjectId(formId),
          page: { $gt: deletepage },
        },
        {
          $inc: { page: -1 },
        },
      );

      await QuestionService.updateFormTotalScore(formId);
    }

    // Live refresh: other open editors must re-read the form's pages
    formCollaboration.broadcastStructureChange(formId, {
      userId: user.sub.toString(),
      connectionId:
        typeof req.body?.connectionId === "string"
          ? req.body.connectionId
          : undefined,
    });

    return res
      .status(200)
      .json(ReturnCode(200, "Operation completed successfully"));
  } catch (error) {
    console.error("Page Handler Error:", error);
    return res.status(500).json(ReturnCode(500, "Operation failed"));
  }
}
