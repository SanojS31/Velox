import { Schema, model } from "mongoose";

const citationSchema = new Schema(
  {
    index: { type: Number, required: true },
    chunkId: { type: String, required: true },
    documentId: { type: String, required: true },
    page: { type: Number, default: null },
    sectionTitle: { type: String },
    quote: { type: String, required: true },
  },
  { _id: false },
);

/** A question or an answer in a conversation. Answers keep the citations the server verified. */
const chatMessageSchema = new Schema(
  {
    conversationId: { type: Schema.Types.ObjectId, ref: "Conversation", required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    documentId: { type: Schema.Types.ObjectId, ref: "Document", required: true, index: true },
    role: { type: String, enum: ["user", "assistant"], required: true },
    content: { type: String, default: "" },
    citations: { type: [citationSchema], default: [] },
    status: { type: String, enum: ["complete", "error"], default: "complete" },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

chatMessageSchema.index({ conversationId: 1, createdAt: 1 });

export const ChatMessage = model("ChatMessage", chatMessageSchema);
