import { ObjectId, Types } from "mongoose";
import Content, {
  AnswerKey,
  ConditionalType,
  ContentType,
} from "../model/Content.model";
import Form from "../model/Form.model";
import {
  AddQuestionNumbering,
  MAX_QUESTION_DEPTH,
  StatusCode,
  validateNestingDepth,
} from "../utilities/helper";
import { getLastQuestionIdx, getPageVersion } from "../utilities/formHelpers";
import { formValidationErrorByContentTypes } from "./FormValidationService";

export interface SaveQuestionPayload {
  data: Array<ContentType>;
  formId: string;
  page?: number;
  title?: string;
  // Page content version the client last loaded/saved. When provided, the save
  // is rejected with 409 if the page has changed since.
  version?: number;
  // Collaboration stream connection of the saving tab; it is left out when
  // the saved page is pushed to the other open editors
  connectionId?: string;
}

export interface DeleteOperationResult {
  operations: Promise<any>[];
  deletedIds: Types.ObjectId[];
}

export interface SaveQuestionResult {
  success: boolean;
  statusCode?: StatusCode;
  message?: string;
  noChanges?: boolean;
  data?: any;
  // Page content version after this call
  version?: number;
  // Set with statusCode 409: the page changed since the client's version
  conflict?: { version: number; data: any };
}

export interface DeleteQuestionResult {
  success: boolean;
  statusCode?: StatusCode;
  message?: string;
  // Page the question was on and that page's version after the delete
  page?: number;
  version?: number;
}

export interface SaveSolutionResult {
  success: boolean;
  statusCode?: StatusCode;
  message?: string;
}

export class QuestionService {
  private static comparisonCache = new Map<string, boolean>();
  private static readonly CACHE_SIZE_LIMIT = 1000;

