import { cartPreviewCommand, mcpEndpoint } from "./runtime.js";
import { ChatMessageRole, prisma } from "@twiggy/database";
import type { LanguageModel } from "ai";
import type { RequestHandler } from "express";
import {
  ChatApprovalRequestSchema,
  ChatApprovalResultSchema,
  ChatRequestSchema,
  ChatStreamEventSchema,
  OrderPreviewSchema,
} from "@twiggy/contracts";
import type { AuthenticatedRequest } from "./auth.js";
import { previewOrder } from "./commerce/service.js";
import { ApiError } from "./errors.js";
import {
  approvalEvent,
  classifyHumanApprovalReply,
  createChatOrderApproval,
  expireChatOrderApproval,
  getPendingChatOrderApproval,
  resolveChatOrderApproval,
} from "./chat-approval.js";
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
  observeUsage?: (userId: string, usage: { input: number; output: number } | null) => void;
  modelFactory?: () => LanguageModel;
  mcpClientFactory?: (endpoint: string, authorization: string) => ConnectedGenieMcpClient;
}

function writeEvent(res: Parameters<RequestHandler>[1], event: GenieEvent) {
  if (res.destroyed || res.writableEnded) return;
  const validated = ChatStreamEventSchema.parse(event);
  res.write(`event: ${validated.type}\ndata: ${JSON.stringify(validated)}\n\n`);
}

function startEventStream(res: Parameters<RequestHandler>[1]) {
  res.status(200).set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
}

async function persistAssistantMessage(sessionId: string, content: string) {
  await prisma.chatMessage.create({
    data: { sessionId, role: ChatMessageRole.ASSISTANT, content },
  });
  await prisma.chatSession.update({
    where: { id: sessionId },
    data: { updatedAt: new Date() },
  });
}

