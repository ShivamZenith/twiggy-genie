// Per-user authentication. Over Streamable HTTP an MCP server is an OAuth 2.1
// resource server: it verifies a bearer token on every request and scopes all
// state to the resolved user. For the hackathon timeline we verify a signed
// JWT (not a full OAuth consent flow — see ARCHITECTURE.md §3). A dev-login
// endpoint mints tokens for the seeded test users so graders can authenticate.

import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import { store } from "./store.js";
import type { User } from "./types.js";

const SECRET = process.env.JWT_SECRET ?? "dev-secret-change-me";

export function issueToken(userId: string): string {
  return jwt.sign({ sub: userId }, SECRET, { expiresIn: "30d" });
}

/** Returns the userId if the token is valid and maps to a known user. */
export function verifyToken(token: string): string | null {
  try {
    const payload = jwt.verify(token, SECRET) as { sub?: string };
    if (!payload.sub) return null;
    return store.getUser(payload.sub) ? payload.sub : null;
  } catch {
    return null;
  }
}

export function bearerFromHeader(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1]!.trim() : null;
}

/** Resolve the authenticated user from an Authorization header, or null. */
export function userFromAuthHeader(header: string | undefined): User | null {
  const token = bearerFromHeader(header);
  if (!token) return null;
  const userId = verifyToken(token);
  return userId ? (store.getUser(userId) ?? null) : null;
}

// Express augmentation
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: User;
    }
  }
}

/** Express middleware: 401 (with challenge) unless a valid bearer is present. */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const user = userFromAuthHeader(req.header("authorization"));
  if (!user) {
    res
      .status(401)
      .set("WWW-Authenticate", 'Bearer error="invalid_token"')
      .json({ error: "authentication required" });
    return;
  }
  req.user = user;
  next();
}
