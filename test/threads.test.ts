import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, readFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { ThreadJournal, journalPath, readConversations } from "../broker/thread-journal.ts";
import { ThreadsOverlay } from "../ui/threads.ts";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { Message, SessionInfo } from "../types.ts";

function fixture() {
  const directory = mkdtempSync(join(process.env.PI_CODING_AGENT_DIR!, "threads-test-"));
  const journal = new ThreadJournal(directory);
  const from: SessionInfo = { id: "seat-a", name: "Gator", cwd: "/org/gator", pid: 1, startedAt: 1, lastActivity: 1, model: "test" };
  const to: SessionInfo = { ...from, id: "seat-b", name: "Candy", cwd: "/org/hatchery" };
  return { directory, journal, from, to, cleanup: () => rmSync(directory, { recursive: true, force: true }) };
}
const theme = { fg: (_: string, s: string) => s, bg: (_: string, s: string) => s, bold: (s: string) => s } as any;

test("journal records both sides once, receipts, labels only, pool separation and restart reads", () => {
  const f = fixture();
  try {
    const ask: Message = { id: "ask", timestamp: 1, brokerReceivedAt: 1, expectsReply: true, content: { text: "Question?", attachments: [{ type: "snippet", name: "a.ts", content: "SECRET_PAYLOAD" }] } };
    f.journal.message(undefined, f.from, f.to, ask);
    f.journal.message(undefined, f.from, f.to, ask); // replay does not duplicate the view
    f.journal.status(undefined, "ask", "injected");
    f.journal.status(undefined, "ask", "socket_delivered");
    f.journal.message(undefined, f.to, f.from, { id: "reply", timestamp: 2, brokerReceivedAt: 2, replyTo: "ask", content: { text: "Answer" } });
    f.journal.message("other-pool", f.from, f.to, { ...ask, id: "private", content: { text: "OTHER_POOL" } });
    const fresh = readConversations(undefined, f.directory);
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0].messages.length, 2);
    assert.equal(fresh[0].messages[0].answered, true);
    assert.equal(fresh[0].messages[0].status, "injected");
    assert.deepEqual(fresh[0].messages[0].attachments, ["snippet: a.ts"]);
    const raw = readFileSync(journalPath(undefined, f.directory), "utf8");
    assert.ok(!raw.includes("SECRET_PAYLOAD"));
    assert.ok(!raw.includes("OTHER_POOL"));
    assert.equal(statSync(journalPath(undefined, f.directory)).mode & 0o777, 0o600);
    assert.equal(statSync(join(f.directory, "threads")).mode & 0o777, 0o700);
    appendFileSync(journalPath(undefined, f.directory), '{"torn":');
    assert.equal(readConversations(undefined, f.directory)[0].messages.length, 2);
  } finally { f.cleanup(); }
});

test("rotation retains at most current plus previous bounded files", () => {
  const f = fixture();
  try {
    const journal = new ThreadJournal(f.directory, 2048);
    for (let i = 0; i < 30; i++) journal.message(undefined, f.from, f.to, { id: `m${i}`, timestamp: i, content: { text: "x".repeat(100) } });
    const file = journalPath(undefined, f.directory);
    assert.ok(statSync(file).size <= 2048);
    assert.ok(statSync(file + ".previous").size <= 2048);
    const messages = readConversations(undefined, f.directory)[0].messages;
    assert.ok(messages.length < 30);
    assert.equal(messages.at(-1)?.id, "m29");
  } finally { f.cleanup(); }
});

test("speaker names and body rails use stable distinct theme colors with readable generated-name fallbacks", () => {
  const f = fixture();
  try {
    const a = { ...f.from, name: "subagent-chat-01a16439-a8b7-73eb", cwd: "/org/gator" };
    const b = { ...f.to, name: "subagent-chat-01a15eec-e85b-7025", cwd: "/org/duckwerks-hatchery" };
    for (const [id, from, to] of [["a1", a, b], ["a2", a, b], ["b1", b, a]] as const)
      f.journal.message(undefined, from, to, { id, timestamp: 1, content: { text: `${id} body that wraps across a narrow terminal width` } });
    const colored = {
      fg: (tone: string, s: string) => `\x1b[${tone === "accent" ? 33 : tone === "customMessageLabel" ? 36 : 37}m${s}\x1b[39m`,
      bg: (_: string, s: string) => s,
      bold: (s: string) => `\x1b[1m${s}\x1b[22m`,
    } as any;
    const panel = new ThreadsOverlay(colored, () => readConversations(undefined, f.directory), () => 100, () => {});
    panel.render(80); panel.handleInput("\r");
    const rendered = panel.render(80);
    const raw = rendered.join("\n"), plain = stripTerminalSequences(raw);
    assert.ok(raw.includes("\x1b[33m\x1b[1mgator"));
    assert.ok(raw.includes("\x1b[36m\x1b[1mduckwerks-hatchery"));
    assert.ok(raw.includes("\x1b[33m┃\x1b[39m a1 body"));
    assert.ok(raw.includes("\x1b[33m┃\x1b[39m a2 body"));
    assert.ok(raw.includes("\x1b[36m┃\x1b[39m b1 body"));
    assert.doesNotMatch(plain, /subagent-chat-/);
    for (const width of [40, 80]) assert.ok(panel.render(width).every(line => visibleWidth(line) <= width));
  } finally { f.cleanup(); }
});

