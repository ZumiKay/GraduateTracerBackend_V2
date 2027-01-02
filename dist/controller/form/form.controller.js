"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.GetFilterForm = exports.GetFormDetails = exports.GetFilledForm = exports.DeletePendingCollaborator = exports.ResendPendingInvitation = exports.CancelOwnershipTransfer = exports.ConfirmOwnershipTransfer = exports.ChangePrimaryOwner = exports.RemoveSelfFromForm = exports.GetFormCollaborators = exports.ManageFormCollaborator = void 0;
exports.CreateForm = CreateForm;
exports.EditForm = EditForm;
exports.DeleteForm = DeleteForm;
exports.PageHandler = PageHandler;
const helper_1 = require("../../utilities/helper");
const Form_model_1 = __importDefault(require("../../model/Form.model"));
const mongoose_1 = require("mongoose");
const Content_model_1 = __importDefault(require("../../model/Content.model"));
const formHelpers_1 = require("../../utilities/formHelpers");
const FormCollaborationService_1 = require("../../services/FormCollaborationService");
var form_collaborator_controller_1 = require("./form.collaborator.controller");
Object.defineProperty(exports, "ManageFormCollaborator", { enumerable: true, get: function () { return form_collaborator_controller_1.ManageFormCollaborator; } });
Object.defineProperty(exports, "GetFormCollaborators", { enumerable: true, get: function () { return form_collaborator_controller_1.GetFormCollaborators; } });
Object.defineProperty(exports, "RemoveSelfFromForm", { enumerable: true, get: function () { return form_collaborator_controller_1.RemoveSelfFromForm; } });
Object.defineProperty(exports, "ChangePrimaryOwner", { enumerable: true, get: function () { return form_collaborator_controller_1.ChangePrimaryOwner; } });
Object.defineProperty(exports, "ConfirmOwnershipTransfer", { enumerable: true, get: function () { return form_collaborator_controller_1.ConfirmOwnershipTransfer; } });
Object.defineProperty(exports, "CancelOwnershipTransfer", { enumerable: true, get: function () { return form_collaborator_controller_1.CancelOwnershipTransfer; } });
Object.defineProperty(exports, "ResendPendingInvitation", { enumerable: true, get: function () { return form_collaborator_controller_1.ResendPendingInvitation; } });
Object.defineProperty(exports, "DeletePendingCollaborator", { enumerable: true, get: function () { return form_collaborator_controller_1.DeletePendingCollaborator; } });
var form_response_controller_1 = require("./form.response.controller");
Object.defineProperty(exports, "GetFilledForm", { enumerable: true, get: function () { return form_response_controller_1.GetFilledForm; } });
Object.defineProperty(exports, "GetFormDetails", { enumerable: true, get: function () { return form_response_controller_1.GetFormDetails; } });
var form_query_controller_1 = require("./form.query.controller");
Object.defineProperty(exports, "GetFilterForm", { enumerable: true, get: function () { return form_query_controller_1.GetFilterForm; } });
/**
 * Fields a client may set when creating or editing a form. Everything else
 * (user, owners, editors, pending invites and transfers, scores, content) is
 * managed by the server; copying the request body would let an editor make
 * themselves the owner.
 */