  /**
   * Save Question
   *
   * Features:
   * - Question creation and update
   * - Conditional question processing
   * - Score calculation
   * - Automatic cleanup of deleted questions
   */
  public static async saveQuestion(
    payload: SaveQuestionPayload,
  ): Promise<SaveQuestionResult> {
    // Step 1: Validate request
    const validationError = this.validateSaveQuestionPayload(payload);
    if (validationError) {
      return { success: false, statusCode: 400, message: validationError };
    }

    // Step 1.1: Content validity verify
    const isValidContents = payload.data.flatMap((c) => {
      const typeErrors = formValidationErrorByContentTypes[c.type]
        ? formValidationErrorByContentTypes[c.type](c)
        : [];
      const hasIssueError =
        Array.isArray((c as any).validationIssues) &&
        (c as any).validationIssues.some(
          (i: any) => i.type === "error" || !i.type,
        );
      return hasIssueError
        ? [...typeErrors, "Validation issue present"]
        : typeErrors;
    });

    if (isValidContents.length > 0) {
      return { success: false, statusCode: 400, message: "Validation error" };
    }

    // Step 1.2: Nesting depth check (max 20 levels)
    const depthError = validateNestingDepth(payload.data, MAX_QUESTION_DEPTH);
    if (depthError) {
      return { success: false, statusCode: 400, message: depthError };
    }

    const { formId, page, title } = payload;
    let { data } = payload;

    // Step 2: Normalize date fields
    data = this.normalizeDateFields(data);

    // Step 3: Fetch existing content and check for changes
    const existingContent = await this.fetchExistingContent(formId, page!);

    if (this.efficientChangeDetection(existingContent, data)) {
      if (title) await Form.updateOne({ _id: formId }, { title });
      const currentForm = await Form.findById(formId)
        .select("pageVersions")
        .lean();
      return {
        success: true,
        noChanges: true,
        message: "No changes detected",
        version: getPageVersion(currentForm, page!),
      };
    }

    // Step 3.1: Shared score: children are always worth the parent's score
    data = this.applySharedScoreToChildren(data, existingContent);

    // Step 4: Generate IDs for new questions
    const { questionIdMap, newIds } = this.generateNewQuestionIds(data);

    // Step 5: Validate child question scores
    const scoreValidationError = this.validateChildQuestionScores(
      data,
      existingContent,
    );
    if (scoreValidationError) {
      return {
        success: false,
        statusCode: 400,
        message: "Score Validation Error",
      };
    }

    // Step 5.1: Claim the next page version. Fails when another save changed
    // this page after the client loaded it, so a stale copy can never
    // overwrite or delete someone else's work.
    const claim = await this.claimPageVersion(formId, page!, payload.version);
    if (!claim.success) {
      const latestContent = await this.fetchUpdatedContent(formId, page!);
      const lastIdx = await getLastQuestionIdx(formId, page!);
      return {
        success: false,
        statusCode: 409,
        message: "This page was changed by someone else",
        conflict: {
          version: claim.version,
          data: AddQuestionNumbering({
            questions: latestContent,
            lastIdx,
          }),
        },
      };
    }

    // Step 6: Build bulk operations for upsert
    const bulkOps = this.buildBulkOperations(
      data,
      questionIdMap,
      formId,
      page!,
      existingContent,
    );

    // Step 7: Handle deletions
    const idsToKeep = this.extractIdsToKeep(data);
    const deleteResult = await this.handleDeletions(
      formId,
      page!,
      idsToKeep,
      existingContent,
    );

    // Step 8: Execute all database operations
    await this.executeOperations(
      bulkOps,
      newIds,
      formId,
      deleteResult.operations,
    );

    // Step 9: Initialize totalscore
    const form = await Form.findById(formId).select("totalscore");
    const isScoreChange = data.some(
      (i) =>
        i.score !==
        existingContent.find(
          (j) => j._id?.toString() === i._id?.toString() || j._id === i._id,
        )?.score,
    );

    const isBonusChange = data.some(
      (i) =>
        i.isBonusScore !==
          existingContent.find(
            (j) => j._id?.toString() === i._id?.toString() || j._id === i._id,
          )?.isBonusScore ||
        i.useChildScoreSum !==
          existingContent.find(
            (j) => j._id?.toString() === i._id?.toString() || j._id === i._id,
          )?.useChildScoreSum,
    );

    if (isScoreChange || isBonusChange || !form?.totalscore) {
      const { totalscore, extraScore } =
        await this.calculateFormTotalScore(formId);
      await Form.updateOne(
        { _id: formId },
        { totalscore, extraScore, ...(title ? { title } : {}) },
      );
    } else if (title) {
      await Form.updateOne({ _id: formId }, { title });
    }

    // Step 10: Return updated content
    const updatedContent = await this.fetchUpdatedContent(formId, page!);

    // Get cumulative question count from previous pages for proper numbering
    const lastQuestionIdx = await getLastQuestionIdx(formId, page!);

    return {
      success: true,
      data: AddQuestionNumbering({
        questions: updatedContent,
        lastIdx: lastQuestionIdx,
      }),
      message: "Saved Completed",
      version: claim.version,
    };
  }

  /**
   * Atomically bumps a page's content version.
   * When `expected` is given, the bump only happens if the stored version
   * still equals it (compare-and-set); otherwise the current version is
   * returned with success=false.
   */
  public static async claimPageVersion(
    formId: string,
    page: number,
    expected?: number,
  ): Promise<{ success: boolean; version: number }> {
    const key = `pageVersions.${page}`;
    const filter: Record<string, unknown> = { _id: formId };

    if (typeof expected === "number") {
      // Forms saved before versioning have no stored value: treat it as 0
      filter.$or =
        expected === 0
          ? [{ [key]: 0 }, { [key]: { $exists: false } }]
          : [{ [key]: expected }];
    }

    const updated = await Form.findOneAndUpdate(
      filter,
      { $inc: { [key]: 1 } },
      { new: true, projection: { pageVersions: 1 } },
    ).lean();

    if (updated) {
      return { success: true, version: getPageVersion(updated, page) };
    }

    const current = await Form.findById(formId).select("pageVersions").lean();
    return { success: false, version: getPageVersion(current, page) };
  }

