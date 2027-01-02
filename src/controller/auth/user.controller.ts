import { Request, Response } from "express";
import { isValidObjectId } from "mongoose";
import {
  hashedPassword,
  ReturnCode,
  ValidatePassword,
} from "../../utilities/helper";
import { z } from "zod";
import User, { ROLE } from "../../model/User.model";
import Usersession from "../../model/Usersession.model";
import HandleEmail from "../../utilities/email";
import bcrypt from "bcrypt";
import { CustomRequest } from "../../types/customType";
import sessionCache from "../../utilities/sessionCache";
import { getClearCookieOptions } from "../../utilities/cookieHelper";
import {
  checkVerificationCode,
  clearVerificationCode,
  issueVerificationCode,
} from "../../utilities/verificationCode";
import { VerificationCodeEmail } from "../../utilities/EmailTemplate/VerificationCodeEmail";

export const UserValidate = z.object({
  body: z.object({
    email: z.email("Email is required"),
    name: z.string().optional(),
    password: z
      .string()
      .refine((pass) => ValidatePassword(pass), "Invalid Credential"),
    role: z.enum(ROLE).optional(),
  }),
});

export async function GetUserProfile(req: CustomRequest, res: Response) {
  const user = req.user;

  if (!user) return res.status(403).json(ReturnCode(403));

  try {
    const userProfile = await User.findById(user.sub)
      .select("email name role")
      .lean();

    if (!userProfile)
      return res.status(404).json(ReturnCode(404, "Can't find user"));

    return res.status(200).json({ data: userProfile });
  } catch (error) {
    console.log("Get User Profile", error);

    return res.status(500).json(ReturnCode(500));
  }
}
const isEmail = (value: unknown): value is string =>
  typeof value === "string" && z.email().safeParse(value).success;

export async function RegisterUser(req: Request, res: Response) {
  // Only these fields: anything else in the body (role, code, _id) is ignored
  const { email, name, password } = req.body as {
    email: string;
    name?: string;
    password: string;
  };

  try {
    // One account per email address
    const isUser = await User.findOne({ email }).select("_id").lean();
    if (isUser)
      return res
        .status(400)
        .json(ReturnCode(400, "Username or email already exist"));

    await User.create({
      email,
      name: typeof name === "string" ? name : undefined,
      role: ROLE.USER,
      password: hashedPassword(password),
    });

    return res.status(201).json(ReturnCode(201, "User registered"));
  } catch (error) {
    return res.status(500).json(ReturnCode(500));
  }
}

interface EditUser {
  _id: unknown;
  type?: "vfy" | "confirm" | "edit";
  edittype: "email" | "password" | "name";
  name?: unknown;
  email?: unknown;
  code?: unknown;
  password?: unknown;
  newpassword?: unknown;
}