async function streamApprovalResult(
  res: Parameters<RequestHandler>[1],
  userId: string,
  sessionId: string,
  confirmationId: string,
  decision: "approve" | "reject",
  persistAssistant: boolean,
) {
  const write = (event: GenieEvent) => writeEvent(res, event);
  try {
    const result = await resolveChatOrderApproval(
      userId,
      sessionId,
      confirmationId,
      decision,
    );
    if (result.type === "approval_required") {
      write({ type: "preview", result: result.preview });
      write(result);
      write({ type: "text_delta", text: result.message });
      if (persistAssistant) await persistAssistantMessage(sessionId, result.message);
    } else if (result.type === "approval_rejected") {
      const message = "The preview was rejected. No order was placed.";
      write(result);
      write({ type: "text_delta", text: message });
      if (persistAssistant) await persistAssistantMessage(sessionId, message);
    } else {
      const message = `Order placed. Reference: ${result.orderId}.`;
      write(result);
      write({ type: "text_delta", text: message });
      if (persistAssistant) await persistAssistantMessage(sessionId, message);
    }
    write({
      type: "done",
      sessionId,
      finishReason: "stop",
      toolCallLimitReached: false,
    });
  } catch (error) {
    reportStreamError(error, write);
    write({
      type: "done",
      sessionId,
      finishReason: "error",
      toolCallLimitReached: false,
    });
  }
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

      if (cartPreviewCommand(parsed.data.message)) {
        const preview = OrderPreviewSchema.parse(await previewOrder(auth.userId));
        await createChatOrderApproval(auth.userId, session.id, preview);
        const approval = approvalEvent(session.id, preview.confirmationId, "order", preview);
        startEventStream(res);
        streamStarted = true;
        writeEvent(res, { type: "session", sessionId: session.id });
        writeEvent(res, { type: "preview", result: preview });
        writeEvent(res, approval);
        writeEvent(res, { type: "done", sessionId: session.id, finishReason: "stop", toolCallLimitReached: false });
        res.end();
        return;
      }

      const approvalIntent = classifyHumanApprovalReply(parsed.data.message);
      const pendingApproval = await getPendingChatOrderApproval(auth.userId, session.id);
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

      if (pendingApproval && approvalIntent !== "other") {
        startEventStream(res);
        streamStarted = true;
        const write = (event: GenieEvent) => writeEvent(res, event);
        write({ type: "session", sessionId: session.id });
        if (approvalIntent === "ambiguous") {
          if (pendingApproval.expiresAt <= new Date()) {
            await expireChatOrderApproval(pendingApproval.id);
            write({
              type: "error",
              code: "CONFIRMATION_EXPIRED",
              message: "This preview has expired. Request a new preview before approving an order.",
            });
            write({
              type: "done",
              sessionId: session.id,
              finishReason: "error",
              toolCallLimitReached: false,
            });
          } else {
            const preview = OrderPreviewSchema.parse(pendingApproval.previewSnapshot);
            const stage = pendingApproval.status === "AWAITING_HIGH_VALUE" ? "high_value" : "order";
            const message = "No order was placed. Please explicitly approve or reject this exact preview, or tell me what you would like to change.";
            write({ type: "preview", result: preview });
            write({
              type: "approval_required",
              sessionId: session.id,
              confirmationId: preview.confirmationId,
              stage,
              preview,
              message: stage === "order"
                ? "Review this exact order preview, then explicitly approve or reject it."
                : "This total exceeds ₹2,000. Explicitly approve this exact order a second time.",
            });
            write({ type: "text_delta", text: message });
            await persistAssistantMessage(session.id, message);
            write({
              type: "done",
              sessionId: session.id,
              finishReason: "stop",
              toolCallLimitReached: false,
            });
          }
        } else {
          await streamApprovalResult(
            res,
            auth.userId,
            session.id,
            pendingApproval.orderConfirmation.confirmationId,
            approvalIntent,
            true,
          );
        }
        res.end();
        return;
      }

      if (pendingApproval && approvalIntent === "other" &&
          pendingApproval.expiresAt <= new Date()) {
        await expireChatOrderApproval(pendingApproval.id);
      }

      const messages = previousMessages.reverse().map((message) => ({
        role: message.role === ChatMessageRole.USER ? "user" as const : "assistant" as const,
        content: message.content,
      }));
      messages.push({ role: "user", content: parsed.data.message });

      const model = (options.modelFactory ?? configuredGenieModel)();
      const endpoint = mcpEndpoint();
      mcpClient = (options.mcpClientFactory ?? createGenieMcpClient)(endpoint, authorization);
      try {
        await mcpClient.connect();
      } catch (error) {
        console.error("Genie MCP connection failed", error instanceof Error ? error.name : "unknown");
        throw new ApiError(503, "MCP_UNAVAILABLE", "Commerce tools are unavailable");
      }

      startEventStream(res);
      streamStarted = true;
      const write = (event: GenieEvent) => writeEvent(res, event);
      write({ type: "session", sessionId: session.id });

      try {
        const turn = await streamGenieTurn({
          model,
          messages,
          mcpClient,
          emit: write,
          onPreview: async (preview) => {
            await createChatOrderApproval(auth.userId, session.id, preview);
            write({ type: "preview", result: preview });
            write({
              type: "approval_required",
              sessionId: session.id,
              confirmationId: preview.confirmationId,
              stage: "order",
              preview,
              message: "Review this exact order preview, then explicitly approve or reject it.",
            });
          },
          abortSignal: abortController.signal,
        });
        options.observeUsage?.(auth.userId, turn.usage);
        if (turn.text && !turn.providerFailed && !abortController.signal.aborted) {
          await persistAssistantMessage(session.id, turn.text);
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

export function createChatApprovalHandler(): RequestHandler {
  return async (req, res, next) => {
    try {
      const parsed = ChatApprovalRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, "VALIDATION_ERROR", "Invalid chat approval request", parsed.error.flatten());
      }
      const auth = (req as AuthenticatedRequest).auth;
      if (!auth) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
      const session = await prisma.chatSession.findFirst({
        where: { id: parsed.data.sessionId, userId: auth.userId },
        select: { id: true },
      });
      if (!session) throw new ApiError(404, "CHAT_SESSION_NOT_FOUND", "Chat session was not found");

      await prisma.chatMessage.create({
        data: {
          sessionId: session.id,
          role: ChatMessageRole.USER,
          content: parsed.data.decision === "approve"
            ? "I explicitly approve the active order preview."
            : "I reject the active order preview.",
        },
      });
      const result = await resolveChatOrderApproval(
        auth.userId,
        session.id,
        parsed.data.confirmationId,
        parsed.data.decision,
        parsed.data.stage,
      );
      const assistantMessage = result.type === "order_placed"
        ? `Order placed. Reference: ${result.orderId}.`
        : result.type === "approval_rejected"
          ? "The preview was rejected. No order was placed."
          : result.message;
      await persistAssistantMessage(session.id, assistantMessage);
      res.json(ChatApprovalResultSchema.parse(result));
    } catch (error) {
      next(error);
    }
  };
}
