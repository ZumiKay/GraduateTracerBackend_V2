import { NextFunction, Request, Response } from "express";

/**
 * Drops every cookie whose value isn't plain text. Mount after cookie-parser.
 *
 * cookie-parser turns a cookie starting with "j:" into an object, so a crafted
 * session cookie such as `j:{"$ne":null}` would reach a database query as an
 * operator and match someone else's session. This app only sets text cookies.
 */
export function plainCookiesOnly(
  req: Request,
  _res: Response,
  next: NextFunction,
) {
  for (const [name, value] of Object.entries(req.cookies ?? {})) {
    if (typeof value !== "string") delete req.cookies[name];
  }
  next();
}
