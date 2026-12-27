import { describe, expect, it } from "vitest";
import { readChatEvents } from "./sse";

function streamChunks(chunks: string[]) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe("chat SSE reader", () => {
  it("parses chunked events, tool results, and a final unterminated event", async () => {
    const received: unknown[] = [];
    await readChatEvents(streamChunks([
      "event: session\ndata: {\"type\":\"session\",\"sessionId\":\"session-1\"}\n\n",
      "event: tool_start\ndata: {\"type\":\"tool_start\",\"toolName\":\"search_restaurants\"}\n\n",
      "event: text_delta\ndata: {\"type\":\"text_delta\",\"text\":\"Hello\"}",
    ]), (event) => received.push(event));
    expect(received).toEqual([
      { type: "session", sessionId: "session-1" },
      { type: "tool_start", toolName: "search_restaurants" },
      { type: "text_delta", text: "Hello" },
    ]);
  });

  it("rejects malformed events instead of silently dropping them", async () => {
    await expect(readChatEvents(streamChunks([
      "event: text_delta\ndata: {\"type\":\"unknown\"}\n\n",
    ]), () => undefined)).rejects.toThrow();
  });
});
