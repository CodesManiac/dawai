import { describe, expect, it } from "vitest";

import { createFakeAiProvider } from "@/server/ai/providers/fake";

const request = {
  model: "fake/model",
  provider: "fake",
  messages: [{ role: "user" as const, content: "hello" }],
  maxOutputTokens: 100,
  maxOutputCharacters: 1000,
  timeoutMs: 1000,
};

describe("fake AI provider", () => {
  it("returns deterministic text", async () => {
    const provider = createFakeAiProvider({ text: "lesson" });
    const result = await provider.generateText(request);
    expect(result.text).toBe("lesson");
    expect(result.metadata.providerId).toBe("fake");
  });

  it("streams chunks and resolves completion", async () => {
    const provider = createFakeAiProvider({ streamChunks: ["a", "b"] });
    const stream = provider.streamText(request);
    const chunks: string[] = [];
    for await (const chunk of stream.textStream) chunks.push(chunk);
    const completion = await stream.completion;
    expect(chunks).toEqual(["a", "b"]);
    expect(completion.status).toBe("completed");
  });

  it("cancels streams without unhandled rejection", async () => {
    const provider = createFakeAiProvider({
      streamChunks: ["a", "b", "c"],
      chunkDelayMs: 5,
    });
    const stream = provider.streamText(request);
    const iterator = stream.textStream[Symbol.asyncIterator]();
    await iterator.next();
    stream.cancel();
    await expect(iterator.next()).rejects.toMatchObject({ code: "cancelled" });
    const completion = await stream.completion;
    expect(completion.status === "cancelled" || completion.status === "failed").toBe(true);
  });
});
