import { model, Schema, Types } from "mongoose";
import { ResponseAnswerType } from "./Response.model";
import { ValidationErrorCodeType } from "../types/validation.types";

export const DetailContentSelection =
  "_id qIdx title type text multiple checkbox selection rangedate rangenumber date require page conditional parentcontent";
export enum QuestionType {
  MultipleChoice = "multiple",
  MultipleSelection = "multipleselection",
  CheckBox = "checkbox",
  Text = "texts",
  Number = "number",
  Date = "date",
  RangeDate = "rangedate",
  Selection = "selection",
  RangeNumber = "rangenumber",
  ShortAnswer = "shortanswer",
  Paragraph = "paragraph",
}

export interface RangeType<t> {
  start: t;
  end: t;
}

export interface ChoiceQuestionType {
  _id?: Types.ObjectId;
  idx: number;
  content: string;
}

export interface ConditionalType {
  _id: Types.ObjectId;
  key: number;
  contentId: Types.ObjectId;
  contentIdx?: number;
}

export interface ParentContentType {
  _id?: string;
  questionId?: string;
  qId: string;
  qIdx?: number;
  optIdx: Number;
}

export interface AnswerKey {
  _id?: Types.ObjectId;
  answer: ResponseAnswerType;
  isCorrect?: boolean; // For validation purposes
}

export interface ContentType {
  _id?: Types.ObjectId;
  title: ContentTitle;
  type: QuestionType;
  qIdx: number;
  formId: Types.ObjectId;
  questionId?: string; //For question numbering
  multiple?: Array<ChoiceQuestionType>;
  text?: string;
  checkbox?: Array<ChoiceQuestionType>;
  range?: RangeType<string>;
  rangedate?: RangeType<Date>;
  rangenumber?: RangeType<number>;
  date?: Date;
  score?: number;
  answer?: AnswerKey;
  conditional?: Array<ConditionalType>;
  parentcontent?: ParentContentType;
  selection?: Array<ChoiceQuestionType>;
  validationIssues?: ValidationErrorCodeType[];
  validationWarning?: ValidationErrorCodeType[];
  isBonusScore?: boolean;
  useChildScoreSum?: boolean;
  // Parent and its conditional children share one score (see ConditionalScoringService)
  useSharedScore?: boolean;
  // With useSharedScore: a wrong parent answer means 0 for the parent and its children
  isStrictSharedScore?: boolean;
  require?: boolean;
  page?: number;
  hasAnswer?: boolean; // Flag to indicate if question has an answer
  isValidated?: boolean; // Flag to indicate if question is validated
  updatedAt?: Date;
  createdAt?: Date;
}

//Sub Documents
const ChoiceQuestionSchema = new Schema<ChoiceQuestionType>({
  idx: {
    type: Number,
    required: true,
  },
  content: {
    type: String,
    required: true,
  },
});

const RangeSchema = new Schema<RangeType<Date> | RangeType<number>>({
  start: {
    type: Schema.Types.Mixed,
    required: true,
  },
  end: {
    type: Schema.Types.Mixed,
    required: true,
  },
});

const ConditionalSchema = new Schema<ConditionalType>({
  key: {
    type: "Number",
    required: true,
  },
  contentId: {
    type: Schema.Types.ObjectId,
    ref: "Content",
    required: true,
  },
  contentIdx: {
    type: Number,
    required: false,
  },
});

const AnswerKeySchema = new Schema<AnswerKey>({
  answer: {
    type: Schema.Types.Mixed, // Handles string, number, date, ranges, arrays
    required: true,
  },
  isCorrect: {
    type: Boolean,
    default: true,
  },
});

//Title Schema

export interface ContentTitle {
  type?: string;
  attrs?: Record<string, any>;
  content?: ContentTitle[];
  marks?: {
    type: string;
    attrs?: Record<string, any>;
    [key: string]: any;
  }[];
  text?: string;
  [key: string]: any;
}

const TitleSchema = new Schema<ContentTitle>({
  type: {
    type: String,
    required: true,
  },
  content: {
    type: Schema.Types.Mixed,
    required: true,
  },
});

//Parent Document

const ContentSchema = new Schema<ContentType>(
  {
    formId: {
      type: Schema.ObjectId,
      required: true,
    },
    qIdx: {
      type: "number",
      required: true,
    },
    title: {
      type: TitleSchema,
      required: true,
    },
    type: {
      type: "string",
      enum: Object.values(QuestionType),
      required: true,
    },
    text: {
      type: "string",
    },
    checkbox: {
      type: [ChoiceQuestionSchema],
    },
    multiple: {
      type: [ChoiceQuestionSchema],
    },
    selection: {
      type: [ChoiceQuestionSchema],
    },
    rangedate: {
      type: RangeSchema,
    },
    rangenumber: {
      type: RangeSchema,
    },
    date: {
      type: Date,
    },
    answer: {
      type: AnswerKeySchema,
    },
    conditional: {
      type: [ConditionalSchema],
    },
    parentcontent: {
      type: Object,
      required: false,
    },
    score: {
      type: Number,
      default: 0,
    },
    require: {
      type: Boolean,
      default: false,
    },
    page: {
      type: Number,
      default: 1,
    },
    hasAnswer: {
      type: Boolean,
      default: false,
    },
    isValidated: {
      type: Boolean,
      default: false,
    },
    isBonusScore: {
      type: Boolean,
    },
    useChildScoreSum: {
      type: Boolean,
    },
    useSharedScore: {
      type: Boolean,
    },
    isStrictSharedScore: {
      type: Boolean,
    },
  },
  { timestamps: true },
);

//Indexes
ContentSchema.index({ formId: 1, page: 1 });
ContentSchema.index({ idx: 1 });

const Content = model("Content", ContentSchema);

export default Content;