const CLIENT_FORM_FIELDS = ["title", "type", "submittype", "requiredemail"];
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
const pickFormFields = (data) => {
    const source = (data ?? {});
    const picked = {};
    for (const key of CLIENT_FORM_FIELDS) {
        if (source[key] !== undefined)
            picked[key] = source[key];
    }
    return picked;
};
const pickSettings = (setting) => {
    if (!setting || typeof setting !== "object" || Array.isArray(setting))
        return {};
    const picked = {};
    for (const [key, value] of Object.entries(setting)) {
        if (CLIENT_SETTING_KEYS.has(key))
            picked[key] = value;
    }
    return picked;
};
async function CreateForm(req, res) {
    const formdata = pickFormFields(req.body);
    const setting = pickSettings(req.body?.setting);
    const user = req.user;
    if (!user)
        return res.status(401).json((0, helper_1.ReturnCode)(401, "Unauthorized"));
    try {
        const createdForm = await Form_model_1.default.create({
            ...formdata,
            ...(Object.keys(setting).length > 0 && { setting }),
            user: new mongoose_1.Types.ObjectId(user.sub),
        });
        return res.status(201).json({
            ...(0, helper_1.ReturnCode)(201, "Form Created"),
            data: { ...formdata, setting: createdForm.setting, _id: createdForm._id },
        });
    }
    catch (error) {
        console.error("Create Form Error:", error);
        return res.status(500).json((0, helper_1.ReturnCode)(500, "Failed to create form"));
    }
}
async function EditForm(req, res) {
    const { _id, setting, ...rest } = (req.body?.data ?? {});
    const updateData = pickFormFields(rest);
    const user = req.user;
    if (!user)
        return res.status(401).json((0, helper_1.ReturnCode)(401, "Unauthorized"));
    const validation = (0, formHelpers_1.validateFormRequest)(_id?.toString() || "");
    if (!validation.isValid)
        return res.status(400).json((0, helper_1.ReturnCode)(400, validation.error));
    try {
        const form = await Form_model_1.default.findById(_id);
        if (!form)
            return res.status(404).json((0, helper_1.ReturnCode)(404, "Form not found"));
        if (!(0, formHelpers_1.hasFormAccess)(form, new mongoose_1.Types.ObjectId(user.sub)))
            return res.status(403).json((0, helper_1.ReturnCode)(403, "Access denied"));
        const updateQuery = { ...updateData };
        for (const [key, value] of Object.entries(pickSettings(setting))) {
            updateQuery[`setting.${key}`] = value;
        }
        await Form_model_1.default.findByIdAndUpdate(_id, { $set: updateQuery }, { new: true });
        return res.status(200).json((0, helper_1.ReturnCode)(200, "Form Updated"));
    }
    catch (error) {
        console.error("Edit Form Error:", error);
        return res.status(500).json((0, helper_1.ReturnCode)(500, "Failed to update form"));
    }
}
async function DeleteForm(req, res) {
    const { ids } = req.body;
    const user = req.user;
    if (!user)
        return res.status(401).json((0, helper_1.ReturnCode)(401, "Unauthorized"));
    if (!Array.isArray(ids) || ids.length === 0)
        return res.status(400).json((0, helper_1.ReturnCode)(400, "No IDs provided"));
    try {
        const forms = await Form_model_1.default.find({ _id: { $in: ids } });
        // Verify if form access (only primary owner can delete forms)
        for (const form of forms) {
            if (!(0, formHelpers_1.isPrimaryOwner)(form, user.sub))
                return res
                    .status(403)
                    .json((0, helper_1.ReturnCode)(403, "Access denied: only primary owner can delete forms"));
        }
        //Delete Process
        await Form_model_1.default.deleteMany({
            _id: { $in: ids.map((id) => new mongoose_1.Types.ObjectId(id)) },
        });
        return res.status(200).json((0, helper_1.ReturnCode)(200, "Forms deleted successfully"));
    }
    catch (error) {
        console.error("Delete Form Error:", error);
        return res.status(500).json((0, helper_1.ReturnCode)(500, "Failed to delete forms"));
    }
}
async function PageHandler(req, res) {
    const { ty, formId, deletepage } = req.body;
    const user = req.user;
    if (!user) {
        return res.status(401).json((0, helper_1.ReturnCode)(401, "Unauthorized"));
    }
    const validation = (0, formHelpers_1.validateFormRequest)(formId);
    if (!validation.isValid) {
        return res.status(400).json((0, helper_1.ReturnCode)(400, validation.error));
    }
    if (!ty) {
        return res.status(400).json((0, helper_1.ReturnCode)(400, "Missing operation type"));
    }
    if (ty === "delete" && (deletepage === undefined || isNaN(deletepage))) {
        return res
            .status(400)
            .json((0, helper_1.ReturnCode)(400, "Valid page number required for delete"));
    }
    try {
        const form = await Form_model_1.default.findById(formId);
        if (!form) {
            return res.status(404).json((0, helper_1.ReturnCode)(404, "Form not found"));
        }
        if (!(0, formHelpers_1.hasFormAccess)(form, new mongoose_1.Types.ObjectId(user.sub))) {
            return res
                .status(403)
                .json((0, helper_1.ReturnCode)(403, "You have no access for this"));
        }
        if (ty === "add") {
            await Form_model_1.default.updateOne({ _id: formId }, { $inc: { totalpage: 1 } });
        }
        else if (ty === "delete") {
            const toBeDeleteContent = await Content_model_1.default.find({
                formId: new mongoose_1.Types.ObjectId(formId),
                page: deletepage,
            })
                .select("_id")
                .lean();
            //update form totalpage and delete questions
            // Pages shift after a delete, so invalidate every page version
            await Form_model_1.default.updateOne({ _id: formId }, {
                $inc: { totalpage: -1 },
                $pull: { contentIds: { $in: toBeDeleteContent.map((i) => i._id) } },
                $set: {
                    pageVersions: (0, formHelpers_1.buildBumpedPageVersions)(form, form.totalpage ?? 1),
                },
            });
            await Content_model_1.default.deleteMany({
                formId: new mongoose_1.Types.ObjectId(formId),
                page: deletepage,
            });
            // Shift subsequent pages down by 1
            await Content_model_1.default.updateMany({
                formId: new mongoose_1.Types.ObjectId(formId),
                page: { $gt: deletepage },
            }, {
                $inc: { page: -1 },
            });
        }
        // Live refresh: other open editors must re-read the form's pages
        FormCollaborationService_1.formCollaboration.broadcastStructureChange(formId, {
            userId: user.sub.toString(),
            connectionId: typeof req.body?.connectionId === "string"
                ? req.body.connectionId
                : undefined,
        });
        return res
            .status(200)
            .json((0, helper_1.ReturnCode)(200, "Operation completed successfully"));
    }
    catch (error) {
        console.error("Page Handler Error:", error);
        return res.status(500).json((0, helper_1.ReturnCode)(500, "Operation failed"));
    }
}
