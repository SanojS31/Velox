import { Schema, model } from "mongoose";

/** One chat about one document. A user can keep several per document, like separate threads. */
const conversationSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    documentId: { type: Schema.Types.ObjectId, ref: "Document", required: true },
    title: { type: String, required: true, trim: true, maxlength: 80 },
    messageCount: { type: Number, default: 0 },
    lastMessageAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true },
);

// The sidebar lists a user's conversations about one document, newest activity first.
conversationSchema.index({ userId: 1, documentId: 1, lastMessageAt: -1 });

export const Conversation = model("Conversation", conversationSchema);
