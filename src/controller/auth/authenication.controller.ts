import { Request, Response } from "express";
import User from "../../model/User.model";
import {
  GenerateToken,
  getDateByMinute,
  getDateByNumDay,
  hashedPassword,
  ReturnCode,
  ValidatePassword,
} from "../../utilities/helper";
import bcrypt from "bcrypt";
import Usersession from "../../model/Usersession.model";
import HandleEmail from "../../utilities/email";
import sessionCache from "../../utilities/sessionCache";
import {
  getCookieOptions,
  getClearCookieOptions,
} from "../../utilities/cookieHelper";
import {
  checkVerificationCode,
  clearVerificationCode,
  issueVerificationCode,
} from "../../utilities/verificationCode";
import { VerificationCodeEmail } from "../../utilities/EmailTemplate/VerificationCodeEmail";

interface Logindata {
  email: string;
  name: string;
  password: string;
  rememberMe?: boolean;
}

interface ForgotPasswordType {
  ty: "vfy" | "confirm" | "change";
  email: unknown;
  code: unknown;
  password: unknown;
}

class AuthenticationController {
  public Login = async (req: Request, res: Response) => {
    const { email, password, rememberMe } = req.body as Logindata;

    if (typeof email !== "string" || typeof password !== "string") {
      return res.status(400).json(ReturnCode(400));
    }

    try {
      const user = await User.findOne({ email })
        .select("email name password role")
        .lean();

      if (!user || !bcrypt.compareSync(password, user.password)) {
        return res.status(404).json(ReturnCode(404, "Incorrect Credential"));
      }

      //Login session creation
      const TokenPayload = { sub: user._id, role: user.role };
      const AccessToken = GenerateToken(TokenPayload, "15m");
      const RefreshToken = GenerateToken(
        TokenPayload,
        rememberMe ? "7d" : "1d",
      );

      const sessionExpireAt = rememberMe
        ? getDateByNumDay(7)
        : getDateByNumDay(1);

      //Create Login Session
      await Usersession.create({
        session_id: RefreshToken,
        expireAt: sessionExpireAt,
        user: user._id,
      });

      //Set Authentication Cookie
      this.setAccessTokenCookie(res, AccessToken);
      this.setRefreshTokenCookie(res, RefreshToken, sessionExpireAt);

      // Never send the password hash to the client
      const { password: _passwordHash, ...publicUser } = user;

      return res.status(200).json({
        ...ReturnCode(200),
        data: {
          ...publicUser,
          expiresAt: sessionExpireAt.toISOString(),
        },
      });
    } catch (error) {
      console.error(`Login Error:`, error);
      return res.status(500).json(ReturnCode(500));
    }
  };

  public Logout = async (req: Request, res: Response) => {
    try {
      const refresh_token =
        req.cookies?.[process.env.REFRESH_TOKEN_COOKIE ?? ""];
      if (!refresh_token) return res.status(204).json(ReturnCode(204));

      // Invalidate cache for this session
      sessionCache.invalidate(refresh_token);

      await Usersession.deleteOne({ session_id: refresh_token });

      this.clearAccessTokenCookie(res);
      this.clearRefreshTokenCookie(res);
      return res.status(200).json(ReturnCode(200));
    } catch (error) {
      console.log(`Logout Error`, error);
      return res.status(500).json(ReturnCode(500));
    }
  };

  /**
   * Password reset in three steps, all tied to one email address:
   *  vfy     – email a one-time code (built here, never from client HTML)
   *  confirm – check the code
   *  change  – check the code again and set the new password
   * Every step after the first needs the code, so knowing an email address
   * is not enough to change its password.
   */
  public ForgotPassword = async (req: Request, res: Response) => {
    const { ty, email, code, password } = req.body as ForgotPasswordType;

    // Plain strings only: an object here could become a query operator
    if (typeof email !== "string" || !email.trim()) {
      return res.status(400).json(ReturnCode(400));
    }

    try {
      switch (ty) {
        case "vfy":
          {
            const user = await User.findOne({ email }).select("_id").lean();

            if (user) {
              const newCode = await issueVerificationCode(
                user._id,
                "password-reset",
              );
              const sendemail = await HandleEmail(
                email,
                "Reset Password",
                VerificationCodeEmail(newCode, "reset your password"),
              );

              if (!sendemail.success) {
                return res
                  .status(500)
                  .json(ReturnCode(500, "Fail to send email"));
              }
            }
          }

          break;
        case "confirm":
          {
            const verified = await checkVerificationCode(
              { email },
              "password-reset",
              code,
            );

            if (!verified)
              return res
                .status(404)
                .json(ReturnCode(404, "Invalid or expired code"));
          }
          break;
        case "change":
          {
            if (typeof password !== "string" || !ValidatePassword(password)) {
              return res.status(400).json(ReturnCode(400, "Invalid password"));
            }

            const verified = await checkVerificationCode(
              { email },
              "password-reset",
              code,
            );
            if (!verified)
              return res
                .status(404)
                .json(ReturnCode(404, "Invalid or expired code"));

            await User.updateOne(
              { _id: verified.userId },
              { password: hashedPassword(password) },
            );
            await clearVerificationCode(verified.userId);

            // Sign the account out everywhere: whoever had the old password
            // must not keep a session
            await Usersession.deleteMany({ user: verified.userId as never });
            sessionCache.invalidateUser(verified.userId.toString());
          }
          break;

        default: {
          return res.status(400).json(ReturnCode(400, "Invalid request type"));
        }
      }

      return res.status(200).json(ReturnCode(200));
    } catch (error) {
      console.log("Authentication Error: ", error);
      return res.status(500).json(ReturnCode(500));
    }
  };

