import type { Decision } from './types';

export interface ScoreResult {
  valid: boolean;
  points: number;
  matching: number;
  submittedDecision: Decision;
  submittedEvidence: string[];
  expectedDecision: Decision;
  expectedEvidence: string[];
}

/**
 * Scoring: correct decision = 40 pts. Evidence =
 * 120 * matching / (submitted + expected). Invalid response = 0.
 */
export function scoreDecision(
  expected: { decision: Decision; evidence: string[] },
  submitted: { decision: Decision; evidence: string[] },
): ScoreResult {
  const validDecisions: Decision[] = ['eligible', 'ineligible', 'insufficient_info'];
  const valid =
    validDecisions.includes(submitted.decision) &&
    submitted.evidence.length >= 1 &&
    submitted.evidence.length <= 5 &&
    new Set(submitted.evidence).size === submitted.evidence.length;

  if (!valid) {
    return {
      valid: false,
      points: 0,
      matching: 0,
      submittedDecision: submitted.decision,
      submittedEvidence: submitted.evidence,
      expectedDecision: expected.decision,
      expectedEvidence: expected.evidence,
    };
  }

  const expectedSet = new Set(expected.evidence);
  const matching = submitted.evidence.filter((id) => expectedSet.has(id)).length;
  const points =
    Math.round((40 + (120 * matching) / (submitted.evidence.length + expected.evidence.length)) * 100) / 100;

  return {
    valid: true,
    points,
    matching,
    submittedDecision: submitted.decision,
    submittedEvidence: submitted.evidence,
    expectedDecision: expected.decision,
    expectedEvidence: expected.evidence,
  };
}
