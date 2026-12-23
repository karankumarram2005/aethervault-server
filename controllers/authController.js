import mongoose, { Types } from "mongoose";
import OTP from "../models/otpModel.js";
import User from "../models/userModel.js";
import Directory from "../models/directoryModel.js";
import { verifyIdToken } from "../services/googleAuthService.js";
import { sendOtpService } from "../services/sendOtpService.js";
import { createUserSession } from "../services/sessionService.js";
import { otpSchema } from "../validators/schemaValidator.js";
import z from "zod";

export const sendOtp = async (req, res, next) => {
  const { email } = req.body;
  const resData = await sendOtpService(email);
  res.status(201).json(resData);
};

export const verifyOtp = async (req, res, next) => {
  const { success, data, error } = otpSchema.safeParse(req.body)

  if (!success) {
    return res.status(400).json({ error: z.flattenError(error).fieldErrors })
  }

  const { email, otp } = data;
  const otpRecord = await OTP.findOne({ email, otp });

  if (!otpRecord) {
    return res.status(400).json({ error: "Invalid or Expired OTP!" });
  }

  return res.json({ message: "OTP Verified!" });
};

export const loginWithGoogle = async (req, res, next) => {
  try {
    const { idToken } = req.body;
    const userData = await verifyIdToken(idToken);
    const { name, email, picture } = userData;
    const user = await User.findOne({ email }).select("-__v");
    if (user) {
      if (user.deleted) {
        return res.status(403).json({
          error: "Your account has been deleted. Contact app owner to recover.",
        });
      }

      if (
        picture &&
        (!user.picture || user.picture.includes("vecteezy.com"))
      ) {
        user.picture = picture;
        await user.save();
      }

      await createUserSession(user, res);
      return res.json({ message: "logged in" });
    }

    const mongooseSession = await mongoose.startSession();
    let createdUser;

    try {
      const rootDirId = new Types.ObjectId();
      const userId = new Types.ObjectId();

      mongooseSession.startTransaction();

      await Directory.create(
        [
          {
            _id: rootDirId,
            name: `root-${email}`,
            parentDirId: null,
            userId,
          },
        ],
        { session: mongooseSession }
      );

      const [newUser] = await User.create(
        [
          {
            _id: userId,
            name,
            email,
            picture,
            rootDirId,
          },
        ],
        { session: mongooseSession }
      );

      createdUser = newUser;
      await mongooseSession.commitTransaction();
    } catch (err) {
      await mongooseSession.abortTransaction();
      throw err;
    } finally {
      mongooseSession.endSession();
    }

    await createUserSession(createdUser, res);
    res.status(201).json({ message: "account created and logged in" });
  } catch (err) {
    next(err);
  }
};
