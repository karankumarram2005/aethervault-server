import { clearSessionCookie, getSessionById } from "../services/sessionService.js";
import User from "../models/userModel.js";

export default async function checkAuth(req, res, next) {
  const { sid } = req.signedCookies;

  if (!sid) {
    clearSessionCookie(res);
    return res.status(401).json({ error: "Not logged in!" });
  }

  const session = await getSessionById(sid);

  if (!session) {
    clearSessionCookie(res);
    return res.status(401).json({ error: "Session expired or invalid!" });
  }

  const user = await User.findById(session.userId)
    .select("role rootDirId deleted")
    .lean();

  if (!user || user.deleted) {
    clearSessionCookie(res);
    return res.status(401).json({ error: "Account unavailable!" });
  }

  req.user = {
    _id: session.userId,
    rootDirId: user.rootDirId || session.rootDirId,
    role: user.role || session.role || "User",
  };
  next();
}

export const checkNotRegularUser = (req, res, next) => {
  if (req.user.role !== "User") return next();
  res.status(403).json({ error: "You can not access users" });
};

export const checkIsAdminUser = (req, res, next) => {
  if (req.user.role === "Admin") return next();
  res.status(403).json({ error: "You can not delete users" });
};
