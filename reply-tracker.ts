import { getAskTimeoutMs } from "./config.ts";
import type { Message, SessionInfo } from "./types.ts";

const FIND_ASK_HINT = "Run `pending` to see waiting asks, or use `send` for a new message.";

export interface IntercomContext {
  from: SessionInfo;
  message: Message;
  receivedAt: number;
}

function matchesPendingSender(context: IntercomContext, to: string): boolean {
  if (context.from.id === to || context.from.id.startsWith(to)) {
    return true;
  }

  return context.from.name?.toLowerCase() === to.toLowerCase();
}

function resolvePendingSender(pending: IntercomContext[], to: string): IntercomContext {
  const exactIdMatches = pending.filter((context) => context.from.id === to);
  if (exactIdMatches.length === 1) {
    return exactIdMatches[0]!;
  }
  if (exactIdMatches.length > 1) {
    throw new Error(`Multiple pending asks from session ID "${to}" — specify \`replyTo\``);
  }

  const lowerTo = to.toLowerCase();
  const exactNameMatches = pending.filter((context) => context.from.name?.toLowerCase() === lowerTo);
  if (exactNameMatches.length === 1) {
    return exactNameMatches[0]!;
  }
  if (exactNameMatches.length > 1) {
    throw new Error(`Multiple pending asks match sender name "${to}" — specify a full session ID or \`replyTo\``);
  }

  const idPrefixMatches = pending.filter((context) => context.from.id.startsWith(to));
  if (idPrefixMatches.length === 1) {
    return idPrefixMatches[0]!;
  }
  if (idPrefixMatches.length > 1) {
    throw new Error(`Multiple pending asks match ID prefix "${to}" — use a longer session ID prefix or specify \`replyTo\``);
  }

  throw new Error(`No pending ask from "${to}". ${FIND_ASK_HINT}`);
}

export class ReplyTracker {
  private readonly pendingAsks = new Map<string, IntercomContext>();
  private readonly recentMessages = new Map<string, IntercomContext>();
  private readonly pendingTurnContexts: IntercomContext[] = [];
  private currentTurnContext: IntercomContext | null = null;
  private ambiguousTurn = false;

  constructor(private readonly askTimeoutMs = getAskTimeoutMs()) {}

  recordIncomingMessage(from: SessionInfo, message: Message, receivedAt = Date.now()): IntercomContext {
    this.pruneExpired(receivedAt);
    const context = { from, message, receivedAt };
    this.recentMessages.set(message.id, context);
    while (this.recentMessages.size > 1024) {
      const oldest = this.recentMessages.keys().next().value!;
      this.recentMessages.delete(oldest);
      this.pendingAsks.delete(oldest);
    }
    if (message.expectsReply) {
      this.pendingAsks.set(message.id, context);
    }
    return context;
  }

  queueTurnContext(context: IntercomContext): void {
    this.pendingTurnContexts.push(context);
  }

  beginTurn(now = Date.now()): void {
    this.pruneExpired(now);
    // A bare reply is safe only for one message attached to this turn.
    // Parallel arrivals require the exact reply hints, never global-latest guessing.
    const delivered = this.pendingTurnContexts.splice(0);
    this.currentTurnContext = delivered.length === 1 ? delivered[0]! : null;
    this.ambiguousTurn = delivered.length > 1;
  }

  endTurn(): void {
    this.currentTurnContext = null;
    this.ambiguousTurn = false;
  }

  reset(): void {
    this.pendingAsks.clear();
    this.recentMessages.clear();
    this.ambiguousTurn = false;
    this.pendingTurnContexts.length = 0;
    this.currentTurnContext = null;
  }

  resolveReplyTarget(options: { to?: string; replyTo?: string }, now = Date.now()): IntercomContext {
    this.pruneExpired(now);

    if (options.replyTo) {
      const target = this.recentMessages.get(options.replyTo);
      if (!target) {
        throw new Error(`No recent inbound message with ID "${options.replyTo}"`);
      }
      if (options.to && !matchesPendingSender(target, options.to)) {
        throw new Error(`Message "${options.replyTo}" is not from "${options.to}"`);
      }
      return target;
    }

    const pending = Array.from(this.pendingAsks.values());
    if (options.to) {
      const matches = [...this.recentMessages.values()].filter(c => matchesPendingSender(c, options.to!));
      if (this.currentTurnContext && matchesPendingSender(this.currentTurnContext, options.to)) return this.currentTurnContext;
      // Preserve precise pending-ask selection when there is one; otherwise never guess the latest.
      if (pending.some(c => matchesPendingSender(c, options.to!))) return resolvePendingSender(pending, options.to);
      if (matches.length === 1) return matches[0]!;
      if (matches.length > 1) throw new Error("Multiple recent messages — specify `replyTo`");
      throw new Error(`No recent inbound message from "${options.to}"`);
    }

    if (this.ambiguousTurn) throw new Error("Multiple inbound messages — specify `replyTo`");
    if (this.currentTurnContext) {
      return this.currentTurnContext;
    }

    if (pending.length === 1) {
      return pending[0]!;
    }
    if (pending.length === 0) {
      throw new Error("No active intercom context to reply to: no ask is waiting on this session. Use `send` for a new message.");
    }

    throw new Error("Multiple pending asks — specify `to`. Run `pending` to list them.");
  }

  findUniquePendingAskFrom(to: string, now = Date.now()): IntercomContext | null {
    const candidates = Array.from(this.pendingAsks.values()).filter((context) => {
      if (now - context.receivedAt > this.askTimeoutMs) {
        return false;
      }
      return context.from.id === to || context.from.name?.toLowerCase() === to.toLowerCase();
    });
    return candidates.length === 1 ? candidates[0]! : null;
  }

  findActiveReplyTargetMismatch(to: string, now = Date.now()): IntercomContext | null {
    this.pruneExpired(now);
    if (!this.currentTurnContext?.message.expectsReply) {
      return null;
    }
    return this.currentTurnContext.from.id === to ? null : this.currentTurnContext;
  }

  markReplied(replyTo: string): void {
    this.dismissPendingAsk(replyTo);
  }

  dismissPendingAsk(replyTo: string): void {
    this.pendingAsks.delete(replyTo);
    for (let index = this.pendingTurnContexts.length - 1; index >= 0; index -= 1) {
      if (this.pendingTurnContexts[index]?.message.id === replyTo) {
        this.pendingTurnContexts.splice(index, 1);
      }
    }
    if (this.currentTurnContext?.message.id === replyTo) {
      this.currentTurnContext = null;
    }
  }

  listPending(now = Date.now()): IntercomContext[] {
    this.pruneExpired(now);
    return Array.from(this.pendingAsks.values()).sort((a, b) => a.receivedAt - b.receivedAt);
  }

  private pruneExpired(now: number): void {
    for (const [id, context] of this.recentMessages) {
      if (now - context.receivedAt > 60 * 60 * 1000) this.recentMessages.delete(id);
    }
    for (const [messageId, context] of this.pendingAsks) {
      if (now - context.receivedAt > 60 * 60 * 1000) {
        this.dismissPendingAsk(messageId);
      }
    }
  }
}
