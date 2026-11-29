import { z } from "zod";
import type { CausalAssessment, Claim, TriangulationRow } from "./claims";
import type { Certainty, Finding, Intent, KeyFigure, Periods } from "./findings";

const CitedItem = z.object({ text: z.string(), evidence_ids: z.array(z.string()).default([]) });

/** Lo que el LLM puede devolver: prosa y citas; las cifras se filtran después. */
export const LlmDraftSchema = z.object({
  answer: z.string().default(""),
  finding_ids: z.array(z.string()).default([]),
  hypotheses: z.array(CitedItem).default([]),
  insufficient: z.array(CitedItem).default([]),
  caveats: z.array(z.string()).default([]),
  security_flags: z.array(z.string()).default([]),
});

export type LlmDraft = z.infer<typeof LlmDraftSchema>;
export type CitedText = z.infer<typeof CitedItem>;

export interface DroppedSentence {
  text: string;
  reason: string;
}

/** Respuesta final: conclusión y hallazgos del código + síntesis del LLM verificada. */
export interface AnswerDraft {
  answer_type: Intent;
  conclusion: string;
  key_figures: KeyFigure[];
  certainty: Certainty | null;
  periods: Periods | null;
  answer: string;
  finding_ids: string[];
  findings: Finding[];
  claims: Claim[];
  causal: CausalAssessment | null;
  triangulation: TriangulationRow[];
  hypotheses: CitedText[];
  insufficient: CitedText[];
  caveats: string[];
  security_flags: string[];
  dropped: DroppedSentence[];
}
