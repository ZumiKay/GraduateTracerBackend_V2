import { Types } from "mongoose";
import { ContentType } from "../model/Content.model";
import { ResponseSetType, ScoringMethod } from "../model/Response.model";

/**
 * Scoring rules for questions with conditional (child) questions.
 *
 * A child question only appears after a particular answer to its parent, so
 * its points sit inside the parent's points: the form's maximum score counts
 * top-level questions only (QuestionService.calculateFormTotalScore), and a
 * respondent's total must do the same, or a correct child is counted twice.
 *
 * Default (split score): a question's score covers itself and everything under
 * it. Its own answer is worth its score minus the scores of the children that
 * were shown, e.g. a parent worth 15 with two shown children worth 5 each is
 * split 5 / 5 / 5, so a wrong parent loses only 5. The same rule applies at
 * every level. A child that was not shown gives its points back to the parent;
 * one that was shown but skipped does not.
 * `score` on an answer stays the grade out of the question's full score; what
 * it counts for after the split is in `splitScore` / `splitMaxScore`.
 *
 * Shared score (parent.useSharedScore): the parent and its children share one
 * score. Children are worth the parent's score, and the child the respondent
 * answered decides the result for both: a correct child gives full marks to
 * the parent and the child, counted once in the total.
 * Strict (parent.isStrictSharedScore): the parent's own answer must also be
 * fully correct, otherwise the parent and its children score 0.
 */

export type ScoringQuestion = Pick<
  ContentType,
  | "_id"
  | "score"
  | "isBonusScore"
  | "useChildScoreSum"
  | "useSharedScore"
  | "isStrictSharedScore"
  | "parentcontent"
>;

export const questionIdOf = (
  question: ResponseSetType["question"] | undefined | null,
): string => {
  if (!question) return "";
  if (typeof question === "string") return question;
  if (question instanceof Types.ObjectId) return question.toString();
  return (question as ContentType)._id?.toString() ?? "";
};

const idOf = (q: ScoringQuestion): string => q._id?.toString() ?? "";
const parentIdOf = (q: ScoringQuestion): string | undefined =>
  q.parentcontent?.qId ? q.parentcontent.qId.toString() : undefined;

export const isSharedScoreParent = (q?: ScoringQuestion): boolean =>
  !!q?.useSharedScore && !q.isBonusScore;

/** No scoring mode is switched on: the parent's score is split with its children */
const isSplitScoreParent = (q: ScoringQuestion): boolean =>
  !q.isBonusScore && !q.useSharedScore && !q.useChildScoreSum && (q.score ?? 0) > 0;

const round2 = (n: number): number => Math.round(n * 100) / 100;

const isEmptyAnswer = (response: unknown): boolean =>
  response === undefined ||
  response === null ||
  response === "" ||
  (Array.isArray(response) && response.length === 0);

/**
 * The option indexes chosen in an answer to a choice question, or undefined
 * when the answer isn't in a form that can be read as options.
 */
const chosenOptions = (response: unknown): number[] | undefined => {
  if (isEmptyAnswer(response)) return [];
  const value =
    typeof response === "object" && !Array.isArray(response) && "key" in (response as object)
      ? (response as { key: unknown }).key
      : response;
  if (isEmptyAnswer(value)) return [];
  const options = (Array.isArray(value) ? value : [value]).map((v) =>
    typeof v === "number" || (typeof v === "string" && /^\d+$/.test(v)) ? Number(v) : NaN,
  );
  return options.some(Number.isNaN) ? undefined : options;
};

/**
 * Whether the respondent was shown a child question. Read from the parent's
 * answer, because skipped children may be missing from the submission and
 * hidden ones may be sent as empty answers.
 */
const wasChildShown = (
  child: ScoringQuestion,
  parentResponse: ResponseSetType | undefined,
  childResponse: ResponseSetType | undefined,
): boolean => {
  const optIdx = child.parentcontent?.optIdx;
  const chosen = parentResponse ? chosenOptions(parentResponse.response) : undefined;
  if (chosen && optIdx !== undefined && optIdx !== null) {
    return chosen.includes(Number(optIdx));
  }
  return !!childResponse && !isEmptyAnswer(childResponse.response);
};

