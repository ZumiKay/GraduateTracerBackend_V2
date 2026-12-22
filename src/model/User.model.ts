import { model, Schema, Types } from "mongoose";

export enum ROLE {
  ADMIN = "ADMIN",
  USER = "USER",
}

export interface UserType {
  _id: Types.ObjectId;
  email: string;
  name?: string;
  password: string;
  role: ROLE;
  /** SHA-256 of the current verification code, never the code itself */
  code?: string | null;
  codePurpose?: "password-reset" | "email-change" | null;
  codeExpiresAt?: Date | null;
  codeAttempts?: number;
  /** New address waiting for confirmation during an email change */
  pendingEmail?: string | null;
}

const UserSchema = new Schema<UserType>({
  email: {
    type: String,
    required: true,
    // One account per address. Creating this index fails while duplicate
    // emails exist in the collection: remove those first.
    unique: true,
  },
  name: {
    type: String,
    required: false,
    default: null,
  },
  password: {
    type: String,
    required: true,
  },
  role: {
    type: String,
    enum: ROLE,
    default: ROLE.USER,
    required: true,
  },
  code: {
    type: String,
    default: null,
    select: false,
  },
  codePurpose: {
    type: String,
    enum: ["password-reset", "email-change", null],
    default: null,
    select: false,
  },
  codeExpiresAt: {
    type: Date,
    default: null,
    select: false,
  },
  codeAttempts: {
    type: Number,
    default: 0,
    select: false,
  },
  pendingEmail: {
    type: String,
    default: null,
    select: false,
  },
});

const User = model("User", UserSchema);

export default User;
