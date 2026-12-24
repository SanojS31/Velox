import { randomBytes } from "node:crypto";
import type { Express } from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  streamWithCitations,
  type GenerateContext,
  type Generator,
  type RetrievedChunk,
  type Retriever,
} from "@docmind/ai-rag";
import { ChatMessage, Conversation, Document, newObjectId } from "@docmind/core";
import {
  DOCUMENT_STATUS,
  NO_ANSWER_TEXT,
  type ChatEvent,
  type DocumentStatus,
} from "@docmind/shared";
import { cookieHeader, getCookies, startTestInfra, type TestInfra } from "./helpers.js";

const PASSWORD = "correct horse battery";
const CHAT = "/api/v1/chat";

let infra: TestInfra;
let app: Express;

const unique = () => randomBytes(8).toString("hex");

interface Session {
  cookies: Record<string, string>;
  csrf: string;
  userId: string;
}

async function signUp(name: string): Promise<Session> {
  const res = await request(app)
    .post("/api/v1/auth/register")
    .send({ email: `${name}-${unique()}@example.com`, password: PASSWORD });
  expect(res.status).toBe(201);
  const cookies = getCookies(res);
  return { cookies, csrf: res.body.csrfToken as string, userId: res.body.user.id as string };
}

const authed = (session: Session) => ({
  Cookie: cookieHeader(session.cookies),
  "x-csrf-token": session.csrf,
});

function parseSSE(body: string): ChatEvent[] {
  return body
    .split("\n\n")
    .filter((block) => block.includes("data:"))
    .map((block) => {
      const dataLine = block.split("\n").find((l) => l.startsWith("data:"));
      return JSON.parse(dataLine!.slice(5)) as ChatEvent;
    });
}

let retrieved: RetrievedChunk[] = [];
let modelOutput: string[] = [];

const fakeRetriever: Retriever = {
  async retrieve(query) {
    retrievedFor.push(query);
    return retrieved;
  },
};

let lastContext: GenerateContext | undefined;
let retrievedFor: string[] = [];

const fakeGenerator: Generator = {
  async *generate(_question, chunks, documentId, context) {
    lastContext = context;
    const stream = (async function* () {
      yield* modelOutput;
    })();
    yield* streamWithCitations(stream, { chunks, documentId });
  },
};

async function createDocument(userId: string, status: DocumentStatus): Promise<string> {
  const docId = newObjectId();
  await Document.create({
    _id: docId,
    userId,
    fileName: "test.txt",
    sourceType: "txt",
    mimeType: "text/plain",
    sizeBytes: 10,
    fileHash: randomBytes(16).toString("hex"),
    storageKey: `users/${userId}/docs/${docId}/original`,
    status,
  });
  return String(docId);
}

beforeAll(async () => {
  infra = await startTestInfra();
  const rateLimit = {
    authPerIp: { points: 100_000, durationSeconds: 900, blockSeconds: 0 },
    loginPerAccount: infra.config.rateLimit.loginPerAccount,
    uploadPerUser: { points: 100_000, durationSeconds: 900, blockSeconds: 0 },
    chatPerUser: { points: 100_000, durationSeconds: 60, blockSeconds: 0 },
  };
  app = infra.makeApp(
    "chat",
    { rateLimit },
    { retriever: fakeRetriever, generator: fakeGenerator },
  );
});

afterAll(async () => {
  await infra.close();
});

