import { describe, expect, it, vi } from "vitest";
import { MockLanguageModelV3 } from "ai/test";
import { streamGenieTurn } from "./genie.js";

type ModelStreamPart = Awaited<ReturnType<MockLanguageModelV3["doStream"]>>["stream"] extends ReadableStream<
  infer Part
> ? Part : never;

const toolNames = [
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "track_order",
  "cancel_order",
];

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

function modelResponse(
  parts: ModelStreamPart[],
  finishReason: "stop" | "tool-calls" = "stop",
) {
  return {
    stream: new ReadableStream<ModelStreamPart>({
      start(controller) {
        controller.enqueue({ type: "stream-start", warnings: [] });
        for (const part of parts) controller.enqueue(part);
        controller.enqueue({
          type: "finish",
          finishReason: { unified: finishReason, raw: finishReason },
          usage,
        });
        controller.close();
      },
    }),
  };
}

function mockMcpClient() {
  return {
    listTools: vi.fn().mockResolvedValue({
      tools: toolNames.map((name) => ({
        name,
        description: `Test ${name}`,
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
      })),
    }),
    callTool: vi.fn().mockResolvedValue({
      content: [],
      structuredContent: { ok: true, result: { items: [] } },
    }),
    close: vi.fn(),
  };
}

describe("Genie model orchestration", () => {
  it("calls only allow-listed MCP tools and streams the structured preview", async () => {
    const model = new MockLanguageModelV3({
      doStream: [
        modelResponse([{
          type: "tool-call",
          toolCallId: "call-preview",
          toolName: "preview_order",
          input: JSON.stringify({}),
        }], "tool-calls"),
        modelResponse([
          { type: "text-start", id: "answer" },
          { type: "text-delta", id: "answer", delta: "Here is a safe preview." },
          { type: "text-end", id: "answer" },
        ]),
      ],
    });
    const mcpClient = mockMcpClient();
    const events: unknown[] = [];

    const turn = await streamGenieTurn({
      model,
      messages: [{ role: "user", content: "Show me options" }],
      mcpClient,
      emit: (event) => events.push(event),
    });

    expect(turn.text).toBe("Here is a safe preview.");
    expect(mcpClient.callTool).toHaveBeenCalledWith({
      name: "preview_order",
      arguments: {},
    });
    const requestedTools = model.doStreamCalls[0]?.tools?.map((entry) => entry.name);
    expect(requestedTools).toEqual(expect.arrayContaining(toolNames));
    expect(requestedTools).not.toContain("place_order");
    expect(events).toContainEqual(expect.objectContaining({
      type: "tool_start",
      toolName: "preview_order",
    }));
    expect(events).toContainEqual(expect.objectContaining({
      type: "preview",
      result: { items: [] },
    }));
    expect(events).toContainEqual(expect.objectContaining({
      type: "text_delta",
      text: "Here is a safe preview.",
    }));
  });

  it("rejects a response when a required MCP tool is unavailable", async () => {
    const mcpClient = mockMcpClient();
    mcpClient.listTools.mockResolvedValue({ tools: [] });
    const model = new MockLanguageModelV3();

    await expect(streamGenieTurn({
      model,
      messages: [{ role: "user", content: "Find food" }],
      mcpClient,
      emit: () => undefined,
    })).rejects.toMatchObject({ code: "MCP_UNAVAILABLE" });
    expect(model.doStreamCalls).toHaveLength(0);
  });

  it("converts provider failures to a safe streamed error", async () => {
    const model = new MockLanguageModelV3({
      doStream: async () => {
        throw new Error("private provider response");
      },
    });
    const mcpClient = mockMcpClient();
    const events: unknown[] = [];
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      await streamGenieTurn({
        model,
        messages: [{ role: "user", content: "Find food" }],
        mcpClient,
        emit: (event) => events.push(event),
      });
    } finally {
      log.mockRestore();
    }

    expect(events).toContainEqual(expect.objectContaining({
      type: "error",
      code: "AI_PROVIDER_UNAVAILABLE",
    }));
    expect(JSON.stringify(events)).not.toContain("private provider response");
  });

  it("stops MCP execution after the per-turn tool-call limit", async () => {
    const calls = Array.from({ length: 9 }, (_, index) => ({
      type: "tool-call" as const,
      toolCallId: `call-${index}`,
      toolName: "search_restaurants",
      input: JSON.stringify({}),
    }));
    const model = new MockLanguageModelV3({
      doStream: [
        modelResponse(calls, "tool-calls"),
        modelResponse([
          { type: "text-start", id: "limit-answer" },
          { type: "text-delta", id: "limit-answer", delta: "Please continue if you need more." },
          { type: "text-end", id: "limit-answer" },
        ]),
      ],
    });
    const mcpClient = mockMcpClient();
    const events: unknown[] = [];

    const turn = await streamGenieTurn({
      model,
      messages: [{ role: "user", content: "Search extensively" }],
      mcpClient,
      emit: (event) => events.push(event),
    });

    expect(mcpClient.callTool).toHaveBeenCalledTimes(8);
    expect(turn.toolCallLimitReached).toBe(true);
    expect(events).toContainEqual(expect.objectContaining({
      type: "error",
      code: "TOOL_LIMIT_REACHED",
    }));
  });
});