  /**
   * Delete Question
   */
  public static async deleteQuestion(
    id: string,
    formId: string,
  ): Promise<DeleteQuestionResult> {
    if (!id || !formId) {
      return {
        success: false,
        statusCode: 400,
        message: "Invalid request payload",
      };
    }

    // Scoped to the form so access to one form can't delete another's content
    const tobeDelete = await Content.findOne({ _id: id, formId })
      .select("conditional score page")
      .lean();

    if (!tobeDelete) {
      return { success: false, statusCode: 400, message: "Content not found" };
    }

    const conditionalIds =
      tobeDelete.conditional?.map((con) => con.contentId) || [];

    const operations = [
      Content.deleteOne({ _id: id }),
      Form.updateOne(
        { _id: formId },
        {
          $pull: { contentIds: id },
          $inc: { totalscore: -(tobeDelete.score || 0) },
        },
      ),
    ];

    operations.push(
      Content.updateMany(
        { "conditional.contentId": id },
        { $pull: { conditional: { contentId: id } } },
      ) as never,
    );

    if (conditionalIds.length > 0) {
      operations.push(
        Content.deleteMany({ _id: { $in: conditionalIds } }),
        Form.updateOne(
          { _id: formId },
          { $pull: { contentIds: { $in: conditionalIds } } },
        ) as never,
      );
    }

    await Promise.all(operations);

    // Content changed: stale copies of this page must not save over it
    if (typeof tobeDelete.page === "number") {
      const claim = await this.claimPageVersion(formId, tobeDelete.page);
      return {
        success: true,
        message: "Question Deleted",
        page: tobeDelete.page,
        version: claim.version,
      };
    }

    return { success: true, message: "Question Deleted" };
  }

  /**
   * Save Solution
   */
  public static async saveSolution(
    data: Array<AnswerKey>,
  ): Promise<SaveSolutionResult> {
    if (!data || data.length === 0) {
      return {
        success: false,
        statusCode: 400,
        message: "No solution data provided",
      };
    }

    // Save answer key
    await Form.bulkWrite(
      data.map((solution) => ({
        updateOne: {
          filter: { _id: solution._id },
          update: { $set: { answer: solution } },
          upsert: true,
        },
      })),
    );

    return { success: true, message: "Solution Saved" };
  }

  /**
   * Validates the request payload for SaveQuestion
   */
  public static validateSaveQuestionPayload(
    payload: SaveQuestionPayload,
  ): string | null {
    const { data, formId, page } = payload;

    if (!Array.isArray(data) || !formId || page === undefined) {
      return "Invalid request payload";
    }

    return null;
  }

  /**
   * Normalizes date and rangedate fields in the data array
   */
  public static normalizeDateFields(data: ContentType[]): ContentType[] {
    if (!data.some((i) => i.date || i.rangedate)) {
      return data;
    }

    return data.map((item) => {
      const date = item.date
        ? this.convertStringToDate(String(item.date))
        : undefined;

      let rangedate;
      if (item.rangedate) {
        const start = this.convertStringToDate(String(item.rangedate.start));
        const end = this.convertStringToDate(String(item.rangedate.end));

        if (start && end) {
          rangedate = { start, end };
        }
      }

      return { ...item, date, rangedate };
    });
  }

  /**
   * Fetches existing content from the database
   */
  public static async fetchExistingContent(
    formId: string,
    page?: number,
  ): Promise<ContentType[]> {
    return Content.find({ formId, ...(page ? { page } : {}) }, null, {
      lean: true,
      maxTimeMS: 5000, //Max timeout (MS)
    });
  }

