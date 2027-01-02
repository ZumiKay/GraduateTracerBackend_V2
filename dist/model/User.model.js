"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ROLE = void 0;
const mongoose_1 = require("mongoose");
var ROLE;
(function (ROLE) {
    ROLE["ADMIN"] = "ADMIN";
    ROLE["USER"] = "USER";
})(ROLE || (exports.ROLE = ROLE = {}));
const UserSchema = new mongoose_1.Schema({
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
const User = (0, mongoose_1.model)("User", UserSchema);
exports.default = User;
