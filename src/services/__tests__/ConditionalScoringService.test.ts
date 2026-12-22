import { Types } from "mongoose";
import { ResponseSetType, ScoringMethod } from "../../model/Response.model";
import {
  applySharedScores,
  applySplitScoreParents,
  calculateResponseTotal,
  mirrorSharedScoreEdits,
  setSplitScores,
  ScoringQuestion,
} from "../ConditionalScoringService";
import QuestionService from "../Question.Service";
import { ContentType, QuestionType } from "../../model/Content.model";

const P = new Types.ObjectId().toString(); // parent, worth 5
const C1 = new Types.ObjectId().toString(); // child shown for option 0
const C2 = new Types.ObjectId().toString(); // child shown for option 1
const T = new Types.ObjectId().toString(); // another top-level question, worth 3

const child = (id: string, score = 5): ScoringQuestion =>
  ({ _id: id, score, parentcontent: { qId: P, optIdx: 0 } }) as never;

const form = (parent: Partial<ScoringQuestion> = {}): ScoringQuestion[] => [
  { _id: P, score: 5, ...parent } as never,
  child(C1),
  child(C2),
  { _id: T, score: 3 } as never,
];

const auto = (question: string, score: number): ResponseSetType =>
  ({ question, response: "x", score, scoringMethod: ScoringMethod.AUTO }) as never;

const scoreOf = (set: ResponseSetType[], id: string) =>
  set.find((r) => r.question === id)?.score;