  /**
   * Generates new ObjectIds for questions that don't have one
   */
  public static generateNewQuestionIds(data: ContentType[]): {
    questionIdMap: Map<number, Types.ObjectId>;
    newIds: Types.ObjectId[];
  } {
    const questionIdMap = new Map<number, Types.ObjectId>();
    const newIds: Types.ObjectId[] = [];

    data.forEach((item, index) => {
      if (!item._id) {
        const newId = new Types.ObjectId();
        questionIdMap.set(index, newId);
        newIds.push(newId);
      }
    });

    return { questionIdMap, newIds };
  }

  /**
   * Questions with a shared score: each child gets the parent's score, and
   * distributed score is switched off (children can't both equal and add up
   * to the parent's score). Flags missing from `data` (the Question tab sends
   * no score fields) are read from the saved copy.
   */
  public static applySharedScoreToChildren(
    data: ContentType[],
    existingContent: ContentType[],
  ): ContentType[] {
    const existingById = new Map<string, ContentType>();
    for (const item of existingContent) {
      if (item._id) existingById.set(item._id.toString(), item);
    }
    const merged = (item: ContentType) => {
      const saved = item._id ? existingById.get(item._id.toString()) : undefined;
      return {
        useSharedScore: item.useSharedScore ?? saved?.useSharedScore,
        isBonusScore: item.isBonusScore ?? saved?.isBonusScore,
        score: item.score ?? saved?.score,
      };
    };

    if (!data.some((item) => merged(item).useSharedScore)) return data;

    const findParent = (child: ContentType): ContentType | undefined => {
      const ref = child.parentcontent;
      if (!ref) return undefined;
      if (ref.qId) {
        const byId = data.find((q) => q._id?.toString() === ref.qId.toString());
        if (byId) return byId;
        return existingById.get(ref.qId.toString());
      }
      return ref.qIdx !== undefined
        ? data.find((q) => q.qIdx === ref.qIdx)
        : undefined;
    };

    return data.map((item) => {
      let next = item;
      const own = merged(item);
      if (own.useSharedScore && !own.isBonusScore && item.useChildScoreSum) {
        next = { ...next, useChildScoreSum: false };
      }

      const parent = findParent(item);
      if (parent) {
        const parentFlags = merged(parent);
        if (
          parentFlags.useSharedScore &&
          !parentFlags.isBonusScore &&
          next.score !== (parentFlags.score ?? 0)
        ) {
          next = { ...next, score: parentFlags.score ?? 0 };
        }
      }
      return next;
    });
  }

  public static validateChildQuestionScores(
    data: ContentType[],
    existingContent: ContentType[],
  ): string | null {
    const combinedByKey = new Map<string | number, ContentType>();
    for (const item of existingContent) {
      const key = item._id ? item._id.toString() : item.qIdx;
      if (key !== undefined) combinedByKey.set(key, item);
    }
    for (const item of data) {
      if (item._id) combinedByKey.set(item._id.toString(), item);
      if (item.qIdx !== undefined) combinedByKey.set(item.qIdx, item);
    }

    for (const item of data) {
      if (item.score && item.conditional?.length) {
        if (!item.isBonusScore) {
          if (item.useChildScoreSum) {
            const childScoreSum = data.reduce((sum, child) => {
              const isChild = item.conditional?.find(
                (c) =>
                  (c.contentId &&
                    c.contentId.toString() === child._id?.toString()) ||
                  (c.contentIdx !== undefined &&
                    (c.contentIdx === child.qIdx ||
                      data[c.contentIdx] === child)),
              );
              return isChild ? sum + (child.score ?? 0) : sum;
            }, 0);

            if (childScoreSum !== item.score) {
              return `Sum of children scores (${childScoreSum}) of question ${item.qIdx} must equal parent score (${item.score})`;
            }
          } else {
            const isWrongScore = data.some(
              (child) =>
                item.conditional?.find(
                  (c) =>
                    (c.contentId &&
                      c.contentId.toString() === child._id?.toString()) ||
                    (c.contentIdx !== undefined &&
                      (c.contentIdx === child.qIdx ||
                        data[c.contentIdx] === child)),
                ) &&
                child.score &&
                item.score &&
                child.score > item.score,
            );

            if (isWrongScore) {
              return `Children scores of question ${item.qIdx} must not exceed parent score`;
            }
          }
        }
      }

      if (item.parentcontent && item.score) {
        const parentKey = item.parentcontent.qId || item.parentcontent.qIdx;
        if (parentKey !== undefined) {
          const parent = combinedByKey.get(parentKey);
          // Bonus parents allow any child score; non-bonus parents cap individual child scores (unless sum mode)
          if (
            !parent?.isBonusScore &&
            !parent?.useChildScoreSum &&
            parent?.score &&
            item.score > parent.score
          ) {
            return `Condition of ${parent.qIdx} has wrong score`;
          }
        }
      }
    }

    return null;
  }