  /**
   * Check session for valid user session
   * - In-memory caching (2-minute TTL)
   * - Lean queries for better performance
   * - Reduced field selection
   * - Early returns to minimize processing
   */

  public CheckSession = async (req: Request, res: Response) => {
    // "Not logged in" is a normal answer to "am I logged in?", not an error.
    // Sending it as 200 keeps every logged-out page view from logging a
    // failed request in the browser console.
    const notAuthenticated = (message: string) =>
      res.status(200).json({
        ...ReturnCode(200, message),
        data: { user: null, isAuthenticated: false },
      });

    try {
      const refreshToken = req?.cookies[process.env.REFRESH_TOKEN_COOKIE ?? ""];

      if (!refreshToken) {
        return notAuthenticated("No session found");
      }

      // Check cache first
      const cachedSession = sessionCache.get(refreshToken);
      if (cachedSession) {
        return res.status(200).json({
          ...ReturnCode(200),
          data: {
            user: {
              _id: cachedSession.userId,
              email: cachedSession.email,
              name: cachedSession.name,
              role: cachedSession.role,
            },
            expiresAt: cachedSession.expiresAt,
            isAuthenticated: true,
          },
        });
      }

      const userSession = await Usersession.findOne({
        session_id: refreshToken,
        expireAt: { $gte: new Date() },
        respondent: null,
      })
        .populate({
          path: "user",
          select: "_id email name role",
        })
        .select("session_id expireAt createdAt user")
        .lean()
        .exec();

      Usersession.deleteMany({
        expireAt: { $lt: new Date() },
      })
        .exec()
        .catch((err) => {
          console.error(`Background cleanup error:`, err);
        });

      if (!userSession?.user) {
        this.clearAccessTokenCookie(res);
        this.clearRefreshTokenCookie(res);
        return notAuthenticated("Session expired");
      }

      const user = userSession.user as any;
      const expireAtStr = userSession.expireAt
        ? new Date(userSession.expireAt).toISOString()
        : undefined;

      // Cache the session data for future requests
      sessionCache.set(refreshToken, {
        userId: user._id.toString(),
        email: user.email,
        name: user.name,
        role: user.role,
        expiresAt: expireAtStr,
      });

      return res.status(200).json({
        ...ReturnCode(200),
        data: {
          user: {
            _id: user._id,
            email: user.email,
            name: user.name,
            role: user.role,
          },
          expiresAt: expireAtStr,
          isAuthenticated: true,
        },
      });
    } catch (error) {
      console.log("User session: ", error);
      return res.status(500).json(ReturnCode(500, "Internal server error"));
    }
  };

  public RefreshToken = async (req: Request, res: Response) => {
    //Generate MongoDB operation ID

    if (!process.env.REFRESH_TOKEN_COOKIE) {
      return res.status(500).json(ReturnCode(500));
    }

    try {
      const refresh_token =
        req.cookies?.[process.env.REFRESH_TOKEN_COOKIE as string];

      const user = await Usersession.findOne({
        session_id: refresh_token,
      })
        .populate("user")
        .exec();

      if (!user || !user.user) return res.status(404).json(ReturnCode(404));

      const TokenPayload = { sub: user.user._id, role: user.user.role };

      const newToken = GenerateToken(TokenPayload, "30m");

      this.setAccessTokenCookie(res, newToken);

      return res.status(200).json({ ...ReturnCode(200) });
    } catch (error) {
      return res.status(500).json(ReturnCode(500));
    }
  };

  private setAccessTokenCookie(res: Response, token: string): void {
    res.cookie(
      process.env.ACCESS_TOKEN_COOKIE || "access_token",
      token,
      getCookieOptions({ expires: getDateByMinute(30) }),
    );
  }

  private setRefreshTokenCookie(
    res: Response,
    refreshToken: string,
    expires?: Date,
  ): void {
    res.cookie(
      process.env.REFRESH_TOKEN_COOKIE || "refresh_token",
      refreshToken,
      getCookieOptions({ expires: expires ?? getDateByNumDay(1) }),
    );
  }

  public clearAccessTokenCookie(res: Response): void {
    res.clearCookie(
      process.env.ACCESS_TOKEN_COOKIE || "access_token",
      getClearCookieOptions(),
    );
  }

  public clearRefreshTokenCookie(res: Response): void {
    res.clearCookie(
      process.env.REFRESH_TOKEN_COOKIE || "refresh_token",
      getClearCookieOptions(),
    );
  }
}

export default new AuthenticationController();
