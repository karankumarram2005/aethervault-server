import mongoose from "mongoose";
import Session from "../models/sessionModel.js";

export const SESSION_MAX_AGE_MS = 60 * 1000 * 60 * 24 * 7;
const MAX_ACTIVE_SESSIONS = 2;

export function getSessionCookieOptions() {
  const isProd = process.env.NODE_ENV === "production";
  return {
    httpOnly: true,
    signed: true,
    maxAge: SESSION_MAX_AGE_MS,
    sameSite: isProd ? "none" : "lax",
    secure: isProd,
  };
}

export function clearSessionCookie(res) {
  const { maxAge: _maxAge, ...clearOpts } = getSessionCookieOptions();
  res.clearCookie("sid", clearOpts);
}

/**
 * Create a MongoDB-backed user session (enforcing max 2 active sessions per user)
 * and attach the signed session cookie to the response.
 */
export async function createUserSession(user, res) {
  const existingSessions = await Session.find({ userId: user._id })
    .sort({ createdAt: 1 })
    .select("_id")
    .lean();

  if (existingSessions.length >= MAX_ACTIVE_SESSIONS) {
    const excessCount = existingSessions.length - MAX_ACTIVE_SESSIONS + 1;
    const idsToRemove = existingSessions
      .slice(0, excessCount)
      .map((s) => s._id);
    await Session.deleteMany({ _id: { $in: idsToRemove } });
  }

  const session = await Session.create({
    userId: user._id,
    rootDirId: user.rootDirId,
    role: user.role || "User",
  });

  res.cookie("sid", session._id.toString(), getSessionCookieOptions());

  return session;
}

/**
 * Retrieve an active session by ID string.
 */
export async function getSessionById(sid) {
  if (!sid || !mongoose.Types.ObjectId.isValid(sid)) {
    return null;
  }
  return Session.findById(sid).lean();
}

/**
 * Delete a single session by ID string.
 */
export async function deleteSessionById(sid) {
  if (!sid || !mongoose.Types.ObjectId.isValid(sid)) {
    return;
  }
  await Session.deleteOne({ _id: sid });
}

/**
 * Delete all active sessions for a given userId.
 */
export async function deleteSessionsByUserId(userId) {
  if (!userId) return;
  await Session.deleteMany({ userId });
}
