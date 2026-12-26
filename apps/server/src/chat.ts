import { ChatMessageRole, prisma } from "@twiggy/database";
import type { LanguageModel } from "ai";
import type { RequestHandler } from "express";
import { ChatRequestSchema, ChatStreamEventSchema } from "@twiggy/contracts";
import type { AuthenticatedRequest } from "./auth.js";
import { ApiError } from "./errors.js";
import {
  configuredGenieModel,
  createGenieMcpClient,
  streamGenieTurn,
  type GenieEvent,
  type GenieMcpClient,
} from "./genie.js";

const CHAT_HISTORY_LIMIT = 24;

type ConnectedGenieMcpClient = GenieMcpClient & { connect(): Promise<void> };

export interface ChatHandlerOptions {
  modelFactory?: () => LanguageModel;
  mcpClientFactory?: (endpoint: string, authorization: string) => ConnectedGenieMcpClient;
}

function writeEvent(res: Parameters<RequestHandler>[1], event: GenieEvent) {
  if (res.destroyed || res.writableEnded) return;
  const validated = ChatStreamEventSchema.parse(event);
  res.write(`event: ${validated.type}\ndata: ${JSON.stringify(validated)}\n\n`);
}

function reportStreamError(error: unknown, write: (event: GenieEvent) => void) {
  if (error instanceof ApiError) {
    write({ type: "error", code: error.code, message: error.message });
  } else {
    console.error("Genie chat request failed", error instanceof Error ? error.name : "unknown");
    write({
      type: "error",
      code: "AI_PROVIDER_UNAVAILABLE",
      message: "Genie could not complete this response. Please try again.",
    });
  }
}

export function createChatHandler(options: ChatHandlerOptions = {}): RequestHandler {
  return async (req, res, next) => {
    let mcpClient: ConnectedGenieMcpClient | undefined;
    let streamStarted = false;
    const abortController = new AbortController();
    req.once("aborted", () => abortController.abort());
    res.once("close", () => {
      if (!res.writableEnded) abortController.abort();
    });

    try {
      const parsed = ChatRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, "VALIDATION_ERROR", "Invalid chat request", parsed.error.flatten());
      }
      const auth = (req as AuthenticatedRequest).auth;
      const authorization = req.headers.authorization;
      if (!auth || !authorization?.startsWith("Bearer ")) {
        throw new ApiError(401, "UNAUTHORIZED", "Bearer authentication is required");
      }
      const model = (options.modelFactory ?? configuredGenieModel)();

      let session = parsed.data.sessionId
        ? await prisma.chatSession.findFirst({
            where: { id: parsed.data.sessionId, userId: auth.userId },
          })
        : null;
      if (parsed.data.sessionId && !session) {
        throw new ApiError(404, "CHAT_SESSION_NOT_FOUND", "Chat session was not found");
      }
      if (!session) {
        session = await prisma.chatSession.create({
          data: {
            userId: auth.userId,
            title: parsed.data.message.slice(0, 80),
          },
        });
      }

      const previousMessages = await prisma.chatMessage.findMany({
        where: { sessionId: session.id },
        orderBy: { id: "desc" },
        take: CHAT_HISTORY_LIMIT,
      });
      await prisma.chatMessage.create({
        data: {
          sessionId: session.id,
          role: ChatMessageRole.USER,
          content: parsed.data.message,
        },
      });
      const messages = previousMessages.reverse().map((message) => ({
        role: message.role === ChatMessageRole.USER ? "user" as const : "assistant" as const,
        content: message.content,
      }));
      messages.push({ role: "user", content: parsed.data.message });

      const endpoint = process.env.MCP_URL ?? "http://127.0.0.1:4000/mcp";
      mcpClient = (options.mcpClientFactory ?? createGenieMcpClient)(endpoint, authorization);
      try {
        await mcpClient.connect();
      } catch (error) {
        console.error("Genie MCP connection failed", error instanceof Error ? error.name : "unknown");
        throw new ApiError(503, "MCP_UNAVAILABLE", "Commerce tools are unavailable");
      }

      res.status(200).set({
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.flushHeaders();
      streamStarted = true;
      const write = (event: GenieEvent) => writeEvent(res, event);
      write({ type: "session", sessionId: session.id });

      try {
        const turn = await streamGenieTurn({
          model,
          messages,
          mcpClient,
          emit: write,
          abortSignal: abortController.signal,
        });
        if (turn.text && !turn.providerFailed && !abortController.signal.aborted) {
          await prisma.chatMessage.create({
            data: {
              sessionId: session.id,
              role: ChatMessageRole.ASSISTANT,
              content: turn.text,
            },
          });
          await prisma.chatSession.update({
            where: { id: session.id },
            data: { updatedAt: new Date() },
          });
        }
        write({
          type: "done",
          sessionId: session.id,
          finishReason: turn.finishReason,
          toolCallLimitReached: turn.toolCallLimitReached,
        });
      } catch (error) {
        if (!abortController.signal.aborted) reportStreamError(error, write);
      }
      res.end();
    } catch (error) {
      if (streamStarted) {
        reportStreamError(error, (event) => writeEvent(res, event));
        res.end();
      } else {
        next(error);
      }
    } finally {
      if (mcpClient) {
        try {
          await mcpClient.close();
        } catch (error) {
          console.error("Genie MCP client close failed", error instanceof Error ? error.name : "unknown");
        }
      }
    }
  };
}
