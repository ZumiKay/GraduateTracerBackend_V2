import { Types } from "mongoose";
import Content, { ContentType } from "../../model/Content.model";
import Form from "../../model/Form.model";
import { QuestionService } from "../Question.Service";
import { MockContentFactory } from "../../utilities/mockdata";
import { AddQuestionNumbering } from "../../utilities/helper";

// Mock dependencies
jest.mock("../../model/Content.model");
jest.mock("../../model/Form.model");

describe("QuestionService", () => {
  const formId = new Types.ObjectId().toString();
  const q1Id = new Types.ObjectId();

  const leanResult = (value: unknown) => ({
    lean: jest.fn().mockResolvedValue(value),
  });

  beforeEach(() => {
    jest.clearAllMocks();
    (QuestionService as any).comparisonCache?.clear?.();

    // Page version claim succeeds by default (page 1 moves to version 1)
    (Form.findOneAndUpdate as jest.Mock).mockReturnValue(
      leanResult({ pageVersions: { "1": 1 } }),
    );
    (Form.findById as jest.Mock).mockReturnValue({
      select: jest.fn().mockReturnValue(leanResult({ pageVersions: { "1": 1 } })),
    });
  });

  //save question
  describe("saveQuestion", () => {
    test("returns error for invalid payload", async () => {
      const result = await QuestionService.saveQuestion({
        data: null as never,
        formId: "",
      });

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(400);
      expect(result.message).toBe("Invalid request payload");
    });

    test.each([[{ $ne: null }], ["1"], [0], [-1], [1.5], [null]])(
      "rejects non positive-integer page %p before querying",
      async (page) => {
        const result = await QuestionService.saveQuestion({
          formId,
          data: [],
          page: page as never,
        });

        expect(result).toMatchObject({
          success: false,
          statusCode: 400,
          message: "Invalid page number",
        });
        expect(Content.find).not.toHaveBeenCalled();
        expect(Form.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );

    test("returns error when validation issue is present in content", async () => {
      const result = await QuestionService.saveQuestion({
        formId,
        page: 1,
        data: [
          MockContentFactory.createTextContent({
            formId: new Types.ObjectId(formId),
            validationIssues: [{ type: "error" }] as never,
          }),
        ],
      });

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(400);
      expect(result.message).toBe("Validation error");
    });

    test("returns noChanges: true when existing content matches new data", async () => {
      const mockQuestion = MockContentFactory.createTextContent({
        _id: q1Id,
        formId: new Types.ObjectId(formId),
        page: 1,
        qIdx: 0,
      });

      (Content.find as jest.Mock).mockResolvedValue([mockQuestion]);
      (Form.updateOne as jest.Mock).mockResolvedValue({ modifiedCount: 1 });

      const result = await QuestionService.saveQuestion({
        formId,
        page: 1,
        title: "Updated Title",
        data: [mockQuestion],
      });

      expect(result.success).toBe(true);
      expect(result.noChanges).toBe(true);
      expect(result.message).toBe("No changes detected");
      expect(Form.updateOne).toHaveBeenCalledWith(
        { _id: formId },
        { title: "Updated Title" },
      );
    });

    test("returns score validation error if child scores exceed parent score", async () => {
      const parentQId = new Types.ObjectId();
      const childQId = new Types.ObjectId();

      const parentQuestion = MockContentFactory.createMultipleChoiceContent({
        _id: parentQId,
        formId: new Types.ObjectId(formId),
        score: 10,
        qIdx: 0,
        conditional: [
          { _id: new Types.ObjectId(), key: 0, contentId: childQId },
        ],
      });

      const childQuestion = MockContentFactory.createMultipleChoiceContent({
        _id: childQId,
        formId: new Types.ObjectId(formId),
        score: 15, // Exceeds parent's 10
        qIdx: 1,
        parentcontent: { qId: parentQId.toString(), optIdx: 0 },
      });

      (Content.find as jest.Mock).mockResolvedValue([]);

      const result = await QuestionService.saveQuestion({
        formId,
        page: 1,
        data: [parentQuestion, childQuestion],
      });

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(400);
      expect(result.message).toBe("Score Validation Error");
    });

    test("successfully saves questions, runs bulk operations, and recalculates form score", async () => {
      const mockQuestion = MockContentFactory.createMultipleChoiceContent({
        _id: q1Id,
        formId: new Types.ObjectId(formId),
        page: 1,
        qIdx: 0,
        score: 10,
      });

      (Content.find as jest.Mock)
        .mockResolvedValueOnce([]) // existingContent (empty)
        .mockResolvedValueOnce([]) // toBeDeleted (empty)
        .mockResolvedValueOnce([{ score: 10, isBonusScore: false }]) // calculateFormTotalScore
        .mockResolvedValueOnce([mockQuestion]); // fetchUpdatedContent

      (Content.bulkWrite as jest.Mock).mockResolvedValue({ ok: 1 });
      (Form.findById as jest.Mock).mockReturnValue({
        select: jest.fn().mockResolvedValue({ totalscore: 0 }),
      });
      (Form.updateOne as jest.Mock).mockResolvedValue({ modifiedCount: 1 });

      const result = await QuestionService.saveQuestion({
        formId,
        page: 1,
        title: "My Form",
        data: [mockQuestion],
      });

      expect(result.success).toBe(true);
      expect(result.message).toBe("Saved Completed");
      expect(Content.bulkWrite).toHaveBeenCalled();
      expect(Form.updateOne).toHaveBeenCalledWith(
        { _id: formId },
        expect.objectContaining({ totalscore: 10, title: "My Form" }),
      );
    });

    test("detects useChildScoreSum change and recalculates form score", async () => {
      const parentQId = new Types.ObjectId();
      const existingQuestion = MockContentFactory.createCheckboxContent({
        _id: parentQId,
        formId: new Types.ObjectId(formId),
        score: 10,
        useChildScoreSum: false,
        qIdx: 0,
      });

      const updatedQuestion = MockContentFactory.createCheckboxContent({
        _id: parentQId,
        formId: new Types.ObjectId(formId),
        score: 10,
        useChildScoreSum: true,
        qIdx: 0,
      });

      (Content.find as jest.Mock)
        .mockResolvedValueOnce([existingQuestion]) // existingContent
        .mockResolvedValueOnce([]) // toBeDeleted
        .mockResolvedValueOnce([{ score: 10, isBonusScore: false }]) // calculateFormTotalScore
        .mockResolvedValueOnce([updatedQuestion]); // fetchUpdatedContent

      (Content.bulkWrite as jest.Mock).mockResolvedValue({ ok: 1 });
      (Form.findById as jest.Mock).mockReturnValue({
        select: jest.fn().mockResolvedValue({ totalscore: 10 }),
      });
      (Form.updateOne as jest.Mock).mockResolvedValue({ modifiedCount: 1 });

      const result = await QuestionService.saveQuestion({
        formId,
        page: 1,
        data: [updatedQuestion],
      });

      expect(result.success).toBe(true);
      expect(Form.updateOne).toHaveBeenCalledWith(
        { _id: formId },
        expect.objectContaining({ totalscore: 10 }),
      );
    });
  });

  describe("Condition question valdiation test", () => {
    const validationChildQuestionScore =
      QuestionService.validateChildQuestionScores;

    test("should return null If question is invalid or have no score", () => {
      const parentQuestion = MockContentFactory.createMultipleChoiceContent({});
      const childsQuestion = [
        MockContentFactory.createTextContent(),
        MockContentFactory.createParagraphContent({ score: 0 }),
      ];

      const conditonedContents =
        MockContentFactory.createConditionQuestionWithChilds({
          parent: parentQuestion,
          childs: childsQuestion,
        });
      const isValid = validationChildQuestionScore(
        conditonedContents as never,
        conditonedContents as never,
      );
      expect(isValid).toBe(null);
    });

    describe("useChildSum test", () => {
      let parent: ContentType;
      let childs: Array<ContentType>;

      beforeEach(() => {
        //Checkbox with 5 opt and 100 scores
        parent = MockContentFactory.createCheckboxContent({
          score: 100,
          useChildScoreSum: true,
        });

        //Childs with the sum of score of 100
        childs = [
          MockContentFactory.createMultipleChoiceContent({ score: 10 }),
          MockContentFactory.createSelectionContent({ score: 20 }),
          MockContentFactory.createRangeNumberContent({ score: 30 }),
          MockContentFactory.createDateContent({ score: 20 }),
          MockContentFactory.createRangeNumberContent({ score: 20 }),
        ];
      });
      test("shoud return null score if all the contents is correct", () => {
        //Checkbox with 5 options with 100 score
        const conditionalContents =
          MockContentFactory.createConditionQuestionWithChilds({
            parent,
            childs,
          }) as Array<ContentType>;
        const isValid = validationChildQuestionScore(
          conditionalContents,
          conditionalContents,
        );
        expect(isValid).toBeNull();
      });

      test("should return message if score is invalid", () => {
        childs[2].score = 0;
        childs[3].score = 10;

        const conditionalContents = AddQuestionNumbering({
          questions: MockContentFactory.createConditionQuestionWithChilds({
            parent,
            childs,
          }) as Array<ContentType>,
        });

        const isValid = validationChildQuestionScore(
          conditionalContents,
          conditionalContents,
        );

        expect(isValid).not.toBeNull();
        expect(isValid?.length).toBeGreaterThan(0);
        expect(isValid).toContain("Sum of children scores");
      });

      test("should return error message when child scores sum exceeds parent score", () => {
        childs[0].score = 50; // Sum becomes 50 + 20 + 30 + 20 + 20 = 140

        const conditionalContents =
          MockContentFactory.createConditionQuestionWithChilds({
            parent,
            childs,
          }) as Array<ContentType>;

        const isValid = validationChildQuestionScore(
          conditionalContents,
          conditionalContents,
        );

        expect(isValid).not.toBeNull();
        expect(isValid).toBe(
          `Sum of children scores (140) of question ${parent.qIdx} must equal parent score (${parent.score})`,
        );
      });

      test("should return error message when child scores sum is less than parent score", () => {
        childs[0].score = 5; // Sum becomes 5 + 20 + 30 + 20 + 20 = 95

        const conditionalContents =
          MockContentFactory.createConditionQuestionWithChilds({
            parent,
            childs,
          }) as Array<ContentType>;

        const isValid = validationChildQuestionScore(
          conditionalContents,
          conditionalContents,
        );

        expect(isValid).not.toBeNull();
        expect(isValid).toBe(
          `Sum of children scores (95) of question ${parent.qIdx} must equal parent score (${parent.score})`,
        );
      });

      test("should return null when a single child has score equal to parent score and others have 0", () => {
        childs[0].score = 100;
        childs[1].score = 0;
        childs[2].score = 0;
        childs[3].score = 0;
        childs[4].score = 0;

        const conditionalContents =
          MockContentFactory.createConditionQuestionWithChilds({
            parent,
            childs,
          }) as Array<ContentType>;

        const isValid = validationChildQuestionScore(
          conditionalContents,
          conditionalContents,
        );

        expect(isValid).toBeNull();
      });

      test("should return null when some children have undefined score and defined scores sum to parent score", () => {
        childs[0].score = 50;
        childs[1].score = 50;
        childs[2].score = undefined;
        childs[3].score = undefined;
        childs[4].score = undefined;

        const conditionalContents =
          MockContentFactory.createConditionQuestionWithChilds({
            parent,
            childs,
          }) as Array<ContentType>;

        const isValid = validationChildQuestionScore(
          conditionalContents,
          conditionalContents,
        );

        expect(isValid).toBeNull();
      });

      test("should bypass sum validation when parent has isBonusScore: true", () => {
        parent.isBonusScore = true;
        childs[0].score = 500; // Sum is 590, != 100

        const conditionalContents =
          MockContentFactory.createConditionQuestionWithChilds({
            parent,
            childs,
          }) as Array<ContentType>;

        const isValid = validationChildQuestionScore(
          conditionalContents,
          conditionalContents,
        );

        expect(isValid).toBeNull();
      });

      test("should correctly validate child score sum matching via contentIdx", () => {
        const parentId = new Types.ObjectId();
        const customParent = MockContentFactory.createCheckboxContent({
          _id: parentId,
          qIdx: 0,
          score: 50,
          useChildScoreSum: true,
          conditional: [
            {
              _id: new Types.ObjectId(),
              key: 0,
              contentId: undefined as never,
              contentIdx: 1,
            },
            {
              _id: new Types.ObjectId(),
              key: 1,
              contentId: undefined as never,
              contentIdx: 2,
            },
          ],
        });

        const child1 = MockContentFactory.createTextContent({
          qIdx: 1,
          score: 20,
          parentcontent: {
            qId: parentId.toString(),
            optIdx: 0,
          },
        });

        const child2 = MockContentFactory.createTextContent({
          qIdx: 2,
          score: 30,
          parentcontent: {
            qId: parentId.toString(),
            optIdx: 1,
          },
        });

        const data = [customParent, child1, child2];

        // Valid sum (20 + 30 = 50)
        expect(validationChildQuestionScore(data, data)).toBeNull();

        // Invalid sum (20 + 40 = 60 != 50)
        child2.score = 40;
        expect(validationChildQuestionScore(data, data)).toBe(
          `Sum of children scores (60) of question ${customParent.qIdx} must equal parent score (${customParent.score})`,
        );
      });

      test("should validate multiple parents with different useChildScoreSum configurations independently", () => {
        const parent1 = MockContentFactory.createCheckboxContent({
          _id: new Types.ObjectId(),
          qIdx: 0,
          score: 60,
          useChildScoreSum: true,
        });
        const p1Child1 = MockContentFactory.createMultipleChoiceContent({
          score: 40,
        });
        const p1Child2 = MockContentFactory.createMultipleChoiceContent({
          score: 20,
        });
        const p1Tree = MockContentFactory.createConditionQuestionWithChilds({
          parent: parent1,
          childs: [p1Child1, p1Child2],
        }) as Array<ContentType>;

        const parent2 = MockContentFactory.createCheckboxContent({
          _id: new Types.ObjectId(),
          qIdx: 3,
          score: 50,
          useChildScoreSum: false,
        });
        const p2Child1 = MockContentFactory.createMultipleChoiceContent({
          score: 40,
        });
        const p2Child2 = MockContentFactory.createMultipleChoiceContent({
          score: 30,
        });
        const p2Tree = MockContentFactory.createConditionQuestionWithChilds({
          parent: parent2,
          childs: [p2Child1, p2Child2],
        }) as Array<ContentType>;

        const combinedData = [...p1Tree, ...p2Tree];

        // Both trees valid under their respective rules
        expect(
          validationChildQuestionScore(combinedData, combinedData),
        ).toBeNull();

        // Breaking parent1's sum validation (40 + 30 = 70 != 60)
        p1Tree[2].score = 30;
        expect(
          validationChildQuestionScore(combinedData, combinedData),
        ).toContain(
          `Sum of children scores (70) of question ${parent1.qIdx} must equal parent score (${parent1.score})`,
        );
      });
    });
  });

  //Delete question
  describe("deleteQuestion", () => {
    test("returns error for missing id or formId", async () => {
      const result = await QuestionService.deleteQuestion("", formId);
      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(400);
      expect(result.message).toBe("Invalid request payload");
    });

    test("returns error if content not found", async () => {
      (Content.findOne as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(null),
        }),
      });

      const result = await QuestionService.deleteQuestion(
        q1Id.toString(),
        formId,
      );
      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(400);
      expect(result.message).toBe("Content not found");
    });

    test("successfully deletes question and linked conditional questions", async () => {
      const childId = new Types.ObjectId();
      (Content.findOne as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({
            score: 10,
            page: 2,
            conditional: [{ contentId: childId }],
          }),
        }),
      });

      (Content.deleteOne as jest.Mock).mockResolvedValue({ deletedCount: 1 });
      (Content.deleteMany as jest.Mock).mockResolvedValue({ deletedCount: 1 });
      (Content.updateMany as jest.Mock).mockResolvedValue({ modifiedCount: 1 });
      (Form.updateOne as jest.Mock).mockResolvedValue({ modifiedCount: 1 });

      // What is left: a question and a bonus question
      (Content.find as jest.Mock).mockResolvedValue([
        { score: 5 },
        { score: 3, isBonusScore: true },
      ]);

      const result = await QuestionService.deleteQuestion(
        q1Id.toString(),
        formId,
      );

      expect(result.success).toBe(true);
      expect(result.message).toBe("Question Deleted");
      expect(Form.updateOne).toHaveBeenLastCalledWith(
        { _id: formId },
        { totalscore: 5, extraScore: 3 },
      );
      expect(Content.deleteOne).toHaveBeenCalledWith({ _id: q1Id.toString() });
      expect(Content.deleteMany).toHaveBeenCalledWith({
        _id: { $in: [childId] },
      });
      expect(Form.updateOne).toHaveBeenCalledWith(
        { _id: formId },
        {
          $pull: { contentIds: q1Id.toString() },
        },
      );
      // Only content of this form can be deleted
      expect(Content.findOne).toHaveBeenCalledWith({
        _id: q1Id.toString(),
        formId,
      });
      // Deleting bumps the page version so stale copies can't save over it
      expect(Form.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: formId },
        { $inc: { "pageVersions.2": 1 } },
        expect.anything(),
      );
    });
  });

  describe("page versioning", () => {
    const changedQuestion = () =>
      MockContentFactory.createTextContent({
        _id: q1Id,
        formId: new Types.ObjectId(formId),
        page: 1,
        qIdx: 0,
      });

    test("claimPageVersion bumps only when the stored version matches", async () => {
      const result = await QuestionService.claimPageVersion(formId, 1, 3);

      expect(result).toEqual({ success: true, version: 1 });
      expect(Form.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: formId, $or: [{ "pageVersions.1": 3 }] },
        { $inc: { "pageVersions.1": 1 } },
        expect.anything(),
      );
    });

    test("claimPageVersion treats a missing stored version as 0", async () => {
      await QuestionService.claimPageVersion(formId, 2, 0);

      expect(Form.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: formId,
          $or: [
            { "pageVersions.2": 0 },
            { "pageVersions.2": { $exists: false } },
          ],
        },
        { $inc: { "pageVersions.2": 1 } },
        expect.anything(),
      );
    });

    test("claimPageVersion reports the current version when the claim fails", async () => {
      (Form.findOneAndUpdate as jest.Mock).mockReturnValue(leanResult(null));
      (Form.findById as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue(leanResult({ pageVersions: { "1": 7 } })),
      });

      const result = await QuestionService.claimPageVersion(formId, 1, 3);

      expect(result).toEqual({ success: false, version: 7 });
    });

    test("saveQuestion returns 409 with the latest page and writes nothing when the version is stale", async () => {
      const stored = { ...changedQuestion(), title: { type: "doc" } as never };
      (Content.find as jest.Mock).mockResolvedValue([stored]);
      (Form.findOneAndUpdate as jest.Mock).mockReturnValue(leanResult(null));
      (Form.findById as jest.Mock).mockReturnValue({
        select: jest.fn().mockReturnValue(leanResult({ pageVersions: { "1": 5 } })),
      });

      const result = await QuestionService.saveQuestion({
        formId,
        page: 1,
        version: 4,
        data: [{ ...changedQuestion(), require: true }],
      });

      expect(result.success).toBe(false);
      expect(result.statusCode).toBe(409);
      expect(result.conflict?.version).toBe(5);
      expect(Array.isArray(result.conflict?.data)).toBe(true);
      expect(Content.bulkWrite).not.toHaveBeenCalled();
      expect(Content.deleteMany).not.toHaveBeenCalled();
    });

    test("saveQuestion reports the current version when nothing changed", async () => {
      const question = changedQuestion();
      (Content.find as jest.Mock).mockResolvedValue([question]);

      const result = await QuestionService.saveQuestion({
        formId,
        page: 1,
        version: 1,
        data: [question],
      });

      expect(result.noChanges).toBe(true);
      expect(result.version).toBe(1);
      expect(Form.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  describe("utility methods", () => {
    test("convertStringToDate parses valid dates and returns undefined for invalid", () => {
      expect(QuestionService.convertStringToDate("2026-08-18")).toBeInstanceOf(
        Date,
      );
      expect(
        QuestionService.convertStringToDate("invalid-date"),
      ).toBeUndefined();
    });

    test("generateNewQuestionIds assigns new ObjectIds only to questions without _id", () => {
      const existingId = new Types.ObjectId();
      const data = [
        { _id: existingId, text: "Existing" } as ContentType,
        { text: "New" } as ContentType,
      ];

      const { questionIdMap, newIds } =
        QuestionService.generateNewQuestionIds(data);

      expect(questionIdMap.size).toBe(1);
      expect(questionIdMap.has(1)).toBe(true);
      expect(newIds.length).toBe(1);
    });

    test("calculateFormTotalScore separates bonus scores from totalscore", async () => {
      (Content.find as jest.Mock).mockResolvedValue([
        { score: 10, isBonusScore: false },
        { score: 5, isBonusScore: true },
        { score: 20 },
      ]);

      const scores = await QuestionService.calculateFormTotalScore(formId);

      expect(scores.totalscore).toBe(30);
      expect(scores.extraScore).toBe(5);
    });
  });
});
