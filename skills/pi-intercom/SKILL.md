---
name: pi-intercom
description: >-
  Coordinate with existing Duckwerks Pi peer sessions using the intercom tool:
  discover peers, send findings, ask a question or reply to one. Use for seat-to-seat
  communication. Saved child jobs use the separate subagent tools and skill;
  this skill does not authorize delegation or new sessions.
---

# Peer coordination

Use `intercom`, the sole daily peer-messaging interface. Remote Pi's `agent_send`, `list_peers` and agent-network skill are retired from the daily loadout.

## Discover, then address exactly

```typescript
intercom({ action: "list" })
intercom({ action: "send", to: "EXACT_SESSION_ID", message: "The shared interface changed; check the new signature before your next edit." })
```

Use a clear existing name or exact session ID; select by ID when names collide. `/alias NAME` names the current session. Messaging capability is not permission to delegate, open panes or start agents. Existing seat authority and user approval still apply.

## Updates, questions and answers

- `send`: informational update. Returns a delivery receipt; no answer is expected or tracked. Do not answer just to acknowledge unless useful.
- `ask`: send a question, track the expected answer and return a receipt/message ID immediately. It does not hold a tool call or turn open for the answer. Multiple independent questions and questions in both directions are allowed.
- `reply`: respond to either a send or an ask, using its exact `replyTo` hint. Only a reply explicitly linked to a tracked question resolves that expectation. A plain send never implicitly answers an ask.

```typescript
intercom({ action: "ask", to: "EXACT_SESSION_ID", message: "Does this interface belong to your project, or should config own it?" })
// Returns a receipt now, not the peer's eventual answer.
intercom({ action: "reply", replyTo: "EXACT_INBOUND_MESSAGE_ID", message: "Config owns the launcher; Hatchery owns the model implementation." })
intercom({ action: "pending" })
```

After asking, continue useful independent work or explain what is waiting and end the turn. Do not poll, launch a shell waiter or fabricate an answer. The exact-correlated answer arrives as a normal incoming message, with the original question attached; it wakes an idle interactive seat or steers a busy one. If a question needs Geoff, present it and reply only after he answers. An asynchronous question is not a reason to hold his conversation open.

`pending` shows questions needing your answer and questions you are awaiting. Questions are marked stale after the configured ask interval (ten minutes by default), without retries, turns or timeout jobs. `cancel` explicitly withdraws your question locally and requests delivery cancellation; an already-injected message may still be processed. A late answer does not reopen a withdrawn question. Active-branch question state restores on session resume/reload without resending.

Use exact message IDs when several incoming messages could be meant. Bare `reply` is only convenient when the current turn has one unambiguous incoming message or there is exactly one outstanding inbound question. Never select a global latest message. If a recent-message link has expired or the broker restarted, report that limitation rather than silently substituting another parent or retrying.

## Delivery is separate

Send, ask and reply share the same recipient delivery policy. Busy interactive peers receive steering at the next safe model boundary, not only after the whole run. This does not abort an in-flight shell command or provider request. Busy non-interactive sessions have an upstream auto-reply contract, not interactive peer behavior. Questions currently require a connected recipient; ordinary sends can use the broker mailbox.

A receipt is not proof of understanding or completion. Queued, socket-delivered and injected are distinct. Uncertain delivery is not failure or permission to resend; inspect state and explain uncertainty. Retrying ambiguous deliveries may duplicate work. Parent links are validated against same-pool reverse participants in the broker's bounded recent routing history (up to one hour), not trusted from text or the operator journal.

## Human visibility and children

`/intercom-threads` is Geoff's read-only, scrollable viewer, including other seats' conversations within the current pool. It makes no model calls and adds nothing to model context. `/intercom` remains the upstream composer. The journal is bounded working history, not the record: decisions belong in owning docs and requested future work in trackers.

Saved children continue to use `subagent_spawn`, `subagent_send`, `subagent_wait` and the subagent skill. This fork does not replace their broker or automatically attach Intercom to children. Phone/SSH and cross-machine coordination remain separately scoped work.
