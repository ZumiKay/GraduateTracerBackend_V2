"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.setSplitScores = exports.calculateResponseTotal = exports.applySplitScoreParents = exports.mirrorSharedScoreEdits = exports.applySharedScores = exports.wasChildShown = exports.isSharedScoreParent = exports.questionIdOf = void 0;
const mongoose_1 = require("mongoose");
const Response_model_1 = require("../model/Response.model");
const questionIdOf = (question) => {
    if (!question)
        return "";
    if (typeof question === "string")
        return question;
    if (question instanceof mongoose_1.Types.ObjectId)
        return question.toString();
    return question._id?.toString() ?? "";
};
exports.questionIdOf = questionIdOf;
const idOf = (q) => q._id?.toString() ?? "";
const parentIdOf = (q) => q.parentcontent?.qId ? q.parentcontent.qId.toString() : undefined;
const isSharedScoreParent = (q) => !!q?.useSharedScore && !q.isBonusScore;
exports.isSharedScoreParent = isSharedScoreParent;
/** No scoring mode is switched on: the parent's score is split with its children */
const isSplitScoreParent = (q) => !q.isBonusScore && !q.useSharedScore && !q.useChildScoreSum && (q.score ?? 0) > 0;
const round2 = (n) => Math.round(n * 100) / 100;
const isEmptyAnswer = (response) => response === undefined ||
    response === null ||
    response === "" ||
    (Array.isArray(response) && response.length === 0);
/**
 * The option indexes chosen in an answer to a choice question, or undefined
 * when the answer isn't in a form that can be read as options.
 */
const chosenOptions = (response) => {
    if (isEmptyAnswer(response))
        return [];
    const value = typeof response === "object" && !Array.isArray(response) && "key" in response
        ? response.key
        : response;
    if (isEmptyAnswer(value))
        return [];
    const options = (Array.isArray(value) ? value : [value]).map((v) => typeof v === "number" || (typeof v === "string" && /^\d+$/.test(v)) ? Number(v) : NaN);
    return options.some(Number.isNaN) ? undefined : options;
};
/**
 * Whether the respondent was shown a child question. Read from the parent's
 * answer, because skipped children may be missing from the submission and
 * hidden ones may be sent as empty answers.
 */
const wasChildShown = (child, parentResponse, childResponse) => {
    const optIdx = child.parentcontent?.optIdx;
    const chosen = parentResponse ? chosenOptions(parentResponse.response) : undefined;
    if (chosen && optIdx !== undefined && optIdx !== null) {
        return chosen.includes(Number(optIdx));
    }
    return !!childResponse && !isEmptyAnswer(childResponse.response);
};
exports.wasChildShown = wasChildShown;
const buildTree = (contents) => {
    const byId = new Map();
    const children = new Map();
    for (const q of contents) {
        const id = idOf(q);
        if (id)
            byId.set(id, q);
    }
    for (const q of contents) {
        const parentId = parentIdOf(q);
        if (!parentId || !byId.has(parentId))
            continue;
        const list = children.get(parentId) ?? [];
        list.push(q);
        children.set(parentId, list);
    }
    const depthOf = (q) => {
        let depth = 0;
        const seen = new Set();
        let parentId = parentIdOf(q);
        while (parentId && byId.has(parentId) && !seen.has(parentId)) {
            seen.add(parentId);
            depth++;
            parentId = parentIdOf(byId.get(parentId));
        }
        return depth;
    };
    return { byId, children, depthOf };
};
/**
 * Applies the shared-score rule to automatically scored answers. Returns a
 * new array; the input is not changed.
 */
const applySharedScores = (responseset, contents) => {
    const result = responseset.map((r) => ({ ...r }));
    const responseById = new Map(result.map((r) => [(0, exports.questionIdOf)(r.question), r]));
    const { children, depthOf } = buildTree(contents);
    // Deepest parents first, so a shared group nested inside another one is
    // settled before its own parent reads it
    const sharedParents = contents
        .filter((q) => (0, exports.isSharedScoreParent)(q) && responseById.has(idOf(q)))
        .sort((a, b) => depthOf(b) - depthOf(a));
    for (const parent of sharedParents) {
        const parentResponse = responseById.get(idOf(parent));
        const maxScore = parent.score ?? 0;
        // Children the respondent answered and that could be scored automatically
        const scoredChildren = (children.get(idOf(parent)) ?? [])
            .map((child) => responseById.get(idOf(child)))
            .filter((r) => !!r && typeof r.score === "number" && r.scoringMethod !== Response_model_1.ScoringMethod.MANUAL);
        // No child was answered: the parent keeps the score of its own answer
        if (scoredChildren.length === 0)
            continue;
        let sharedScore = Math.min(maxScore, Math.max(...scoredChildren.map((r) => r.score)));
        // Strict: a wrong (or only partly right) parent answer means 0 for the
        // whole question. Only applies when the parent has an answer key.
        const isParentAutoScored = typeof parentResponse.score === "number" &&
            parentResponse.scoringMethod !== Response_model_1.ScoringMethod.MANUAL;
        if (parent.isStrictSharedScore &&
            isParentAutoScored &&
            parentResponse.score < maxScore) {
            sharedScore = 0;
        }
        for (const r of [parentResponse, ...scoredChildren]) {
            r.score = sharedScore;
            r.scoringMethod = Response_model_1.ScoringMethod.AUTO;
        }
    }
    return result;
};
exports.applySharedScores = applySharedScores;
/**
 * Manual grading: a score the owner gives to any question of a shared group
 * becomes the score of the whole group (parent and answered children).
 * `editedScores` maps question id to the new score. Changes `responseset`
 * in place.
 */