  /**
   * Processes conditional references to resolve contentIdx to contentId
   */
  public static processConditionals(
    conditional: ConditionalType[] | undefined,
    data: ContentType[],
    questionIdMap: Map<number, Types.ObjectId>,
  ): ConditionalType[] | undefined {
    if (!conditional) return undefined;

    return conditional
      .map((cond) => {
        if (!cond.contentId && cond.contentIdx !== undefined) {
          let referencedId =
            data[cond.contentIdx]?._id || questionIdMap.get(cond.contentIdx);

          if (!referencedId) {
            const idxByQIdx = data.findIndex((q) => q.qIdx === cond.contentIdx);
            if (idxByQIdx !== -1) {
              referencedId =
                data[idxByQIdx]?._id || questionIdMap.get(idxByQIdx);
            }
          }

          if (referencedId) {
            return { ...cond, contentId: referencedId };
          }
        }
        return cond;
      })
      .filter(
        (cond) => cond.contentId || cond.contentIdx !== undefined,
      ) as ConditionalType[];
  }

  /**
   * Processes parentcontent to resolve qIdx to qId (parent's _id)
   * This ensures child questions have a reference to the parent's actual database ID
   */
  public static processParentContent(
    parentcontent: ContentType["parentcontent"],
    data: ContentType[],
    questionIdMap: Map<number, Types.ObjectId>,
  ): ContentType["parentcontent"] {
    if (!parentcontent) return undefined;

    // If qId already exists and is valid, populate qIdx if missing
    if (parentcontent.qId && parentcontent.qId.length > 0) {
      if (parentcontent.qIdx === undefined) {
        const parentQuestion = data.find(
          (q) => q._id?.toString() === parentcontent.qId?.toString(),
        );
        if (
          parentQuestion &&
          typeof parentQuestion.qIdx === "number" &&
          !isNaN(parentQuestion.qIdx)
        ) {
          return {
            ...parentcontent,
            qIdx: parentQuestion.qIdx,
          };
        }
      }
      return parentcontent;
    }

    // If qIdx exists, resolve it to the parent's _id
    if (parentcontent.qIdx !== undefined && !isNaN(parentcontent.qIdx)) {
      // Find the parent question by qIdx or array index
      let parentIndex = data.findIndex((q) => q.qIdx === parentcontent.qIdx);
      if (parentIndex === -1 && parentcontent.qIdx < data.length) {
        parentIndex = parentcontent.qIdx;
      }

      if (parentIndex !== -1) {
        const parentQuestion = data[parentIndex];
        // Get parent's _id (either existing or newly generated)
        const parentId = parentQuestion._id || questionIdMap.get(parentIndex);

        if (parentId) {
          return {
            ...parentcontent,
            qId: parentId.toString(),
            qIdx:
              typeof parentQuestion.qIdx === "number" &&
              !isNaN(parentQuestion.qIdx)
                ? parentQuestion.qIdx
                : parentcontent.qIdx,
          };
        }
      }
    }

    return parentcontent;
  }

