// Operational question state, separate from the read-only operator journal.
export interface Question {
  id: string;
  to: string;
  text: string;
  at: number;
  scope?: string;
  state: "awaiting" | "answered" | "withdrawn";
  delivery?: "unconfirmed" | "confirmed";
}
export class QuestionTracker {
  private questions = new Map<string, Question>();
  constructor(private staleAfterMs: number) {}
  reset(): void { this.questions.clear(); }
  record(question: Question): void {
    this.questions.set(question.id, { ...question });
    while (this.questions.size > 1024) this.questions.delete(this.questions.keys().next().value!);
  }
  forget(id: string): void { this.questions.delete(id); }
  confirm(id: string, scope?: string): void {
    const question = this.get(id, scope);
    if (question) question.delivery = "confirmed";
  }
  get(id: string, scope?: string): Question | undefined {
    const question = this.questions.get(id);
    return question?.scope === scope ? question : undefined;
  }
  answer(id: string | undefined, from: string, scope?: string): Question | undefined {
    const question = id ? this.get(id, scope) : undefined;
    if (!question || question.to !== from) return undefined;
    const original = { ...question };
    if (question.state === "awaiting") question.state = "answered";
    return original;
  }
  withdraw(id: string, scope?: string): boolean {
    const question = this.get(id, scope);
    if (!question || question.state !== "awaiting") return false;
    question.state = "withdrawn";
    return true;
  }
  list(scope?: string, now = Date.now()): Array<Question & { stale: boolean }> {
    return [...this.questions.values()].filter(q => q.scope === scope && q.state === "awaiting")
      .map(q => ({ ...q, stale: now - q.at > this.staleAfterMs }));
  }
  restore(entries: readonly any[], scope?: string): void {
    this.reset();
    for (const entry of entries) {
      if (entry.type !== "custom") continue;
      const data = entry.data;
      if (!data || data.scope !== scope) continue;
      if (entry.customType === "intercom_question" && typeof data.id === "string" && typeof data.to === "string"
        && typeof data.text === "string" && Number.isFinite(data.at)) {
        this.record({ id: data.id, to: data.to, text: data.text, at: data.at, scope, state: "awaiting" });
      } else if (entry.customType === "intercom_question_confirmed") {
        this.confirm(data.id, scope);
      } else if (entry.customType === "intercom_question_answered") {
        this.answer(data.id, data.from, scope);
      } else if (entry.customType === "intercom_question_withdrawn") {
        this.withdraw(data.id, scope);
      } else if (entry.customType === "intercom_question_failed") {
        this.forget(data.id);
      }
    }
  }
}
