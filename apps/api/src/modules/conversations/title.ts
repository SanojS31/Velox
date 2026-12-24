import { CONVERSATION_TITLE_MAX } from "@docmind/shared";

/** Names a new conversation after its first question, cut at a word boundary. */
export function titleFrom(question: string): string {
  const text = question.replace(/\s+/g, " ").trim();
  if (!text) return "New chat";
  if (text.length <= CONVERSATION_TITLE_MAX) return text;
  const cut = text.slice(0, CONVERSATION_TITLE_MAX - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > 40 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
