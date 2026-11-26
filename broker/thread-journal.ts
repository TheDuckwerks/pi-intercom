// Duckwerks operator history. This is a view, never a delivery queue or model input.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { getIntercomDirPath } from "./paths.ts";
import type { Message, SessionInfo } from "../types.ts";

export const JOURNAL_BYTES = 10 * 1024 * 1024;
export type Participant = Pick<SessionInfo, "id" | "name" | "cwd">;
export type ThreadEvent =
  | { kind: "message"; id: string; at: number; from: Participant; to: Participant; text: string; attachments: string[]; replyTo?: string; expectsReply?: boolean }
  | { kind: "status"; id: string; at: number; status: string; detail?: string };
export interface ThreadMessage extends Extract<ThreadEvent, {kind: "message"}> { status: string; answered: boolean }
export interface Conversation { key: string; participants: Participant[]; messages: ThreadMessage[]; latest: number }

export function journalPath(scope: string | undefined, directory = getIntercomDirPath()): string {
  // Hash the exact scope, not an alias or user-controlled path component.
  const key = createHash("sha256").update(JSON.stringify(scope ?? null)).digest("hex");
  return join(directory, "threads", `${key}.jsonl`);
}
export class ThreadJournal {
  constructor(private directory = getIntercomDirPath(), private limit = JOURNAL_BYTES) {}
  private append(scope: string | undefined, event: ThreadEvent): void {
    const file = journalPath(scope, this.directory);
    const directory = join(this.directory, "threads");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    const line = JSON.stringify(event) + "\n";
    if (Buffer.byteLength(line) > this.limit) throw new Error("Thread journal event exceeds rotation limit");
    if (existsSync(file) && statSync(file).size + Buffer.byteLength(line) > this.limit) {
      if (existsSync(file + ".previous")) unlinkSync(file + ".previous");
      renameSync(file, file + ".previous");
    }
    appendFileSync(file, line, { mode: 0o600 });
    chmodSync(file, 0o600);
  }
  message(scope: string | undefined, from: SessionInfo, to: SessionInfo, message: Message): void {
    const identity = (p: SessionInfo): Participant => ({ id: p.id, name: p.name, cwd: p.cwd });
    // A pathological payload must not defeat bounded retention. Full content remains in Pi history.
    const maxText = Math.max(64, Math.min(512 * 1024, Math.floor(this.limit / 8)));
    const raw = Buffer.from(message.content.text);
    const text = raw.length <= maxText ? message.content.text : raw.subarray(0, maxText).toString("utf8") + "\n[Journal preview truncated; full message in participant history]";
    this.append(scope, { kind: "message", id: message.id, at: message.brokerReceivedAt ?? Date.now(),
      from: identity(from), to: identity(to), text,
      attachments: (message.content.attachments ?? []).slice(0, 100).map(a => `${a.type}: ${a.name.slice(0, 256)}`),
      replyTo: message.replyTo, expectsReply: message.expectsReply });
  }
  status(scope: string | undefined, id: string, status: string, detail?: string): void {
    this.append(scope, { kind: "status", id, status, at: Date.now(), detail: detail?.slice(0, 1024) });
  }
}

export function readConversations(scope: string | undefined, directory = getIntercomDirPath()): Conversation[] {
  const file = journalPath(scope, directory);
  const messages = new Map<string, ThreadMessage>();
  for (const source of [file + ".previous", file]) {
    if (!existsSync(source)) continue;
    // A foreign/oversized file is an error, not an excuse to load unbounded history.
    if (statSync(source).size > JOURNAL_BYTES) throw new Error("Thread journal exceeds its size limit");
    for (const line of readFileSync(source, "utf8").split("\n")) {
      if (!line) continue;
      let e: ThreadEvent;
      try { e = JSON.parse(line); } catch { continue; } // torn final append is recoverable
      if (!e || typeof e.id !== "string") continue;
      if (e.kind === "message" && e.from?.id && e.to?.id && typeof e.text === "string") {
        if (!messages.has(e.id)) messages.set(e.id, { ...e, status: "accepted", answered: false });
      } else if (e.kind === "status") {
        const message = messages.get(e.id);
        if (message) {
          // Socket proof is weaker than a receiver's injection receipt, even if logged later.
          if (!(message.status === "injected" && ["socket_delivered", "receiver_received", "acknowledged", "unknown"].includes(e.status))) message.status = e.status;
        }
      }
    }
  }
  for (const message of messages.values()) {
    const original = message.replyTo ? messages.get(message.replyTo) : undefined;
    if (original && original.from.id === message.to.id && original.to.id === message.from.id) original.answered = true;
  }
  const threads = new Map<string, Conversation>();
  for (const message of messages.values()) {
    const key = JSON.stringify([message.from.id, message.to.id].sort());
    let thread = threads.get(key);
    if (!thread) { thread = { key, participants: [message.from, message.to], messages: [], latest: 0 }; threads.set(key, thread); }
    thread.messages.push(message);
    thread.latest = Math.max(thread.latest, message.at);
  }
  return [...threads.values()].sort((a, b) => b.latest - a.latest);
}
