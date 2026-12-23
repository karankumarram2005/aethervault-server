import path from "path";
import Directory from "../models/directoryModel.js";
import User from "../models/userModel.js";
import mongoose, { Types } from "mongoose";
import Session from "../models/sessionModel.js";
import OTP from "../models/otpModel.js";
import {
  clearSessionCookie,
  createUserSession,
  deleteSessionById,
  deleteSessionsByUserId,
  getSessionById,
} from "../services/sessionService.js";
import {
  deleteStorageObject,
  saveStreamToStorage,
  sendStorageObject,
} from "../services/storageService.js";
import { loginschema, registerSchema } from "../validators/schemaValidator.js";
import z from "zod";

export const register = async (req, res, next) => {
  const { success, data, error } = registerSchema.safeParse(req.body)

  if (!success) {
    return res.status(400).json({ error: z.flattenError(error).fieldErrors })
  }

  const { name, email, password, otp } = data;
  const otpRecord = await OTP.findOne({ email, otp });

  if (!otpRecord) {
    return res.status(400).json({ error: "Invalid or Expired OTP!" });
  }

  await otpRecord.deleteOne();

  const session = await mongoose.startSession();

  try {
    const rootDirId = new Types.ObjectId();
    const userId = new Types.ObjectId();

    session.startTransaction();

    await Directory.create(
      [
        {
          _id: rootDirId,
          name: `root-${email}`,
          parentDirId: null,
          userId,
        },
      ],
      { session }
    );

    await User.create(
      [
        {
          _id: userId,
          name,
          email,
          password,
          rootDirId,
        },
      ],
      { session }
    );

    await session.commitTransaction();

    res.status(201).json({ message: "User Registered" });
  } catch (err) {
    await session.abortTransaction();
    console.log(err);
    if (err.code === 121) {
      res
        .status(400)
        .json({ error: "Invalid input, please enter valid details" });
    } else if (err.code === 11000) {
      if (err.keyValue.email) {
        return res.status(409).json({
          error: "This email already exists",
          message:
            "A user with this email address already exists. Please try logging in or use a different email.",
        });
      }
    } else {
      next(err);
    }
  } finally {
    session.endSession();
  }
};

export const login = async (req, res, next) => {
  const { success, data, error } = loginschema.safeParse(req.body);

  if (!success) {
    return res.status(400).json({ error: z.flattenError(error).fieldErrors });
  }

  const { email, password } = data;
  const user = await User.findOne({ email });

  if (!user) {
    return res.status(404).json({ error: "Invalid Credentials" });
  }

  if (user.deleted) {
    return res.status(403).json({
      error: "Your account has been deleted. Contact app owner to recover.",
    });
  }

  const isPasswordValid = await user.comparePassword(password);

  if (!isPasswordValid) {
    return res.status(404).json({ error: "Invalid Credentials" });
  }

  await createUserSession(user, res);
  res.json({ message: "logged in" });
};

export const getAllUsers = async (req, res) => {
  const allUsers = await User.find({ deleted: false }).lean();
  const allSessions = await Session.find().lean();
  const allSessionsUserId = allSessions.map(({ userId }) => userId.toString());
  const allSessionsUserIdSet = new Set(allSessionsUserId);

  const transformedUsers = allUsers.map(({ _id, name, email, role }) => ({
    id: _id,
    name,
    email,
    role,
    isLoggedIn: allSessionsUserIdSet.has(_id.toString()),
  }));
  res.status(200).json(transformedUsers);
};

export const getCurrentUser = async (req, res) => {
  const user = await User.findById(req.user._id).lean();
  res.status(200).json({
    name: user.name,
    email: user.email,
    picture: user.picture,
    role: user.role,
  });
};

export const logout = async (req, res) => {
  const { sid } = req.signedCookies;
  await deleteSessionById(sid);
  clearSessionCookie(res);
  res.status(204).end();
};

export const logoutById = async (req, res, next) => {
  try {
    await deleteSessionsByUserId(req.params.userId);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
};

export const logoutAll = async (req, res) => {
  const { sid } = req.signedCookies;
  const session = await getSessionById(sid);
  if (session?.userId) {
    await deleteSessionsByUserId(session.userId);
  }
  clearSessionCookie(res);
  res.status(204).end();
};

export const deleteUser = async (req, res, next) => {
  const { userId } = req.params;
  if (req.user._id.toString() === userId) {
    return res.status(403).json({ error: "You can not delete yourself." });
  }
  try {
    await Session.deleteMany({ userId });
    await User.findByIdAndUpdate(userId, { deleted: true });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
};

const ALLOWED_AVATAR_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

function resolveAvatarExtension(filename = "", contentType = "") {
  const extFromName = path.extname(filename).toLowerCase();
  if (ALLOWED_AVATAR_EXTS.has(extFromName)) return extFromName;
  const mimeMap = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
  };
  return mimeMap[contentType.toLowerCase()] || null;
}

async function deletePreviousAvatar(picturePath) {
  if (!picturePath || !picturePath.startsWith("/user/avatar/")) return;
  const oldFile = path.basename(picturePath.split("?")[0]);
  await deleteStorageObject(`avatars/${oldFile}`);
}

export const uploadAvatar = async (req, res, next) => {
  try {
    const ext = resolveAvatarExtension(
      req.headers.filename || "",
      req.headers["content-type"] || ""
    );

    if (!ext) {
      return res.status(400).json({
        error: "Unsupported image format. Use PNG, JPG, WEBP, or GIF.",
      });
    }

    const user = await User.findById(req.user._id).select("picture").lean();
    await deletePreviousAvatar(user?.picture);

    const avatarFileName = `${req.user._id.toString()}-${Date.now()}${ext}`;
    const storageKey = `avatars/${avatarFileName}`;

    await saveStreamToStorage(storageKey, req, {
      contentType: req.headers["content-type"],
      maxBytes: MAX_AVATAR_BYTES,
    });

    const pictureUrl = `/user/avatar/${avatarFileName}`;
    await User.findByIdAndUpdate(req.user._id, { picture: pictureUrl });
    return res.status(200).json({ picture: pictureUrl });
  } catch (err) {
    if (err.code === "FILE_TOO_LARGE") {
      return res.status(413).json({ error: "Avatar image must be under 5 MB." });
    }
    next(err);
  }
};

export const getAvatar = async (req, res) => {
  const safeName = path.basename(req.params.filename || "");
  if (!safeName) return res.status(404).end();
  return sendStorageObject(`avatars/${safeName}`, res);
};

export const removeAvatar = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id).select("picture").lean();
    await deletePreviousAvatar(user?.picture);
    await User.findByIdAndUpdate(req.user._id, { picture: "" });
    return res.status(200).json({ picture: "" });
  } catch (err) {
    next(err);
  }
};