describe("POST /api/v1/chat", () => {
  it("returns 401 without authentication", async () => {
    const res = await request(app)
      .post(CHAT)
      .send({ documentId: "000000000000000000000000", question: "hello?" });
    expect(res.status).toBe(401);
  });

  it("returns 400 with missing fields", async () => {
    const session = await signUp("chat-val");
    const res = await request(app).post(CHAT).set(authed(session)).send({});
    expect(res.status).toBe(400);
  });

  it("rejects a question without a matching CSRF header, before streaming", async () => {
    const session = await signUp("chat-csrf");
    const body = { documentId: "000000000000000000000000", question: "hello?" };
    const cookie = cookieHeader(session.cookies);

    const missing = await request(app).post(CHAT).set("Cookie", cookie).send(body);
    const wrong = await request(app)
      .post(CHAT)
      .set({ Cookie: cookie, "x-csrf-token": "not-the-token" })
      .send(body);

    for (const res of [missing, wrong]) {
      expect(res.status).toBe(403);
      expect(res.headers["content-type"]).toContain("application/json");
      expect(res.body.error.code).toBe("CSRF_INVALID");
    }
  });

  it("limits questions per user with a 429 and Retry-After, before streaming", async () => {
    const limited = infra.makeApp(
      "chat-limit",
      { rateLimit: { chatPerUser: { points: 2, durationSeconds: 60, blockSeconds: 0 } } },
      { retriever: fakeRetriever, generator: fakeGenerator },
    );
    const [first, second] = [await signUp("chat-rate-a"), await signUp("chat-rate-b")];
    const ask = (session: Session) =>
      request(limited)
        .post(CHAT)
        .set(authed(session))
        .send({ documentId: "000000000000000000000000", question: "hello?" });

    expect((await ask(first)).status).toBe(200);
    expect((await ask(first)).status).toBe(200);
    const blocked = await ask(first);
    expect(blocked.status).toBe(429);
    expect(blocked.headers["content-type"]).toContain("application/json");
    expect(blocked.body.error.code).toBe("RATE_LIMITED");
    const retryAfter = Number(blocked.headers["retry-after"]);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);

    expect((await ask(second)).status).toBe(200);
  });

  it("streams error for a non-existent document", async () => {
    const session = await signUp("chat-404");
    const res = await request(app)
      .post(CHAT)
      .set(authed(session))
      .send({ documentId: "000000000000000000000000", question: "hello?" });

    expect(res.headers["content-type"]).toContain("text/event-stream");
    const events = parseSSE(res.text);
    const errorEvent = events.find((e) => e.type === "error");
    expect(errorEvent).toBeDefined();
    if (errorEvent?.type === "error") {
      expect(errorEvent.message).toContain("not found");
    }
  });

  it("streams error for a non-INDEXED document", async () => {
    const session = await signUp("chat-status");
    const docId = await createDocument(session.userId, DOCUMENT_STATUS.UPLOADED);

    const res = await request(app)
      .post(CHAT)
      .set(authed(session))
      .send({ documentId: docId, question: "hello?" });

    expect(res.headers["content-type"]).toContain("text/event-stream");
    const events = parseSSE(res.text);
    const errorEvent = events.find((e) => e.type === "error");
    expect(errorEvent).toBeDefined();
    if (errorEvent?.type === "error") {
      expect(errorEvent.message).toContain("not ready");
    }
  });

  it("streams verified citations and a grouped done event", async () => {
    const session = await signUp("chat-cite");
    const docId = await createDocument(session.userId, DOCUMENT_STATUS.INDEXED);
    retrieved = [
      {
        chunkId: "c1",
        chunkIndex: 0,
        text: "Refunds are paid within 14 days.",
        pageStart: 0,
        pageEnd: 0,
        score: 0.9,
      },
    ];
    modelOutput = ['Within 14 days [[1|"Refunds are ', 'paid within 14 days"]].'];

    const res = await request(app)
      .post(CHAT)
      .set(authed(session))
      .send({ documentId: docId, question: "When are refunds paid?" });

    expect(res.text).toContain("event: citation\n");
    expect(res.text).not.toContain("[[");
    const events = parseSSE(res.text);
    expect(events.map((e) => (e.type === "chunk" ? e.text : "")).join("")).toBe(
      "Within 14 days [1].",
    );
    expect(events.find((e) => e.type === "citation")).toEqual({
      type: "citation",
      index: 1,
      chunkId: "c1",
      documentId: docId,
      page: null,
      quote: "Refunds are paid within 14 days",
    });
    expect(events.at(-1)).toEqual({
      type: "done",
      citations: [
        {
          documentId: docId,
          page: null,
          indexes: [1],
          quotes: ["Refunds are paid within 14 days"],
        },
      ],
    });
  });

  it("says so when nothing relevant is retrieved", async () => {
    const session = await signUp("chat-empty");
    const docId = await createDocument(session.userId, DOCUMENT_STATUS.INDEXED);
    retrieved = [];

    const res = await request(app)
      .post(CHAT)
      .set(authed(session))
      .send({ documentId: docId, question: "hello?" });

    expect(parseSSE(res.text)).toEqual([
      { type: "conversation", id: expect.any(String), title: "hello?" },
      { type: "chunk", text: NO_ANSWER_TEXT },
      { type: "done", citations: [] },
    ]);
  });
});