const mirrorSharedScoreEdits = (responseset, contents, editedScores) => {
    const responseById = new Map(responseset.map((r) => [(0, exports.questionIdOf)(r.question), r]));
    const { children } = buildTree(contents);
    for (const parent of contents) {
        if (!(0, exports.isSharedScoreParent)(parent))
            continue;
        const parentId = idOf(parent);
        const members = [parentId, ...(children.get(parentId) ?? []).map(idOf)].filter((id) => responseById.has(id));
        const edited = members.filter((id) => editedScores.has(id));
        if (edited.length === 0)
            continue;
        const value = editedScores.has(parentId)
            ? editedScores.get(parentId)
            : Math.max(...edited.map((id) => editedScores.get(id)));
        for (const id of members) {
            const r = responseById.get(id);
            r.score = value;
            r.scoringMethod = Response_model_1.ScoringMethod.MANUAL;
        }
    }
};
exports.mirrorSharedScoreEdits = mirrorSharedScoreEdits;
/**
 * Split score: a parent's own answer is all or nothing. A partly right
 * checkbox answer gets 0 for the parent's own part, and the children still
 * earn theirs. Only for automatically scored parents with scored children;
 * other questions keep their partial credit. Returns a new array.
 */
const applySplitScoreParents = (responseset, contents) => {
    const { byId, children } = buildTree(contents);
    return responseset.map((r) => {
        const id = (0, exports.questionIdOf)(r.question);
        const question = byId.get(id);
        if (!question ||
            !isSplitScoreParent(question) ||
            !(children.get(id) ?? []).some((child) => (child.score ?? 0) > 0) ||
            r.scoringMethod !== Response_model_1.ScoringMethod.AUTO ||
            typeof r.score !== "number" ||
            r.score >= (question.score ?? 0)) {
            return r;
        }
        return { ...r, score: 0 };
    });
};
exports.applySplitScoreParents = applySplitScoreParents;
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
const scoreResponse = (responseset, contents, excludeIds) => {
    const responseById = new Map();
    // Answers without a question reference can't belong to a parent: count them as they are
    let total = 0;
    for (const r of responseset) {
        const id = (0, exports.questionIdOf)(r.question);
        if (id)
            responseById.set(id, r);
        else if (typeof r.score === "number")
            total += r.score;
    }
    const scoreOf = (id) => {
        const score = excludeIds.has(id) ? undefined : responseById.get(id)?.score;
        return typeof score === "number" ? score : undefined;
    };
    const { byId, children } = buildTree(contents);
    const visited = new Set();
    const splits = new Map();
    const contribution = (q) => {
        const id = idOf(q);
        if (visited.has(id))
            return 0;
        visited.add(id);
        const own = scoreOf(id);
        if ((0, exports.isSharedScoreParent)(q))
            return own ?? 0;
        const maxScore = q.score ?? 0;
        const allChildren = children.get(id) ?? [];
        if (isSplitScoreParent(q)) {
            const shown = allChildren.filter((child) => (0, exports.wasChildShown)(child, responseById.get(id), responseById.get(idOf(child))));
            const shownPoints = shown.reduce((sum, child) => sum + (child.score ?? 0), 0);
            const ownMax = Math.max(0, maxScore - shownPoints);
            const ownPart = own === undefined ? undefined : round2((Math.min(own, maxScore) / maxScore) * ownMax);
            if (shownPoints > 0)
                splits.set(id, { score: ownPart, maxScore: ownMax });
            const childSum = shown.reduce((sum, child) => sum + contribution(child), 0);
            return Math.min(maxScore, (ownPart ?? 0) + childSum);
        }
        const sum = allChildren.reduce((acc, child) => acc + contribution(child), own ?? 0);
        return q.isBonusScore || maxScore <= 0 ? sum : Math.min(maxScore, sum);
    };
    for (const q of contents) {
        const parentId = parentIdOf(q);
        if (!parentId || !byId.has(parentId))
            total += contribution(q);
    }
    // Answers to questions that are no longer in the form still count
    for (const id of responseById.keys()) {
        if (!byId.has(id))
            total += scoreOf(id) ?? 0;
    }
    return { total: round2(total), splits };
};
/** A respondent's total score (see scoreResponse for the rules). */
const calculateResponseTotal = (responseset, contents, excludeIds = new Set()) => scoreResponse(responseset, contents, excludeIds).total;
exports.calculateResponseTotal = calculateResponseTotal;
/**
 * Records on each answer what it counts for after the split, so score displays
 * add up to the total. Changes `responseset` in place.
 */
const setSplitScores = (responseset, contents) => {
    const { splits } = scoreResponse(responseset, contents, new Set());
    for (const r of responseset) {
        const split = splits.get((0, exports.questionIdOf)(r.question));
        r.splitScore = split?.score;
        r.splitMaxScore = split?.maxScore;
    }
};
exports.setSplitScores = setSplitScores;
