"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.UserValidate = void 0;
exports.GetUserProfile = GetUserProfile;
exports.RegisterUser = RegisterUser;
exports.EditUser = EditUser;
exports.DeleteUser = DeleteUser;
const mongoose_1 = require("mongoose");
const helper_1 = require("../../utilities/helper");
const zod_1 = require("zod");
const User_model_1 = __importStar(require("../../model/User.model"));
const Usersession_model_1 = __importDefault(require("../../model/Usersession.model"));
const email_1 = __importDefault(require("../../utilities/email"));
const bcrypt_1 = __importDefault(require("bcrypt"));
const sessionCache_1 = __importDefault(require("../../utilities/sessionCache"));
const verificationCode_1 = require("../../utilities/verificationCode");
const VerificationCodeEmail_1 = require("../../utilities/EmailTemplate/VerificationCodeEmail");
exports.UserValidate = zod_1.z.object({
    body: zod_1.z.object({
        email: zod_1.z.email("Email is required"),
        name: zod_1.z.string().optional(),
        password: zod_1.z
            .string()
            .refine((pass) => (0, helper_1.ValidatePassword)(pass), "Invalid Credential"),
        role: zod_1.z.enum(User_model_1.ROLE).optional(),
    }),
});
async function GetUserProfile(req, res) {
    const user = req.user;
    if (!user)
        return res.status(403).json((0, helper_1.ReturnCode)(403));
    try {
        const userProfile = await User_model_1.default.findById(user.sub)
            .select("email name role")
            .lean();
        if (!userProfile)
            return res.status(404).json((0, helper_1.ReturnCode)(404, "Can't find user"));
        return res.status(200).json({ data: userProfile });
    }
    catch (error) {
        console.log("Get User Profile", error);
        return res.status(500).json((0, helper_1.ReturnCode)(500));
    }
}
async function RegisterUser(req, res) {
    // Only these fields: anything else in the body (role, code, _id) is ignored
    const { email, name, password } = req.body;
    try {
        // One account per email address
        const isUser = await User_model_1.default.findOne({ email }).select("_id").lean();
        if (isUser)
            return res
                .status(400)
                .json((0, helper_1.ReturnCode)(400, "Username or email already exist"));
        await User_model_1.default.create({
            email,
            name: typeof name === "string" ? name : undefined,
            role: User_model_1.ROLE.USER,
            password: (0, helper_1.hashedPassword)(password),
        });
        return res.status(201).json((0, helper_1.ReturnCode)(201, "User registered"));
    }
    catch (error) {
        return res.status(500).json((0, helper_1.ReturnCode)(500));
    }
}
const isEmail = (value) => typeof value === "string" && zod_1.z.string().email().safeParse(value).success;
async function EditUser(req, res) {
    const edituserdata = req.body;
    const currentUser = req.user;
    if (!currentUser)
        return res.status(401).json((0, helper_1.ReturnCode)(401, "Unauthorized"));
    try {
        if (!edituserdata._id || !edituserdata.edittype)
            return res.status(400).json((0, helper_1.ReturnCode)(400));
        const targetId = String(edituserdata._id);
        if (!(0, mongoose_1.isValidObjectId)(targetId))
            return res.status(400).json((0, helper_1.ReturnCode)(400));
        if (currentUser.sub !== targetId && currentUser.role !== User_model_1.ROLE.ADMIN) {
            return res.status(403).json((0, helper_1.ReturnCode)(403, "Access denied"));
        }
        if (edituserdata.edittype === "name") {
            const name = edituserdata.name;
            if (typeof name !== "string" || !name.trim()) {
                return res.status(400).json((0, helper_1.ReturnCode)(400));
            }
            const isName = await User_model_1.default.findOne({
                name,
                _id: { $ne: targetId },
            }).lean();
            if (isName) {
                return res.status(400).json((0, helper_1.ReturnCode)(400, "Username already exist"));
            }
            await User_model_1.default.updateOne({ _id: targetId }, { name });
        }
        else if (edituserdata.edittype === "email") {
            // Every step names the new address; the code proves it is reachable
            if (!isEmail(edituserdata.email)) {
                return res.status(400).json((0, helper_1.ReturnCode)(400, "Invalid email"));
            }
            const newEmail = edituserdata.email;
            switch (edituserdata.type) {
                case "vfy":
                    {
                        const taken = await User_model_1.default.findOne({ email: newEmail })
                            .select("_id")
                            .lean();
                        if (taken) {
                            return res
                                .status(400)
                                .json((0, helper_1.ReturnCode)(400, "Email already in use"));
                        }
                        const code = await (0, verificationCode_1.issueVerificationCode)(targetId, "email-change", {
                            pendingEmail: newEmail,
                        });
                        const sendemail = await (0, email_1.default)(newEmail, "Confirm Email Address", (0, VerificationCodeEmail_1.VerificationCodeEmail)(code, "confirm your new email address"));
                        if (!sendemail.success) {
                            return res.status(500).json((0, helper_1.ReturnCode)(500));
                        }
                    }
                    break;
                case "confirm":
                case "edit":
                    {
                        // "confirm" only checks; "edit" checks again and applies, so the
                        // change can't be made without the code
                        const verified = await (0, verificationCode_1.checkVerificationCode)({ _id: targetId }, "email-change", edituserdata.code);
                        if (!verified || verified.pendingEmail !== newEmail)
                            return res.status(400).json((0, helper_1.ReturnCode)(400, "Invalid Code"));
                        if (edituserdata.type === "edit") {
                            const taken = await User_model_1.default.findOne({
                                email: newEmail,
                                _id: { $ne: targetId },
                            })
                                .select("_id")
                                .lean();
                            if (taken) {
                                return res
                                    .status(400)
                                    .json((0, helper_1.ReturnCode)(400, "Email already in use"));
                            }
                            await User_model_1.default.updateOne({ _id: targetId }, { email: newEmail });
                            await (0, verificationCode_1.clearVerificationCode)(targetId);
                            sessionCache_1.default.invalidateUser(targetId);
                        }
                    }
                    break;
                default:
                    return res.status(400).json((0, helper_1.ReturnCode)(400));
            }
        }
        else if (edituserdata.edittype === "password") {
            const { password, newpassword } = edituserdata;
            if (typeof password !== "string" || typeof newpassword !== "string")
                return res.status(400).json((0, helper_1.ReturnCode)(400));
            if (!(0, helper_1.ValidatePassword)(newpassword))
                return res.status(400).json((0, helper_1.ReturnCode)(400, "Invalid password"));
            const user = await User_model_1.default.findById(targetId).select("password");
            if (!user)
                return res.status(400).json((0, helper_1.ReturnCode)(400));
            if (!bcrypt_1.default.compareSync(password, user.password))
                return res.status(400).json((0, helper_1.ReturnCode)(400));
            await User_model_1.default.updateOne({ _id: targetId }, { password: (0, helper_1.hashedPassword)(newpassword) });
            // Sign out every other session; keep the one making this change
            const currentSession = process.env.REFRESH_TOKEN_COOKIE
                ? req.cookies?.[process.env.REFRESH_TOKEN_COOKIE]
                : undefined;
            await Usersession_model_1.default.deleteMany({
                user: targetId,
                ...(typeof currentSession === "string" && {
                    session_id: { $ne: currentSession },
                }),
            });
            sessionCache_1.default.invalidateUser(targetId);
        }
        else {
            return res.status(400).json((0, helper_1.ReturnCode)(400));
        }
        return res.status(200).json((0, helper_1.ReturnCode)(200));
    }
    catch (error) {
        console.log("Edit User", error);
        return res.status(500).json((0, helper_1.ReturnCode)(500));
    }
}
async function DeleteUser(req, res) {
    const currentUser = req.user;
    if (!currentUser)
        return res.status(401).json((0, helper_1.ReturnCode)(401, "Unauthorized"));
    const targetId = typeof req.body === "string" ? req.body : req.body?._id || req.body?.id;
    try {
        if (!targetId)
            return res.status(400).json((0, helper_1.ReturnCode)(400, "User ID is required"));
        if (currentUser.sub !== targetId.toString() &&
            currentUser.role !== User_model_1.ROLE.ADMIN) {
            return res
                .status(403)
                .json((0, helper_1.ReturnCode)(403, "Access denied: cannot delete other users"));
        }
        const deleted = await User_model_1.default.findByIdAndDelete(targetId);
        if (!deleted)
            return res.status(404).json((0, helper_1.ReturnCode)(404, "User not found"));
        return res.status(200).json((0, helper_1.ReturnCode)(200, "User Deleted"));
    }
    catch (error) {
        console.log("Delete User", error);
        return res.status(500).json((0, helper_1.ReturnCode)(500));
    }
}
