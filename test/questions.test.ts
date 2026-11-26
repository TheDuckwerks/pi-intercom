import test from "node:test";
import assert from "node:assert/strict";
import { QuestionTracker } from "../question-tracker.ts";
import { ReplyTracker } from "../reply-tracker.ts";

const from = { id: "peer-a", name: "Candy", cwd: "/org/hatchery", pid: 1, model: "fixture", startedAt: 1, lastActivity: 1 };
const message = (id: string, expectsReply = false) => ({ id, timestamp: Date.now(), expectsReply, content: { text: id } });

test("outstanding questions are scoped, exact-correlated, stale without a timer and independently answerable", () => {
  const tracker = new QuestionTracker(100);
  tracker.record({ id: "q1", to: "peer-a", text: "Which interface?", at: 1, state: "awaiting" });
  tracker.record({ id: "q2", to: "peer-a", text: "What version?", at: 2, state: "awaiting" });
  assert.equal(tracker.answer("q1", "other-peer"), undefined);
  assert.equal(tracker.answer("q1", "peer-a", "other-pool"), undefined);
  assert.equal(tracker.list(undefined, 200)[0].stale, true);
  assert.equal(tracker.answer("q2", "peer-a")?.text, "What version?");
  assert.deepEqual(tracker.list().map(q => q.id), ["q1"]);
  assert.equal(tracker.withdraw("q1"), true);
  assert.equal(tracker.list().length, 0);
  assert.equal(tracker.answer("q1", "peer-a")?.state, "withdrawn");
  assert.equal(tracker.list().length, 0, "late answer never reopens a withdrawn question");
});

test("question tracking restores the active branch, failures, withdrawals and answers without resending", () => {
  const tracker = new QuestionTracker(1000);
  const question = (id: string, scope?: string) => ({ type: "custom", customType: "intercom_question", data: { id, to: "peer-a", text: id, at: 1, scope } });
  const entries = [question("a"), question("b"), question("c"), question("d"), question("other", "private"),
    { type: "custom", customType: "intercom_question_answered", data: { id: "a", from: "peer-a" } },
    { type: "custom", customType: "intercom_question_withdrawn", data: { id: "b" } },
    { type: "custom", customType: "intercom_question_failed", data: { id: "c" } }];
  tracker.restore(entries);
  assert.deepEqual(tracker.list().map(q => q.id), ["d"]);
  tracker.restore(entries, "private");
  assert.deepEqual(tracker.list("private").map(q => q.id), ["other"]);
});

test("ordinary sends support exact replies before and after the originating turn, without global-latest guessing", () => {
  const tracker = new ReplyTracker();
  const first = tracker.recordIncomingMessage(from, message("m1"));
  tracker.queueTurnContext(first); tracker.beginTurn();
  assert.equal(tracker.resolveReplyTarget({}).message.id, "m1");
  tracker.endTurn();
  assert.equal(tracker.resolveReplyTarget({ replyTo: "m1" }).message.id, "m1");
  tracker.recordIncomingMessage(from, message("m2"));
  assert.throws(() => tracker.resolveReplyTarget({}), /No active/);
  assert.throws(() => tracker.resolveReplyTarget({ to: "peer-a" }), /Multiple recent/);
  assert.throws(() => tracker.resolveReplyTarget({ to: "other", replyTo: "m1" }), /not from/);
  tracker.markReplied("m1");
  assert.equal(tracker.resolveReplyTarget({ replyTo: "m1" }).message.id, "m1", "conversation followups remain possible after a first answer");
});
