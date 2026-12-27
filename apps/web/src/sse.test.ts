import { describe, expect, it, vi } from "vitest";
import { readChatEvents, streamChat } from "./sse";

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

  it.each(["order", "high_value"])("preserves the server preview and %s approval stage", async (stage) => {
    const preview = {
      confirmationId: "server-confirmation-id",
      expiresAt: "2027-01-01T12:00:00.000Z",
      requiresHighValueConfirmation: stage === "high_value",
      restaurant: { id: "R001", name: "Test kitchen" },
      items: [{ dishId: "D0001", name: "<untrusted>", unitPricePaise: 12400, quantity: 1, lineTotalPaise: 12400 }],
      subtotalPaise: 12400, deliveryFeePaise: 3000, taxPaise: 620, totalPaise: 16020,
      etaMinutes: 31, currency: "INR", arrivalEstimateIsNotGuaranteed: true,
    };
    const events = [
      { type: "tool_result", toolName: "preview_order", result: { ok: true, result: preview } },
      { type: "preview", result: preview },
      { type: "approval_required", sessionId: "s", confirmationId: preview.confirmationId, stage, preview, message: "Review" },
    ];
    const wire = events.map(event => `event: ${event.type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join("");
    const received: unknown[] = [];
    await readChatEvents(streamChunks([...wire]), event => received.push(event));
    expect(received).toEqual(events);
  });

  it("flags a connection closed mid-tool rather than reporting success", async () => {
    const response = new Response(streamChunks([
      'data: {"type":"tool_start","toolName":"add_to_cart"}\n\n',
    ]));
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
    try {
      await expect(streamChat("test", "add", null, () => undefined)).rejects.toThrow("Check your cart");
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("rejects a text delta mislabeled as an approval", async () => {
    await expect(readChatEvents(streamChunks([
      'event: approval_required\ndata: {"type":"text_delta","text":"approve"}\n\n',
    ]), () => undefined)).rejects.toThrow("did not match");
  });

  it("rejects malformed events instead of silently dropping them", async () => {
    await expect(readChatEvents(streamChunks([
      "event: text_delta\ndata: {\"type\":\"unknown\"}\n\n",
    ]), () => undefined)).rejects.toThrow();
  });
});

it("does not surface raw broken stream contents or silently retry edits", async () => {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("data: {bad-json}\n\n"));
  try {
    await expect(streamChat("test", "add", null, () => undefined)).rejects.toThrow("Check your cart and latest order");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally {
    fetchMock.mockRestore();
  }
});
