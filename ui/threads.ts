import { Text, matchesKey, stripTerminalSequences, truncateToWidth, visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { statSync } from "node:fs";
import { journalPath, readConversations, type Conversation, type Participant } from "../broker/thread-journal.ts";

const clean = (text: string) => stripTerminalSequences(text).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
const label = (p: Participant) => {
  const name = p.name && !/^subagent-chat-[\da-f-]+$/i.test(p.name)
    ? p.name : p.cwd?.split(/[\\/]/).filter(Boolean).at(-1);
  return clean(name || p.id.slice(0, 8)).replace(/\n/g, " ");
};
const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
export function conversationTitle(thread: Conversation): string { return thread.participants.map(label).join(" ↔ "); }

// Pure UI state: observing this component never calls Pi or mutates a session.
export class ThreadsOverlay {
  private selected = 0;
  private threadKey?: string;
  private offset = 0;
  private maxOffset = 0;
  private tailOffset = 0;
  private messageStarts: number[] = [];
  private follow = true;
  private room = 12;
  private threads: Conversation[] = [];
  private error?: string;
  constructor(private theme: Theme, private read: () => Conversation[], private rows: () => number, private done: () => void) {}
  invalidate() {}
  refresh(): void {
    try { this.threads = this.read(); this.error = undefined; }
    catch (error) { this.error = clean(String(error)); }
    this.selected = Math.max(0, Math.min(this.selected, this.threads.length - 1));
  }
  private move(delta: number): void {
    if (!this.threadKey) this.selected = Math.max(0, Math.min(this.threads.length - 1, this.selected + delta));
    else { this.offset = Math.max(0, Math.min(this.maxOffset, this.offset + delta)); this.follow = this.offset === this.tailOffset; }
  }
  private jumpMessage(direction: -1 | 1): void {
    if (!this.threadKey) { this.move(direction * this.room); return; }
    const target = direction === 1
      ? this.messageStarts.find(start => start > this.offset)
      : this.messageStarts.findLast(start => start < this.offset);
    if (target !== undefined) { this.offset = target; this.follow = false; }
  }
  handleInput(data: string): void {
    if (matchesKey(data, "escape")) { if (this.threadKey) { this.threadKey = undefined; this.follow = true; } else this.done(); }
    else if (matchesKey(data, "enter") && !this.threadKey && this.threads[this.selected]) { this.threadKey = this.threads[this.selected].key; this.follow = true; }
    else if (matchesKey(data, "up")) this.move(-1);
    else if (matchesKey(data, "down")) this.move(1);
    else if (matchesKey(data, "pageUp")) this.jumpMessage(-1);
    else if (matchesKey(data, "pageDown")) this.jumpMessage(1);
    else if (matchesKey(data, "home")) { this.offset = 0; this.follow = false; if (!this.threadKey) this.selected = 0; }
    else if (matchesKey(data, "end")) { this.offset = this.tailOffset; this.follow = true; if (!this.threadKey) this.selected = Math.max(0, this.threads.length - 1); }
  }
  handleMouse(event: TuiMouseEvent) {
    if (event.type !== "wheel" || event.x < 0 || event.x >= event.width || event.y < 0 || event.y >= event.height) return;
    this.move(event.wheelDelta ?? 0);
    return { handled: true, render: true };
  }
  render(width: number): string[] {
    this.refresh();
    const columns = Math.max(4, width), inner = Math.max(1, columns - 4);
    this.room = Math.max(1, Math.floor(this.rows() * 0.75) - 5);
    const current = this.threadKey ? this.threads.find(t => t.key === this.threadKey) : undefined;
    // Stable per pair, not alternating per message: consecutive sends retain their speaker color.
    const firstId = current?.participants.map(p => p.id).sort()[0];
    const speakerTone = (p: Participant) => p.id === firstId ? "accent" as const : "customMessageLabel" as const;
    const speaker = (p: Participant) => this.theme.fg(speakerTone(p), this.theme.bold(label(p)));
    const heading = current ? current.participants.map(speaker).join(" ↔ ") : "Intercom · Conversations";
    let body: string[];
    let messageOffset = 0;
    this.messageStarts = [];
    if (this.error) body = [`History unavailable: ${this.error}`];
    else if (this.threadKey && !current) body = ["This conversation has left the rolling history. Esc: threads"];
    else if (current) body = current.messages.flatMap(message => {
      const state = message.expectsReply ? (message.answered ? " · answered" : " · reply not observed") : "";
      const rail = this.theme.fg(speakerTone(message.from), "┃");
      const line = (text: string) => `${rail} ${text}`;
      this.messageStarts.push(messageOffset);
      const lines = [
        line(`${speaker(message.from)} → ${label(message.to)}  ${this.theme.fg("dim", `${clock(message.at)} · ${message.status}${state}`)}`),
        ...new Text(clean(message.text), 0, 0).render(Math.max(1, inner - 2)).map(line),
        ...message.attachments.map(a => line(`[attachment label only: ${clean(a)}]`)), "",
      ];
      messageOffset += lines.length;
      return lines;
    });
    else body = this.threads.length ? this.threads.map((t, index) => `${index === this.selected ? "›" : " "} ${clock(t.latest)}  ${conversationTitle(t)} · ${t.messages.length} messages`) : ["No recorded conversations in this pool yet."];
    this.tailOffset = Math.max(0, body.length - this.room);
    // Allow even a short final message to sit at the top when explicitly jumped to.
    this.maxOffset = Math.max(this.tailOffset, this.messageStarts.at(-1) ?? 0);
    if (this.threadKey) this.offset = this.follow ? this.tailOffset : Math.min(this.offset, this.maxOffset);
    else this.offset = Math.max(0, Math.min(this.selected - Math.floor(this.room / 2), this.maxOffset));
    const visible = body.slice(this.offset, this.offset + this.room);
    if (this.threadKey) while (visible.length < this.room) visible.push("");
    const frame = (text: string, tone: "accent" | "text" | "dim" = "text", edge = "│") => {
      const value = truncateToWidth(text, inner, "");
      return this.theme.bg("toolPendingBg", this.theme.fg(tone, `│ ${value}${" ".repeat(Math.max(0, inner - visibleWidth(value)))} ${edge}`));
    };
    const border = (top: boolean) => this.theme.fg("dim", `${top ? "╭" : "╰"}${"─".repeat(columns - 2)}${top ? "╮" : "╯"}`);
    const thumbSize = Math.max(1, Math.floor(this.room * this.room / Math.max(this.room, body.length)));
    const thumbStart = this.maxOffset ? Math.round(this.offset / this.maxOffset * (this.room - thumbSize)) : 0;
    return [border(true), frame(heading, "accent"),
      ...visible.map((line, index) => frame(line, "text", this.maxOffset ? (index >= thumbStart && index < thumbStart + thumbSize ? "█" : "░") : "│")),
      frame(current ? `${this.follow ? "LIVE" : "SCROLLED"} · PgUp/PgDn: messages · ↑↓/wheel: lines · End: live · Esc: threads` : "↑↓: select · Enter: open · Esc: close · read-only", "dim"), border(false)];
  }
}

export function conversationReader(scope: () => string | undefined): () => Conversation[] {
  let signature = "", cached: Conversation[] = [];
  return () => {
    const currentScope = scope();
    const file = journalPath(currentScope);
    const next = JSON.stringify([currentScope, ...[file + ".previous", file].map(p => {
      try { const s = statSync(p); return [s.ino, s.size, s.mtimeMs]; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
    })]);
    if (next !== signature) { cached = readConversations(currentScope); signature = next; }
    return cached;
  };
}
