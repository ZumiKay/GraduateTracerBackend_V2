import { model, Schema, Types } from "mongoose";
import { ContentType, RangeType } from "./Content.model";

//Type for multiple choice, checkbox and more
export type ResponseAnswerType =
  | string
  | number
  | boolean
  | RangeType<number>
  | RangeType<string>
  | Array<number>;

//Type for selection question type
export type ResponseAnswerReturnType = {
  key: number | Array<number>;
  val: ResponseAnswerType | Array<string>;
};

export interface ResponseSetType {
  question: ContentType | Types.ObjectId | string;
  response: ResponseAnswerType | ResponseAnswerReturnType;
  score?: number;
  // Parent of conditional questions: what `score` counts for, and out of how
  // much, after the shown children's points are taken out (ConditionalScoringService)
  splitScore?: number;
  splitMaxScore?: number;
  comment?: string;
  scoringMethod?: ScoringMethod;
}

export enum RespondentType {
  user = "USER",
  guest = "GUEST",
}

export enum ResponseCompletionStatus {
  completed = "completed",
  noscore = "noscore",
  notreturn = "notreturn",
  autoscore = "autoscore",
  partial = "partial",
  abandoned = "abandoned",
  submitted = "submitted",
}

export interface QuestionResponseScoreType {
  questionId: string | Types.ObjectId;
  score: number;
  comment?: string;
}
export interface UpdateResponseScoretype {
  responseId: string;
  scores: Array<QuestionResponseScoreType>;
}

export interface FormResponseType {
  _id: Types.ObjectId;
  formId: Types.ObjectId;
  userId?: Types.ObjectId;
  responseset: Array<ResponseSetType>;
  responseCount?: number;
  maxScore?: number;
  totalScore?: number;
  extraScore?: number;
  isCompleted?: boolean;
  isReturned?: boolean;
  returnedAt?: Date;
  isScoreable?: boolean;
  isScoreReleased?: boolean;
  submittedAt?: Date | string;
  completionStatus?: ResponseCompletionStatus;
  respondentEmail?: string;
  respondentName?: string;
  createdAt?: Date;
  updatedAt?: Date;
  completionTime?: string | number;
  respondentType?: RespondentType;
  // Browser fingerprinting fields for anonymous tracking
  respondentFingerprint?: string;
  respondentIP?: string;
  respondentSessionId?: string;
  deviceInfo?: {
    userAgent: string;
    platform: string;
    screen: string;
    timezone: string;
    acceptLanguage: string;
    acceptEncoding: string;
  };
  fingerprintStrength?: number;
}

export interface GuestType {
  _id?: Types.ObjectId;
  email: string;
  name?: string;
}

export enum ScoringMethod {
  AUTO = "auto",
  MANUAL = "manual",
  NONE = "none",
}

export interface SubmitionProcessionReturnType {
  maxScore: number;
  totalScore?: number;
  extraScore?: number;
  message: string;
  responseId?: string;
  respondentEmail?: string;
  isComplete?: boolean;
  isNonScore?: boolean;
  isScoreReleased?: boolean;
  hasUnansweredScoredQuestion?: boolean;
}

//Sub Doc
const ResponseSetSchema = new Schema<ResponseSetType>({
  question: {
    type: Schema.Types.ObjectId,
    ref: "Content",
    required: true,
    index: true,
  },
  response: {
    type: Schema.Types.Mixed,
    required: true,
  },
  score: {
    type: Number,
    required: false,
  },
  splitScore: {
    type: Number,
    required: false,
  },
  splitMaxScore: {
    type: Number,
    required: false,
  },
  comment: {
    type: String,
    required: false,
  },
  scoringMethod: {
    type: String,
    enum: ScoringMethod,
    default: ScoringMethod.NONE,
  },
});

// Main schema for form responses
const ResponseSchema = new Schema<FormResponseType>(
  {
    formId: {
      type: Schema.Types.ObjectId,
      ref: "Form",
      required: true,
      index: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: false,
      index: true,
    },
    responseset: {
      type: [ResponseSetSchema],
      validate: {
        validator: (responses: ResponseSetType[]) => responses.length > 0,
        message: "Responseset must contain at least one response.",
      },
      required: true,
    },

    maxScore: {
      type: Number,
      default: 0,
    },
    totalScore: {
      type: Number,
      default: 0,
    },
    extraScore: {
      type: Number,
      default: null,
    },
    completionStatus: {
      type: String,
      enum: ResponseCompletionStatus,
      default: "partial",
    },
    completionTime: {
      type: Number,
      default: null,
    },
    respondentEmail: {
      type: String,
      required: false,
    },
    respondentName: {
      type: String,
      required: false,
    },
    respondentType: {
      type: String,
      enum: RespondentType,
      required: false,
      default: null,
    },
    // Browser fingerprinting fields for anonymous tracking
    respondentFingerprint: {
      type: String,
      required: false,
      index: true,
    },
    respondentIP: {
      type: String,
      required: false,
      index: true,
    },
    respondentSessionId: {
      type: String,
      required: false,
    },
    deviceInfo: {
      type: {
        userAgent: { type: String, required: true },
        platform: { type: String, required: false },
        screen: { type: String, required: false },
        timezone: { type: String, required: false },
        acceptLanguage: { type: String, required: true },
        acceptEncoding: { type: String, required: true },
      },
      required: false,
      _id: false,
    },
    fingerprintStrength: {
      type: Number,
      required: false,
      min: 0,
      max: 100,
    },

    isReturned: {
      type: Boolean,
      default: false,
    },
    returnedAt: {
      type: Date,
      required: false,
    },
    submittedAt: {
      type: Date,
      required: false,
    },
  },
  { timestamps: true },
);

ResponseSchema.index({ userId: 1, formId: 1 });
ResponseSchema.index({ createdAt: 1 });
ResponseSchema.index({ submittedAt: 1 });
ResponseSchema.index({ totalScore: 1 });
// Fingerprinting indexes for duplicate detection
ResponseSchema.index({ formId: 1, respondentFingerprint: 1 });
ResponseSchema.index({ formId: 1, respondentIP: 1 });
ResponseSchema.index({ formId: 1, respondentEmail: 1 });

// totalScore is not recalculated here: adding up every answer would count a
// conditional child on top of its parent. ResponseProcessingService sets it
// with ConditionalScoringService.calculateResponseTotal wherever scores change.

const FormResponse = model("Response", ResponseSchema);

export default FormResponse;
