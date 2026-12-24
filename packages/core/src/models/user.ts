import { Schema, model } from "mongoose";

const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    /** Display name. Older accounts have none until the user sets one. */
    name: { type: String, trim: true, maxlength: 60, default: null },
    /** Object storage key of the profile picture, or null when there is none. */
    avatarKey: { type: String, default: null },
    /** Changes whenever the picture changes, so browsers can cache each version for long. */
    avatarUpdatedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export const User = model("User", userSchema);