const buildTree = (contents: ScoringQuestion[]) => {
  const byId = new Map<string, ScoringQuestion>();
  const children = new Map<string, ScoringQuestion[]>();
  for (const q of contents) {
    const id = idOf(q);
    if (id) byId.set(id, q);
  }
  for (const q of contents) {
    const parentId = parentIdOf(q);
    if (!parentId || !byId.has(parentId)) continue;
    const list = children.get(parentId) ?? [];
    list.push(q);
    children.set(parentId, list);
  }

  const depthOf = (q: ScoringQuestion): number => {
    let depth = 0;
    const seen = new Set<string>();
    let parentId = parentIdOf(q);
    while (parentId && byId.has(parentId) && !seen.has(parentId)) {
      seen.add(parentId);
      depth++;
      parentId = parentIdOf(byId.get(parentId)!);
    }
    return depth;
  };

  return { byId, children, depthOf };
};

/**
 * Applies the shared-score rule to automatically scored answers. Returns a
 * new array; the input is not changed.
 */
export const applySharedScores = (
  responseset: ResponseSetType[],
  contents: ScoringQuestion[],
): ResponseSetType[] => {
  const result = responseset.map((r) => ({ ...r }));
  const responseById = new Map(
    result.map((r) => [questionIdOf(r.question), r] as const),
  );
  const { children, depthOf } = buildTree(contents);

  // Deepest parents first, so a shared group nested inside another one is
  // settled before its own parent reads it
  const sharedParents = contents
    .filter((q) => isSharedScoreParent(q) && responseById.has(idOf(q)))
    .sort((a, b) => depthOf(b) - depthOf(a));

  for (const parent of sharedParents) {
    const parentResponse = responseById.get(idOf(parent))!;
    const maxScore = parent.score ?? 0;

    // Children the respondent answered and that could be scored automatically
    const scoredChildren = (children.get(idOf(parent)) ?? [])
      .map((child) => responseById.get(idOf(child)))
      .filter(
        (r): r is ResponseSetType =>
          !!r && typeof r.score === "number" && r.scoringMethod !== ScoringMethod.MANUAL,
      );

    // No child was answered: the parent keeps the score of its own answer
    if (scoredChildren.length === 0) continue;

    let sharedScore = Math.min(
      maxScore,
      Math.max(...scoredChildren.map((r) => r.score as number)),
    );

    // Strict: a wrong (or only partly right) parent answer means 0 for the
    // whole question. Only applies when the parent has an answer key.
    const isParentAutoScored =
      typeof parentResponse.score === "number" &&
      parentResponse.scoringMethod !== ScoringMethod.MANUAL;
    if (
      parent.isStrictSharedScore &&
      isParentAutoScored &&
      (parentResponse.score as number) < maxScore
    ) {
      sharedScore = 0;
    }

    for (const r of [parentResponse, ...scoredChildren]) {
      r.score = sharedScore;
      r.scoringMethod = ScoringMethod.AUTO;
    }
  }

  return result;
};

/**
 * Manual grading: a score the owner gives to any question of a shared group
 * becomes the score of the whole group (parent and answered children).
 * `editedScores` maps question id to the new score. Changes `responseset`
 * in place.
 */
export const mirrorSharedScoreEdits = (
  responseset: ResponseSetType[],
  contents: ScoringQuestion[],
  editedScores: Map<string, number>,
): void => {
  const responseById = new Map(
    responseset.map((r) => [questionIdOf(r.question), r] as const),
  );
  const { children } = buildTree(contents);

  for (const parent of contents) {
    if (!isSharedScoreParent(parent)) continue;
    const parentId = idOf(parent);
    const members = [parentId, ...(children.get(parentId) ?? []).map(idOf)].filter(
      (id) => responseById.has(id),
    );
    const edited = members.filter((id) => editedScores.has(id));
    if (edited.length === 0) continue;

    const value = editedScores.has(parentId)
      ? editedScores.get(parentId)!
      : Math.max(...edited.map((id) => editedScores.get(id)!));

    for (const id of members) {
      const r = responseById.get(id)!;
      r.score = value;
      r.scoringMethod = ScoringMethod.MANUAL;
    }
  }
};

/**
 * Split score: a parent's own answer is all or nothing. A partly right
 * checkbox answer gets 0 for the parent's own part, and the children still
 * earn theirs. Only for automatically scored parents with scored children;
 * other questions keep their partial credit. Returns a new array.
 */
