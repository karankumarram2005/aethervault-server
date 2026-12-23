import { model, Schema } from "mongoose";

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

const sessionSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      required: true,
      index: true,
    },
    rootDirId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    role: {
      type: String,
      enum: ["Admin", "Manager", "User"],
      default: "User",
    },
    createdAt: {
      type: Date,
      default: Date.now,
      expires: SESSION_TTL_SECONDS,
    },
  },
  {
    strict: "throw",
  }
);

const Session = model("Session", sessionSchema);

export default Session;