test("Page Up/Down align adjacent messages to the top, including a short final message", () => {
  const f = fixture();
  try {
    for (const [id, text] of [["m0", `FIRST ${"long text ".repeat(60)}`], ["m1", "SECOND short"], ["m2", "THIRD short"]])
      f.journal.message(undefined, f.from, f.to, { id, timestamp: 1, content: { text } });
    const panel = new ThreadsOverlay(theme, () => readConversations(undefined, f.directory), () => 24, () => {});
    const render = (width = 60) => panel.render(width).map(stripTerminalSequences);
    render(); panel.handleInput("\r"); render(); panel.handleInput("\x1b[H");
    assert.match(render()[3], /FIRST/);
    panel.handleInput("\x1b[6~");
    assert.match(render()[3], /SECOND short/);
    panel.handleInput("\x1b[6~");
    const last = render();
    assert.match(last[3], /THIRD short/);
    assert.match(last.join("\n"), /SCROLLED/);
    assert.equal(last.length, 17, 'short final message keeps a full-height pane');
    panel.handleInput("\x1b[5~");
    assert.match(render()[3], /SECOND short/);
    panel.handleInput("\x1b[5~");
    assert.match(render()[3], /FIRST/);
    panel.handleInput("\x1b[5~");
    assert.match(render()[3], /FIRST/);
    render(40); panel.handleInput("\x1b[6~");
    assert.match(render(40)[3], /SECOND short/);
    panel.handleInput("\x1b[6~"); render(40);
    f.journal.message(undefined, f.to, f.from, { id: "m3", timestamp: 2, content: { text: "FOURTH live" } });
    assert.match(render(40)[3], /THIRD short/);
    panel.handleInput("\x1b[6~");
    assert.match(render(40)[3], /FOURTH live/);
    panel.handleInput("\x1b[F");
    assert.match(render(40).join("\n"), /FOURTH live/);
    assert.match(render(80).join("\n"), /LIVE ·/);
  } finally { f.cleanup(); }
});

test("third observer can scroll, follow updates, preserve backscroll and view without Pi calls", () => {
  const f = fixture();
  try {
    for (let i = 0; i < 30; i++) f.journal.message(undefined, f.from, f.to, { id: `m${i}`, timestamp: i, content: { text: `Message ${i}\nbody` } });
    let closed = false;
    const panel = new ThreadsOverlay(theme, () => readConversations(undefined, f.directory), () => 24, () => { closed = true; });
    assert.match(panel.render(80).join("\n"), /Gator ↔ Candy/);
    panel.handleInput("\r");
    assert.match(panel.render(80).join("\n"), /Message 29/);
    assert.match(panel.render(80).join("\n"), /LIVE/);
    panel.handleInput("\x1b[H");
    const scrolled = panel.render(80).join("\n");
    assert.match(scrolled, /Message 0/);
    f.journal.message(undefined, f.to, f.from, { id: "new", timestamp: 100, content: { text: "LIVE UPDATE" } });
    assert.match(panel.render(80).join("\n"), /Message 0/);
    panel.handleInput("\x1b[F");
    assert.match(panel.render(80).join("\n"), /LIVE UPDATE/);
    panel.handleMouse({ type: "wheel", x: 1, y: 1, width: 80, height: 24, wheelDelta: -3 } as any);
    assert.match(panel.render(80).join("\n"), /SCROLLED/);
    panel.handleInput("\x1b"); panel.handleInput("\x1b");
    assert.equal(closed, true);
    // No ExtensionAPI or AgentSession is supplied to the observer: no inference/context write seam exists.
  } finally { f.cleanup(); }
});