export const applySplitScoreParents = (
  responseset: ResponseSetType[],
  contents: ScoringQuestion[],
): ResponseSetType[] => {
  const { byId, children } = buildTree(contents);
  return responseset.map((r) => {
    const id = questionIdOf(r.question);
    const question = byId.get(id);
    if (
      !question ||
      !isSplitScoreParent(question) ||
      !(children.get(id) ?? []).some((child) => (child.score ?? 0) > 0) ||
      r.scoringMethod !== ScoringMethod.AUTO ||
      typeof r.score !== "number" ||
      r.score >= (question.score ?? 0)
    ) {
      return r;
    }
    return { ...r, score: 0 };
  });
};

interface SplitPart {
  score?: number;
  maxScore: number;
}

/**
 * Walks the questions once and returns the respondent's total, plus what each
 * split parent's own answer counts for. Each top-level question counts once,
 * together with its children:
 * - split score (default): own part plus the children that were shown
 * - shared score: the parent's score (it already holds the group's result)
 * - bonus parent: parent plus children
 * - distributed score: parent plus children, never more than the parent is worth
 * Answers in `excludeIds` are left out (they are counted as extra score).
 */
const scoreResponse = (
  responseset: ResponseSetType[],
  contents: ScoringQuestion[],
  excludeIds: Set<string>,
): { total: number; splits: Map<string, SplitPart> } => {
  const responseById = new Map<string, ResponseSetType>();
  // Answers without a question reference can't belong to a parent: count them as they are
  let total = 0;
  for (const r of responseset) {
    const id = questionIdOf(r.question);
    if (id) responseById.set(id, r);
    else if (typeof r.score === "number") total += r.score;
  }
  const scoreOf = (id: string): number | undefined => {
    const score = excludeIds.has(id) ? undefined : responseById.get(id)?.score;
    return typeof score === "number" ? score : undefined;
  };

  const { byId, children } = buildTree(contents);
  const visited = new Set<string>();
  const splits = new Map<string, SplitPart>();

  const contribution = (q: ScoringQuestion): number => {
    const id = idOf(q);
    if (visited.has(id)) return 0;
    visited.add(id);

    const own = scoreOf(id);
    if (isSharedScoreParent(q)) return own ?? 0;

    const maxScore = q.score ?? 0;
    const allChildren = children.get(id) ?? [];

    if (isSplitScoreParent(q)) {
      const shown = allChildren.filter((child) =>
        wasChildShown(child, responseById.get(id), responseById.get(idOf(child))),
      );
      const shownPoints = shown.reduce((sum, child) => sum + (child.score ?? 0), 0);
      const ownMax = Math.max(0, maxScore - shownPoints);
      const ownPart =
        own === undefined ? undefined : round2((Math.min(own, maxScore) / maxScore) * ownMax);
      if (shownPoints > 0) splits.set(id, { score: ownPart, maxScore: ownMax });

      const childSum = shown.reduce((sum, child) => sum + contribution(child), 0);
      return Math.min(maxScore, (ownPart ?? 0) + childSum);
    }

    const sum = allChildren.reduce((acc, child) => acc + contribution(child), own ?? 0);
    return q.isBonusScore || maxScore <= 0 ? sum : Math.min(maxScore, sum);
  };

  for (const q of contents) {
    const parentId = parentIdOf(q);
    if (!parentId || !byId.has(parentId)) total += contribution(q);
  }

  // Answers to questions that are no longer in the form still count
  for (const id of responseById.keys()) {
    if (!byId.has(id)) total += scoreOf(id) ?? 0;
  }

  return { total: round2(total), splits };
};

/** A respondent's total score (see scoreResponse for the rules). */
export const calculateResponseTotal = (
  responseset: ResponseSetType[],
  contents: ScoringQuestion[],
  excludeIds: Set<string> = new Set(),
): number => scoreResponse(responseset, contents, excludeIds).total;

/**
 * Records on each answer what it counts for after the split, so score displays
 * add up to the total. Changes `responseset` in place.
 */
export const setSplitScores = (
  responseset: ResponseSetType[],
  contents: ScoringQuestion[],
): void => {
  const { splits } = scoreResponse(responseset, contents, new Set());
  for (const r of responseset) {
    const split = splits.get(questionIdOf(r.question));
    r.splitScore = split?.score;
    r.splitMaxScore = split?.maxScore;
  }
};
