import { Response } from "express";
import { Types } from "mongoose";
import Form from "../../model/Form.model";
import Content from "../../model/Content.model";
import FormResponse from "../../model/Response.model";
import User, { ROLE } from "../../model/User.model";
import { CustomRequest } from "../../types/customType";
import { ResponseProcessingService } from "../../services/ResponseProcessingService";
import { ResponseQueryService } from "../../services/ResponseQueryService";
import scoringController from "../response/form_response.scoring.controller";
import queryController from "../response/form_response.query.controller";
import returnController from "../response/form_response_return.controller";
import utilityController from "../response/form_response.utility.controller";
import { ManageFormCollaborator } from "../form/form.collaborator.controller";
import { PageHandler } from "../form/form.controller";
import { DeleteUser } from "../auth/user.controller";

jest.mock("../../model/Form.model", () => ({
  ...jest.requireActual("../../model/Form.model"),
  __esModule: true,
  default: {
    find: jest.fn(),
    findById: jest.fn(),
    updateOne: jest.fn(),
  },
}));
jest.mock("../../model/Content.model");
jest.mock("../../model/Response.model");
jest.mock("../../model/User.model");

const id = () => new Types.ObjectId().toString();
const operator = { $ne: null };

describe("Access and query-operator guards", () => {
  const me = id();
  const stranger = id();
  let res: Response & { status: jest.Mock; json: jest.Mock };

  const request = (parts: object) =>
    ({
      user: { sub: me, role: ROLE.USER },
      body: {},
      query: {},
      params: {},
      ...parts,
    }) as unknown as CustomRequest;
  const formOf = (owner: string) => ({
    _id: new Types.ObjectId(),
    user: new Types.ObjectId(owner),
  });
  const selectLean = (value: unknown) => ({
    select: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(value),
    }),
  });

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    res = { headersSent: false } as never;
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
  });

  describe("BatchUpdateScores", () => {
    const updates = [
      { responseId: id(), score: 1 },
      { responseId: id(), score: 2 },
    ];
    let batch: jest.SpyInstance;

    beforeEach(() => {
      batch = jest
        .spyOn(ResponseProcessingService, "batchUpdateResponseScores")
        .mockResolvedValue({} as never);
    });

    const withForms = (forms: ReturnType<typeof formOf>[]) => {
      (FormResponse.distinct as jest.Mock).mockResolvedValue(
        forms.map((f) => f._id),
      );
      (Form.find as jest.Mock).mockReturnValue(selectLean(forms));
    };

    test("refuses when any response belongs to someone else's form", async () => {
      withForms([formOf(me), formOf(stranger)]);
      await scoringController.BatchUpdateScores(
        request({ body: { updates } }),
        res,
      );
      expect(res.status).toHaveBeenCalledWith(403);
      expect(batch).not.toHaveBeenCalled();
    });

    test("updates when every form is accessible", async () => {
      withForms([formOf(me)]);
      await scoringController.BatchUpdateScores(
        request({ body: { updates } }),
        res,
      );
      expect(res.status).toHaveBeenCalledWith(200);
      expect(batch).toHaveBeenCalledWith(updates);
    });

    test("rejects operator objects as IDs", async () => {
      await scoringController.BatchUpdateScores(
        request({ body: { updates: [{ responseId: operator, score: 1 }] } }),
        res,
      );
      expect(res.status).toHaveBeenCalledWith(400);
      expect(batch).not.toHaveBeenCalled();
    });
  });

  test("UpdateQuestionScore answers once for an operator object", async () => {
    await scoringController.UpdateQuestionScore(
      request({ body: { responseId: operator, questionId: id(), score: 1 } }),
      res,
    );
    expect(res.status.mock.calls).toEqual([[400]]);
    expect(FormResponse.findById).not.toHaveBeenCalled();
  });

  test("GetResponseByID refuses a form the user can't access", async () => {
    const read = jest.spyOn(ResponseQueryService, "GetResponseById");
    (Form.findById as jest.Mock).mockReturnValue({
      lean: jest.fn().mockResolvedValue(formOf(stranger)),
    });
    await queryController.GetResponseByID(
      request({ params: { id: id(), formId: id() } }),
      res,
    );
    expect(res.status).toHaveBeenCalledWith(403);
    expect(read).not.toHaveBeenCalled();
  });

  test("ReturnResponse refuses responses from different forms", async () => {
    (FormResponse.find as jest.Mock).mockReturnValue(
      selectLean([{ formId: id() }, { formId: id() }]),
    );
    await returnController.ReturnResponse(
      request({ body: { responseId: [id(), id()], html: "<p>x</p>" } }),
      res,
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(FormResponse.updateMany).not.toHaveBeenCalled();
  });

  test("operator objects never reach the other queries", async () => {
    await ManageFormCollaborator(
      request({
        body: { formId: id(), email: operator, role: "EDITOR", action: "add" },
      }),
      res,
    );
    await utilityController.GenerateFormLink(
      request({ body: { formId: operator } }),
      res,
    );
    await DeleteUser(
      request({
        user: { sub: me, role: ROLE.ADMIN },
        body: { _id: operator },
      }),
      res,
    );
    for (const deletepage of [operator, null, "1", 0]) {
      await PageHandler(
        request({ body: { ty: "delete", formId: id(), deletepage } }),
        res,
      );
    }

    expect(res.status.mock.calls).toEqual(Array(7).fill([400]));
    expect(User.findOne).not.toHaveBeenCalled();
    expect(User.findByIdAndDelete).not.toHaveBeenCalled();
    expect(Form.findById).not.toHaveBeenCalled();
    expect(Content.deleteMany).not.toHaveBeenCalled();
  });
});
