export class DataContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DataContractError";
  }
}

export class AmbiguousQuery extends Error {
  readonly questions: string[];
  readonly llm?: { provider: string; modelId: string; digest: string | null; fallback: string[] };

  constructor(questions: string[], llm?: AmbiguousQuery["llm"]) {
    super(questions.join(" "));
    this.name = "AmbiguousQuery";
    this.questions = questions;
    this.llm = llm;
  }
}

export class InsufficientEvidence extends Error {
  readonly reasons: string[];

  constructor(reasons: string[]) {
    super(reasons.join(" "));
    this.name = "InsufficientEvidence";
    this.reasons = reasons;
  }
}

export class ValidationError extends Error {
  readonly reasons: string[];

  constructor(reasons: string[]) {
    super(reasons.join(" "));
    this.name = "ValidationError";
    this.reasons = reasons;
  }
}