describe("ConditionalScoringService", () => {
  describe("calculateResponseTotal", () => {
    it("counts a correct child inside its parent, never on top of it", () => {
      const set = [auto(P, 5), auto(C1, 5), auto(T, 3)];
      expect(calculateResponseTotal(set, form())).toBe(8); // was 13 (max is 8)
    });

    it("still gives credit for a correct child when the parent was wrong", () => {
      const set = [auto(P, 0), auto(C1, 4)];
      expect(calculateResponseTotal(set, form())).toBe(4);
    });

    it("keeps bonus parents as before: parent plus children", () => {
      const set = [auto(P, 5), auto(C1, 5)];
      expect(calculateResponseTotal(set, form({ isBonusScore: true }))).toBe(10);
    });

    it("leaves out excluded answers and still counts answers to removed questions", () => {
      const removed = new Types.ObjectId().toString();
      const set = [auto(T, 3), auto(removed, 2), auto(C1, 5)];
      expect(calculateResponseTotal(set, form(), new Set([C1]))).toBe(5);
    });

    it("works with ObjectId question references as stored in the database", () => {
      const set = [
        { question: new Types.ObjectId(P), score: 5 },
        { question: new Types.ObjectId(C1), score: 5 },
      ] as never;
      expect(calculateResponseTotal(set, form())).toBe(5);
    });
  });

  // Parent 15 (checkbox: 0 Python, 1 JavaScript, 2 HTML; key [0, 1])
  // - C1 worth 5, shown for option 0
  // - C2 worth 5, shown for option 1, with a child G worth 2 shown for its option 0
  describe("split score (default)", () => {
    const G = new Types.ObjectId().toString();
    const contents = (parent: Partial<ScoringQuestion> = {}): ScoringQuestion[] =>
      [
        { _id: P, score: 15, ...parent },
        { _id: C1, score: 5, parentcontent: { qId: P, optIdx: 0 } },
        { _id: C2, score: 5, parentcontent: { qId: P, optIdx: 1 } },
        { _id: G, score: 2, parentcontent: { qId: C2, optIdx: 0 } },
      ] as never;
    const ans = (question: string, response: unknown, score?: number): ResponseSetType =>
      ({ question, response, score, scoringMethod: ScoringMethod.AUTO }) as never;
    const grade = (set: ResponseSetType[], questions = contents()) => {
      const graded = applySplitScoreParents(set, questions);
      setSplitScores(graded, questions);
      return { graded, total: calculateResponseTotal(graded, questions) };
    };

    it.each([
      ["everything right", [ans(P, [0, 1], 15), ans(C1, "def", 5), ans(C2, 0, 5), ans(G, 0, 2)], 15],
      ["parent also ticks HTML", [ans(P, [0, 1, 2], 10), ans(C1, "def", 5), ans(C2, 0, 5), ans(G, 0, 2)], 10],
      ["child 1 wrong", [ans(P, [0, 1], 15), ans(C1, "fn", 0), ans(C2, 0, 5), ans(G, 0, 2)], 10],
      ["grandchild wrong", [ans(P, [0, 1], 15), ans(C1, "def", 5), ans(C2, 0, 5), ans(G, 1, 0)], 13],
      ["child 2 wrong, grandchild hidden", [ans(P, [0, 1], 15), ans(C1, "def", 5), ans(C2, 1, 0)], 10],
      ["ticks only Python", [ans(P, [0], 8), ans(C1, "def", 5)], 5],
      ["everything wrong", [ans(P, [0, 1, 2], 10), ans(C1, "x", 0), ans(C2, 1, 0)], 0],
    ])("%s", (_name, set, expected) => {
      expect(grade(set as ResponseSetType[]).total).toBe(expected);
    });

    it("records what each parent's own answer counts for", () => {
      const { graded } = grade([
        ans(P, [0, 1], 15), ans(C1, "def", 5), ans(C2, 0, 5), ans(G, 0, 2),
      ]);
      expect(graded.map((r) => [r.splitScore, r.splitMaxScore])).toEqual([
        [5, 5], [undefined, undefined], [3, 3], [undefined, undefined],
      ]);
    });

    it("skipping a shown child doesn't give its points to the parent", () => {
      expect(grade([ans(P, [0, 1], 15), ans(C2, 0, 5), ans(G, 0, 2)]).total).toBe(10);
      expect(grade([ans(P, [0, 1], 15), ans(C1, "", 0), ans(C2, 0, 5), ans(G, 0, 2)]).total).toBe(10);
    });

    it("a hidden child sent as an empty answer gives its points back", () => {
      expect(grade([ans(P, [0, 1], 15), ans(C1, "def", 5), ans(C2, 0, 5), ans(G, "", 0)]).total).toBe(13);
      expect(grade([ans(P, [2], 15), ans(C1, "", 0), ans(C2, "", 0)]).total).toBe(15);
    });

    it("single choice: only the child of the chosen option takes points", () => {
      const questions = [
        { _id: P, score: 15 },
        { _id: C1, score: 10, parentcontent: { qId: P, optIdx: 0 } },
        { _id: C2, score: 10, parentcontent: { qId: P, optIdx: 1 } },
      ] as never;
      expect(calculateResponseTotal([ans(P, 0, 15), ans(C1, "a", 10)], questions)).toBe(15);
      expect(calculateResponseTotal([ans(P, 0, 15), ans(C1, "a", 0)], questions)).toBe(5);
      expect(calculateResponseTotal([ans(P, 1, 0), ans(C2, "a", 10)], questions)).toBe(10);
    });

    it("reads { key, val } answers and never goes over the parent's score", () => {
      const questions = contents({ score: 8 });
      const set = [ans(P, { key: [0, 1], val: ["a", "b"] }, 8), ans(C1, "def", 5), ans(C2, 1, 5)];
      expect(calculateResponseTotal(set, questions)).toBe(8);
    });

    it("scales a partial grade the owner gives to the parent", () => {
      const set = [
        { ...ans(P, [0, 1], 7.5), scoringMethod: ScoringMethod.MANUAL }, ans(C1, "x", 0), ans(C2, 1, 0),
      ];
      expect(grade(set).total).toBe(2.5);
    });

    it("keeps partial credit when there are no scored children or another mode is on", () => {
      const partial = [ans(P, [0], 8)];
      const alone = [{ _id: P, score: 15 }] as never;
      expect(applySplitScoreParents(partial, alone)[0].score).toBe(8);
      expect(applySplitScoreParents(partial, contents({ useChildScoreSum: true }))[0].score).toBe(8);
      expect(applySplitScoreParents(partial, contents({ useSharedScore: true }))[0].score).toBe(8);
    });
  });

  describe("applySharedScores", () => {
    it("a correct child gives full marks to the parent and the child, counted once", () => {
      const contents = form({ useSharedScore: true });
      const set = applySharedScores([auto(P, 0), auto(C1, 5), auto(T, 3)], contents);
      expect(scoreOf(set, P)).toBe(5);
      expect(scoreOf(set, C1)).toBe(5);
      expect(calculateResponseTotal(set, contents)).toBe(8);
    });

    it("the child decides: a wrong child means 0 for the group", () => {
      const set = applySharedScores([auto(P, 5), auto(C1, 0)], form({ useSharedScore: true }));
      expect(scoreOf(set, P)).toBe(0);
      expect(scoreOf(set, C1)).toBe(0);
    });

    it("a partly correct child passes its partial score to the parent", () => {
      const set = applySharedScores([auto(P, 5), auto(C1, 2.5)], form({ useSharedScore: true }));
      expect(scoreOf(set, P)).toBe(2.5);
    });

    it("keeps the parent's own score when no child was answered", () => {
      const set = applySharedScores([auto(P, 5)], form({ useSharedScore: true }));
      expect(scoreOf(set, P)).toBe(5);
    });

    it("strict: a wrong parent answer gives 0 to the parent and child", () => {
      const contents = form({ useSharedScore: true, isStrictSharedScore: true });
      const set = applySharedScores([auto(P, 0), auto(C1, 5)], contents);
      expect(scoreOf(set, P)).toBe(0);
      expect(scoreOf(set, C1)).toBe(0);
      expect(calculateResponseTotal(set, contents)).toBe(0);
    });

    it("strict: a correct parent and correct child give full marks", () => {
      const contents = form({ useSharedScore: true, isStrictSharedScore: true });
      const set = applySharedScores([auto(P, 5), auto(C1, 5)], contents);
      expect(scoreOf(set, P)).toBe(5);
      expect(scoreOf(set, C1)).toBe(5);
    });

    it("topic picker: a parent with no answer key takes the chosen follow-up's score", () => {
      const contents = form({ useSharedScore: true });
      const picked = { question: P, score: undefined, scoringMethod: ScoringMethod.MANUAL } as never;

      const right = applySharedScores([picked, auto(C2, 5), auto(T, 3)], contents);
      expect(scoreOf(right, P)).toBe(5);
      expect(right.every((r) => r.scoringMethod === ScoringMethod.AUTO)).toBe(true);
      expect(calculateResponseTotal(right, contents)).toBe(8);

      const wrong = applySharedScores([picked, auto(C2, 0)], contents);
      expect(scoreOf(wrong, P)).toBe(0);
    });

    it("strict is skipped when the parent has no answer key to check", () => {
      const contents = form({ useSharedScore: true, isStrictSharedScore: true });
      const manualParent = {
        question: P,
        score: undefined,
        scoringMethod: ScoringMethod.MANUAL,
      } as never;
      const set = applySharedScores([manualParent, auto(C1, 5)], contents);
      expect(scoreOf(set, P)).toBe(5);
      expect(set[0].scoringMethod).toBe(ScoringMethod.AUTO);
    });

    it("does nothing without shared score and doesn't change its input", () => {
      const input = [auto(P, 0), auto(C1, 5)];
      const set = applySharedScores(input, form());
      expect(set).toEqual(input);
      expect(applySharedScores(input, form({ useSharedScore: true }))).not.toBe(input);
      expect(input[0].score).toBe(0);
    });
  });

  describe("mirrorSharedScoreEdits", () => {
    it("a grade given to a child becomes the score of the whole group", () => {
      const set = [auto(P, 0), auto(C1, 0), auto(T, 3)];
      mirrorSharedScoreEdits(set, form({ useSharedScore: true }), new Map([[C1, 4]]));
      expect(scoreOf(set, P)).toBe(4);
      expect(scoreOf(set, C1)).toBe(4);
      expect(scoreOf(set, T)).toBe(3);
      expect(set[0].scoringMethod).toBe(ScoringMethod.MANUAL);
    });

    it("the parent's grade wins when both are edited at once", () => {
      const set = [auto(P, 0), auto(C1, 0)];
      mirrorSharedScoreEdits(
        set,
        form({ useSharedScore: true }),
        new Map([
          [P, 2],
          [C1, 5],
        ]),
      );
      expect(scoreOf(set, P)).toBe(2);
      expect(scoreOf(set, C1)).toBe(2);
    });

    it("leaves groups without shared score alone", () => {
      const set = [auto(P, 0), auto(C1, 0)];
      mirrorSharedScoreEdits(set, form(), new Map([[C1, 4]]));
      expect(scoreOf(set, P)).toBe(0);
    });
  });

  describe("QuestionService.applySharedScoreToChildren", () => {
    const q = (overrides: Partial<ContentType>): ContentType =>
      ({ type: QuestionType.MultipleChoice, ...overrides }) as ContentType;

    it("gives children the parent's score and turns distributed score off", () => {
      const data = [
        q({ _id: P as never, qIdx: 1, score: 6, useSharedScore: true, useChildScoreSum: true }),
        q({ _id: C1 as never, qIdx: 2, score: 1, parentcontent: { qId: P, optIdx: 0 } }),
        q({ qIdx: 3, score: 2, parentcontent: { qId: "", qIdx: 1, optIdx: 1 } }),
      ];
      const out = QuestionService.applySharedScoreToChildren(data, []);
      expect(out.map((i) => i.score)).toEqual([6, 6, 6]);
      expect(out[0].useChildScoreSum).toBe(false);
    });

    it("reads the parent's setting from the saved copy when the request doesn't send it", () => {
      const saved = [q({ _id: P as never, score: 4, useSharedScore: true })];
      const data = [
        q({ _id: P as never, qIdx: 1 }),
        q({ _id: C1 as never, qIdx: 2, parentcontent: { qId: P, optIdx: 0 } }),
      ];
      const out = QuestionService.applySharedScoreToChildren(data, saved);
      expect(out[1].score).toBe(4);
    });

    it("returns the same data when no question uses shared score", () => {
      const data = [q({ _id: P as never, score: 4 })];
      expect(QuestionService.applySharedScoreToChildren(data, [])).toBe(data);
    });
  });
});
