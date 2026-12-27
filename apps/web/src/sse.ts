import { ChatStreamEventSchema } from "@twiggy/contracts";
import type { ChatEvent } from "./types";

export class ChatRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ChatRequestError";
  }
}

export async function readChatEvents(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: ChatEvent) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventType = "";
  let dataLines: string[] = [];

  const dispatch = () => {
    if (dataLines.length === 0) return;
    const parsed: unknown = JSON.parse(dataLines.join("\n"));
    const event = ChatStreamEventSchema.parse(parsed);
    if (eventType && event.type !== eventType) {
      throw new Error("The chat stream event name did not match its payload.");
    }
    onEvent(event);
    eventType = "";
    dataLines = [];
  };

  const consumeLines = (flush: boolean) => {
    const lines = buffer.split(/\r?\n/);
    buffer = flush ? "" : lines.pop() ?? "";
    for (const line of lines) {
      if (line === "") {
        dispatch();
      } else if (line.startsWith(":")) {
        continue;
      } else {
        const separator = line.indexOf(":");
        const field = separator === -1 ? line : line.slice(0, separator);
        const value = separator === -1 ? "" : line.slice(separator + 1).replace(/^ /, "");
        if (field === "event") eventType = value;
        if (field === "data") dataLines.push(value);
      }
    }
    if (flush) dispatch();
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      consumeLines(false);
    }
    buffer += decoder.decode();
    consumeLines(true);
  } finally {
    reader.releaseLock();
  }
}

export async function streamChat(
  token: string,
  message: string,
  sessionId: string | null,
  onEvent: (event: ChatEvent) => void,
): Promise<void> {
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify({ message, ...(sessionId ? { sessionId } : {}) }),
    cache: "no-store",
  });
  if (!response.ok) {
    let messageFromServer = "Genie could not connect. Please try again.";
    try {
      const body: unknown = await response.json();
      if (
        typeof body === "object" && body !== null && "error" in body &&
        typeof body.error === "object" && body.error !== null &&
        "message" in body.error && typeof body.error.message === "string"
      ) messageFromServer = body.error.message;
    } catch {
      // The API can close before sending a JSON error body.
    }
    throw new ChatRequestError(messageFromServer, response.status);
  }
  if (!response.body) throw new Error("The chat connection did not provide a stream.");
  let terminal = false;
  try {
    await readChatEvents(response.body, event => {
      terminal = event.type === "done" || event.type === "error";
      onEvent(event);
    });
  } catch {
    throw new Error("The chat stream was interrupted. Check your cart and latest order before retrying.");
  }
  if (!terminal) throw new Error("The chat stream ended before Genie finished. Check your cart before retrying.");
}