  /**
   * Builds bulk write operations for upserting questions
   */
  public static buildBulkOperations(
    data: ContentType[],
    questionIdMap: Map<number, Types.ObjectId>,
    formId: string,
    page: number,
    existingContent: ContentType[] = [],
  ): any[] {
    const existingMap = new Map<string, ContentType>();
    let maxQIdx = -1;

    for (const eq of existingContent) {
      if (eq._id) {
        existingMap.set(eq._id.toString(), eq);
      }
      if (typeof eq.qIdx === "number" && !isNaN(eq.qIdx) && eq.qIdx > maxQIdx) {
        maxQIdx = eq.qIdx;
      }
    }

    for (const item of data) {
      if (
        typeof item.qIdx === "number" &&
        !isNaN(item.qIdx) &&
        item.qIdx > maxQIdx
      ) {
        maxQIdx = item.qIdx;
      }
    }

    return data.map((item, index) => {
      const { _id, ...rest } = item;
      const documentId = _id || questionIdMap.get(index);
      const existingItem = _id ? existingMap.get(_id.toString()) : undefined;

      let qIdx: number;
      if (typeof item.qIdx === "number" && !isNaN(item.qIdx)) {
        qIdx = item.qIdx;
      } else if (
        existingItem &&
        typeof existingItem.qIdx === "number" &&
        !isNaN(existingItem.qIdx)
      ) {
        qIdx = existingItem.qIdx;
      } else {
        maxQIdx += 1;
        qIdx = maxQIdx;
      }

      const processedConditional = this.processConditionals(
        rest.conditional,
        data,
        questionIdMap,
      );
      const processedParentContent = this.processParentContent(
        rest.parentcontent,
        data,
        questionIdMap,
      );

      return {
        updateOne: {
          // formId in the filter: an _id from another form can never be rewritten
          filter: { _id: documentId, formId },
          update: {
            $set: {
              ...rest,
              qIdx,
              conditional: processedConditional,
              parentcontent: processedParentContent,
              formId,
              page,
              updatedAt: new Date(),
            },
          },
          upsert: true,
          setDefaultsOnInsert: true,
        },
      };
    });
  }

  /**
   * Extracts IDs of questions to keep (not delete)
   */
  public static extractIdsToKeep(
    data: ContentType[],
  ): (Types.ObjectId | string)[] {
    return data
      .map((item) => item._id)
      .filter((id) => id && id.toString().length > 0) as (
      Types.ObjectId | string
    )[];
  }

  /**
   * Handles deletion of questions that are no longer in the data
   */
  public static async handleDeletions(
    formId: string,
    page: number,
    idsToKeep: (Types.ObjectId | string)[],
    existingContent: ContentType[],
  ): Promise<DeleteOperationResult> {
    const operations: Promise<any>[] = [];
    const deletedIds: Types.ObjectId[] = [];

    const toBeDeleted = await Content.find(
      { formId, page, _id: { $nin: idsToKeep } },
      { _id: 1, score: 1, conditional: 1, qIdx: 1, parentcontent: 1 },
      { lean: true },
    );

    if (toBeDeleted.length === 0) {
      return { operations, deletedIds };
    }

    // Collect all IDs to delete (including conditional children)
    const deleteIds = toBeDeleted.map(({ _id }) => _id);
    const conditionalIds = toBeDeleted
      .flatMap((item) => item.conditional?.map((con) => con.contentId) || [])
      .filter(Boolean);
    const allDeleteIds = [...deleteIds, ...conditionalIds];

    // Calculate deleted score
    const deletedScore = toBeDeleted
      .filter((i) => !i.parentcontent)
      .reduce((sum, { score = 0 }) => sum + score, 0);

    // Add delete operations
    operations.push(
      Content.deleteMany({ _id: { $in: allDeleteIds as never } }),
      Form.updateOne(
        { _id: formId },
        {
          $pull: { contentIds: { $in: allDeleteIds } },
          ...(deletedScore && { $inc: { totalscore: -deletedScore } }),
        },
      ),
      Content.updateMany(
        { "conditional.contentId": { $in: allDeleteIds as never } },
        { $pull: { conditional: { contentId: { $in: allDeleteIds } } } },
      ),
    );

    // Update qIdx for remaining questions
    const deletedIdx = toBeDeleted
      .map((i) => i.qIdx || 0)
      .sort((a, b) => a - b);
    const qIdxUpdateOps = this.buildQIdxUpdateOperations(
      existingContent,
      idsToKeep,
      deletedIdx,
    );
    operations.push(...qIdxUpdateOps);

    return { operations, deletedIds: allDeleteIds as Types.ObjectId[] };
  }

