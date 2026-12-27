import { MockLanguageModelV3 } from "ai/test";

// Exercise a real authenticated tool and deliberately stop without generating an answer.
export function mockModel() {
  let called = false;
  return new MockLanguageModelV3({
    doStream: async () => {
      const search = !called;
      called = true;
      return { stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "stream-start", warnings: [] });
          if (search) controller.enqueue({ type: "tool-call", toolCallId: "probe",
            toolName: "search_restaurants", input: "{}" });
          controller.enqueue({ type: "finish", finishReason: { unified: search ? "tool-calls" : "stop", raw: undefined },
            usage: { inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: undefined, text: undefined, reasoning: undefined } } });
          controller.close();
        },
      }) };
    },
  });
}