describe("conversations", () => {
  const CONVOS = "/api/v1/conversations";
  const refund: RetrievedChunk = {
    chunkId: "c1",
    chunkIndex: 0,
    text: "Refunds are paid within 14 days.",
    pageStart: 0,
    pageEnd: 0,
    score: 0.9,
  };

  async function ask(
    session: Session,
    documentId: string,
    question: string,
    conversationId?: string,
  ) {
    const res = await request(app)
      .post(CHAT)
      .set(authed(session))
      .send({ documentId, question, ...(conversationId ? { conversationId } : {}) });
    expect(res.status).toBe(200);
    const events = parseSSE(res.text);
    const first = events[0];
    if (first?.type !== "conversation") throw new Error("expected a conversation event first");
    return { events, conversationId: first.id };
  }

  it("saves a new conversation with the question, the answer and its citations", async () => {
    const session = await signUp("convo-save");
    const docId = await createDocument(session.userId, DOCUMENT_STATUS.INDEXED);
    retrieved = [refund];
    modelOutput = ['Within 14 days [[1|"Refunds are paid within 14 days"]].'];

    const { conversationId } = await ask(session, docId, "When are refunds paid?");

    const list = await request(app).get(`${CONVOS}?documentId=${docId}`).set(authed(session));
    expect(list.status).toBe(200);
    expect(list.body.conversations).toHaveLength(1);
    expect(list.body.conversations[0]).toMatchObject({
      id: conversationId,
      title: "When are refunds paid?",
      messageCount: 2,
    });

    const one = await request(app).get(`${CONVOS}/${conversationId}`).set(authed(session));
    expect(one.status).toBe(200);
    expect(one.body.messages).toHaveLength(2);
    expect(one.body.messages[0]).toMatchObject({ role: "user", content: "When are refunds paid?" });
    expect(one.body.messages[1]).toMatchObject({
      role: "assistant",
      content: "Within 14 days [1].",
      status: "complete",
      citations: [{ index: 1, chunkId: "c1", quote: "Refunds are paid within 14 days" }],
    });
  });

  it("sends earlier turns with a follow-up and keeps separate conversations apart", async () => {
    const session = await signUp("convo-follow");
    const docId = await createDocument(session.userId, DOCUMENT_STATUS.INDEXED);
    retrieved = [refund];
    modelOutput = ['Within 14 days [[1|"Refunds are paid within 14 days"]].'];

    const first = await ask(session, docId, "When are refunds paid?");
    retrievedFor = [];
    await ask(session, docId, "Is that for all orders?", first.conversationId);
    expect(lastContext?.history).toEqual([
      { role: "user", content: "When are refunds paid?" },
      { role: "assistant", content: "Within 14 days [1]." },
    ]);
    // The test app has no rewriter, so the follow-up is searched as typed.
    expect(retrievedFor).toEqual(["Is that for all orders?"]);

    const second = await ask(session, docId, "Something else");
    expect(second.conversationId).not.toBe(first.conversationId);
    expect(lastContext?.history).toEqual([]);

    const list = await request(app).get(`${CONVOS}?documentId=${docId}`).set(authed(session));
    expect(list.body.conversations.map((c: { id: string }) => c.id)).toEqual([
      second.conversationId,
      first.conversationId,
    ]);
    expect(list.body.conversations[1].messageCount).toBe(4);
  });

  it("keeps conversations private to their owner", async () => {
    const [owner, other] = [await signUp("convo-owner"), await signUp("convo-other")];
    const docId = await createDocument(owner.userId, DOCUMENT_STATUS.INDEXED);
    retrieved = [];
    const { conversationId } = await ask(owner, docId, "hi");

    expect((await request(app).get(`${CONVOS}/${conversationId}`).set(authed(other))).status).toBe(
      404,
    );
    const hijack = await request(app)
      .post(CHAT)
      .set(authed(other))
      .send({ documentId: docId, question: "x", conversationId });
    expect(parseSSE(hijack.text).find((e) => e.type === "error")).toBeDefined();
    expect(
      (await request(app).delete(`${CONVOS}/${conversationId}`).set(authed(other))).status,
    ).toBe(404);
  });

  it("renames and deletes a conversation with its messages", async () => {
    const session = await signUp("convo-edit");
    const docId = await createDocument(session.userId, DOCUMENT_STATUS.INDEXED);
    retrieved = [];
    const { conversationId } = await ask(session, docId, "hello");

    const renamed = await request(app)
      .patch(`${CONVOS}/${conversationId}`)
      .set(authed(session))
      .send({ title: "  Refund policy  " });
    expect(renamed.status).toBe(200);
    expect(renamed.body.conversation.title).toBe("Refund policy");

    const gone = await request(app).delete(`${CONVOS}/${conversationId}`).set(authed(session));
    expect(gone.status).toBe(204);
    expect(await Conversation.countDocuments({ _id: conversationId })).toBe(0);
    expect(await ChatMessage.countDocuments({ conversationId })).toBe(0);
  });

  it("rejects an unknown conversation id", async () => {
    const session = await signUp("convo-bad");
    const docId = await createDocument(session.userId, DOCUMENT_STATUS.INDEXED);
    const bad = await request(app)
      .post(CHAT)
      .set(authed(session))
      .send({ documentId: docId, question: "x", conversationId: "nope" });
    expect(bad.status).toBe(400);
    const missing = await request(app)
      .post(CHAT)
      .set(authed(session))
      .send({ documentId: docId, question: "x", conversationId: String(newObjectId()) });
    expect(parseSSE(missing.text)[0]).toEqual({ type: "error", message: "Conversation not found" });
  });
});