  /**
   * Builds operations to update qIdx after deletions
   */
  public static buildQIdxUpdateOperations(
    existingContent: ContentType[],
    idsToKeep: (Types.ObjectId | string)[],
    deletedIdx: number[],
  ): Promise<any>[] {
    const operations: Promise<any>[] = [];

    const remainingQuestions = existingContent.filter(
      (item) => item._id && idsToKeep.includes(item._id),
    );

    for (const item of remainingQuestions) {
      const currentIdx = item.qIdx || 0;
      const deletedBeforeCurrent = deletedIdx.filter(
        (delIdx) => delIdx < currentIdx,
      ).length;

      if (deletedBeforeCurrent > 0) {
        const newIdx = currentIdx - deletedBeforeCurrent;
        operations.push(
          Content.updateOne({ _id: item._id }, { $set: { qIdx: newIdx } }),
        );
      }
    }

    return operations;
  }

  /**
   * Executes all database operations in parallel
   */
  public static async executeOperations(
    bulkOps: any[],
    newIds: Types.ObjectId[],
    formId: string,
    deleteOperations: Promise<any>[],
  ): Promise<void> {
    const operations = [...deleteOperations];

    if (bulkOps.length > 0) {
      operations.push(Content.bulkWrite(bulkOps, { ordered: false }));
    }

    if (newIds.length > 0) {
      operations.push(
        Form.updateOne(
          { _id: formId },
          {
            $addToSet: { contentIds: { $each: newIds } },
            $set: { updatedAt: new Date() },
          },
        ),
      );
    }

    await Promise.all(operations);
  }

  /**
   * A page's current questions with display numbering, as the editor shows them.
   */
  public static async fetchNumberedPage(
    formId: string,
    page: number,
  ): Promise<ContentType[]> {
    const content = await this.fetchUpdatedContent(formId, page);
    const lastIdx = await getLastQuestionIdx(formId, page);
    return AddQuestionNumbering({ questions: content, lastIdx });
  }

  public static async fetchUpdatedContent(
    formId: string,
    page: number,
  ): Promise<ContentType[]> {
    return Content.find({ formId, page }, null, {
      lean: true,
      sort: { qIdx: 1 },
    });
  }

  public static convertStringToDate(val: string): Date | undefined {
    const date = new Date(val);

    if (isNaN(date.getTime())) {
      return;
    }

    return date;
  }