export async function EditUser(req: CustomRequest, res: Response) {
  const edituserdata = req.body as EditUser;
  const currentUser = req.user;

  if (!currentUser)
    return res.status(401).json(ReturnCode(401, "Unauthorized"));

  try {
    if (!edituserdata._id || !edituserdata.edittype)
      return res.status(400).json(ReturnCode(400));

    const targetId = String(edituserdata._id);
    if (!isValidObjectId(targetId))
      return res.status(400).json(ReturnCode(400));

    if (currentUser.sub !== targetId && currentUser.role !== ROLE.ADMIN) {
      return res.status(403).json(ReturnCode(403, "Access denied"));
    }

    if (edituserdata.edittype === "name") {
      const name = edituserdata.name;
      if (typeof name !== "string" || !name.trim()) {
        return res.status(400).json(ReturnCode(400));
      }

      const isName = await User.findOne({
        name,
        _id: { $ne: targetId },
      }).lean();
      if (isName) {
        return res.status(400).json(ReturnCode(400, "Username already exist"));
      }

      await User.updateOne({ _id: targetId }, { name });
    } else if (edituserdata.edittype === "email") {
      // Every step names the new address; the code proves it is reachable
      if (!isEmail(edituserdata.email)) {
        return res.status(400).json(ReturnCode(400, "Invalid email"));
      }
      const newEmail = edituserdata.email;

      switch (edituserdata.type) {
        case "vfy":
          {
            const taken = await User.findOne({ email: newEmail })
              .select("_id")
              .lean();
            if (taken) {
              return res
                .status(400)
                .json(ReturnCode(400, "Email already in use"));
            }

            const code = await issueVerificationCode(targetId, "email-change", {
              pendingEmail: newEmail,
            });

            const sendemail = await HandleEmail(
              newEmail,
              "Confirm Email Address",
              VerificationCodeEmail(code, "confirm your new email address"),
            );

            if (!sendemail.success) {
              return res.status(500).json(ReturnCode(500));
            }
          }
          break;
        case "confirm":
        case "edit":
          {
            // "confirm" only checks; "edit" checks again and applies, so the
            // change can't be made without the code
            const verified = await checkVerificationCode(
              { _id: targetId },
              "email-change",
              edituserdata.code,
            );
            if (!verified || verified.pendingEmail !== newEmail)
              return res.status(400).json(ReturnCode(400, "Invalid Code"));

            if (edituserdata.type === "edit") {
              const taken = await User.findOne({
                email: newEmail,
                _id: { $ne: targetId },
              })
                .select("_id")
                .lean();
              if (taken) {
                return res
                  .status(400)
                  .json(ReturnCode(400, "Email already in use"));
              }

              await User.updateOne({ _id: targetId }, { email: newEmail });
              await clearVerificationCode(targetId);
              sessionCache.invalidateUser(targetId);
            }
          }
          break;

        default:
          return res.status(400).json(ReturnCode(400));
      }
    } else if (edituserdata.edittype === "password") {
      const { password, newpassword } = edituserdata;
      if (typeof password !== "string" || typeof newpassword !== "string")
        return res.status(400).json(ReturnCode(400));

      if (!ValidatePassword(newpassword))
        return res.status(400).json(ReturnCode(400, "Invalid password"));

      const user = await User.findById(targetId).select("password");
      if (!user) return res.status(400).json(ReturnCode(400));

      if (!bcrypt.compareSync(password, user.password))
        return res.status(400).json(ReturnCode(400));

      await User.updateOne(
        { _id: targetId },
        { password: hashedPassword(newpassword) },
      );

      // Sign out every other session; keep the one making this change
      const currentSession = process.env.REFRESH_TOKEN_COOKIE
        ? req.cookies?.[process.env.REFRESH_TOKEN_COOKIE]
        : undefined;
      await Usersession.deleteMany({
        user: targetId as never,
        ...(typeof currentSession === "string" && {
          session_id: { $ne: currentSession },
        }),
      });
      sessionCache.invalidateUser(targetId);
    } else {
      return res.status(400).json(ReturnCode(400));
    }

    return res.status(200).json(ReturnCode(200));
  } catch (error) {
    console.log("Edit User", error);
    return res.status(500).json(ReturnCode(500));
  }
}

export async function DeleteUser(req: CustomRequest, res: Response) {
  const currentUser = req.user;
  if (!currentUser)
    return res.status(401).json(ReturnCode(401, "Unauthorized"));

  const targetId =
    typeof req.body === "string" ? req.body : req.body?._id || req.body?.id;

  try {
    // Plain string only: an object here could become a query operator
    if (!targetId || typeof targetId !== "string")
      return res.status(400).json(ReturnCode(400, "User ID is required"));

    if (
      currentUser.sub !== targetId &&
      currentUser.role !== ROLE.ADMIN
    ) {
      return res
        .status(403)
        .json(ReturnCode(403, "Access denied: cannot delete other users"));
    }

    const deleted = await User.findByIdAndDelete(targetId);
    if (!deleted)
      return res.status(404).json(ReturnCode(404, "User not found"));

    // A deleted account must not stay signed in anywhere
    await Usersession.deleteMany({ user: targetId as never });
    sessionCache.invalidateUser(targetId);
    if (currentUser.sub === targetId) {
      for (const name of [
        process.env.ACCESS_TOKEN_COOKIE,
        process.env.REFRESH_TOKEN_COOKIE,
      ]) {
        if (name) res.clearCookie(name, getClearCookieOptions());
      }
    }

    return res.status(200).json(ReturnCode(200, "User Deleted"));
  } catch (error) {
    console.log("Delete User", error);
    return res.status(500).json(ReturnCode(500));
  }
}