  // Check for changed key of content
  public static efficientChangeDetection(
    existing: ContentType[],
    incoming: ContentType[],
  ): boolean {
    if (existing.length !== incoming.length) {
      if (process.env.NODE_ENV === "DEV") {
        console.log(
          "⚡ Length difference detected:",
          existing.length,
          "vs",
          incoming.length,
        );
      }
      return false; // Changes detected
    }

    if (existing.length === 0) return true;

    const existingMap = new Map<string, ContentType>();
    for (const item of existing) {
      if (item._id) {
        existingMap.set(item._id.toString(), item);
      }
    }

    for (const incomingItem of incoming) {
      const { _id, ...incomingData } = incomingItem;

      if (!_id) {
        if (process.env.NODE_ENV === "DEV") {
          console.log("⚡ New item detected without ID");
        }
        return false;
      }

      const existingItem = existingMap.get(_id.toString());
      if (!existingItem) {
        if (process.env.NODE_ENV === "DEV") {
          console.log("⚡ Item not found in existing:", _id.toString());
        }
        return false;
      }

      const {
        _id: existingId,
        createdAt,
        updatedAt,
        ...existingData
      } = existingItem;

      if (!this.deepEqual(existingData, incomingData)) {
        return false;
      }
    }

    // No changes detected
    if (process.env.NODE_ENV === "DEV") {
      console.log("⚡ No changes detected in", existing.length, "items");
    }
    return true;
  }

  public static deepEqual(obj1: any, obj2: any): boolean {
    const cacheKey = this.generateCacheKey(obj1, obj2);

    if (this.comparisonCache.has(cacheKey)) {
      return this.comparisonCache.get(cacheKey)!;
    }

    const result = this.performDeepEqual(obj1, obj2);

    this.cacheResult(cacheKey, result);

    return result;
  }

  private static generateCacheKey(obj1: any, obj2: any): string {
    try {
      return JSON.stringify([obj1, obj2]);
    } catch {
      return `fallback_${Math.random()}`;
    }
  }

  private static cacheResult(key: string, result: boolean): void {
    if (this.comparisonCache.size >= this.CACHE_SIZE_LIMIT) {
      const firstKey = this.comparisonCache.keys().next().value;
      if (firstKey) {
        this.comparisonCache.delete(firstKey);
      }
    }

    this.comparisonCache.set(key, result);
  }

  private static performDeepEqual(obj1: any, obj2: any): boolean {
    if (obj1 === obj2) return true;

    if (obj1 == null || obj2 == null) {
      return obj1 === obj2;
    }

    if (typeof obj1 !== typeof obj2) {
      return false;
    }

    if (typeof obj1 !== "object") {
      return obj1 === obj2;
    }

    if (obj1 instanceof Date && obj2 instanceof Date) {
      return obj1.getTime() === obj2.getTime();
    }

    if (obj1 instanceof Date || obj2 instanceof Date) {
      return false;
    }

    if (Array.isArray(obj1) !== Array.isArray(obj2)) {
      return false;
    }

    if (Array.isArray(obj1)) {
      if (obj1.length !== obj2.length) return false;

      for (let i = 0; i < obj1.length; i++) {
        if (!this.performDeepEqual(obj1[i], obj2[i])) {
          return false;
        }
      }
      return true;
    }

    if (
      obj1.toString &&
      obj2.toString &&
      typeof obj1.toString === "function" &&
      typeof obj2.toString === "function"
    ) {
      try {
        const str1 = obj1.toString();
        const str2 = obj2.toString();
        if (str1.length === 24 && str2.length === 24) {
          return str1 === str2;
        }
      } catch {
        // Not ObjectIds, continue with regular comparison
      }
    }

    const keys1 = Object.keys(obj1);
    const keys2 = Object.keys(obj2);

    if (keys1.length !== keys2.length) {
      return false;
    }

    for (const key of keys1) {
      if (!keys2.includes(key)) {
        return false;
      }

      if (!this.performDeepEqual(obj1[key], obj2[key])) {
        return false;
      }
    }

    return true;
  }

  public static async calculateFormTotalScore(
    formId: string,
  ): Promise<{ totalscore: number; extraScore: number }> {
    const allContent = await Content.find(
      { formId, parentcontent: { $exists: false } },
      { score: 1, isBonusScore: 1 },
      { lean: true },
    );

    let totalscore = 0;
    let extraScore = 0;
    for (const { score = 0, isBonusScore } of allContent) {
      if (isBonusScore) extraScore += score;
      else totalscore += score;
    }

    return { totalscore, extraScore };
  }
}

export default QuestionService;
