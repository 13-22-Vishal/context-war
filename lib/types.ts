export type Decision = 'eligible' | 'ineligible' | 'insufficient_info';

/** The only shape the strict API route may return. */
export interface StrictResponse {
  case_id?: string;
  decision: Decision;
  evidence: string[];
}

/** A document exactly as it arrives in the request, before normalization. */
export interface RawDoc {
  id?: unknown;
  docId?: unknown;
  doc_id?: unknown;
  text?: unknown;
  content?: unknown;
  body?: unknown;
  message?: unknown;
  [extra: string]: unknown;
}

export interface RawCase {
  caseId?: unknown;
  case_id?: unknown;
  id?: unknown;
  question?: unknown;
  documents?: unknown;
  [extra: string]: unknown;
}

/** Normalized document; `extras` preserves every unrecognized field. */
export interface Doc {
  id: string;
  text: string;
  extras: Record<string, unknown>;
}

export interface NormalizedCase {
  caseId: string;
  question: string;
  docs: Doc[];
  issues: string[];
}

export type DocKind = 'policy' | 'student_record' | 'correction' | 'chat' | 'other';

export interface PrepassTag {
  id: string;
  kind: DocKind;
  /** Explicitly marked draft / rumour / unverified, or superseded by a final version. */
  draft?: boolean;
  supersededBy?: string;
  replaces?: string;
  note: string;
}

export interface Prepass {
  tags: PrepassTag[];
  /** IDs the pre-pass believes are untrustworthy (draft, superseded, chat). */
  excludedIds: string[];
}

export interface IgnoredDoc {
  id: string;
  reason: string;
}

/** What we ask the model to return. */
export interface ModelVerdict {
  decision: Decision;
  evidence: string[];
  ignored: IgnoredDoc[];
  chain: string[];
}

export type RuleOp =
  | '>='
  | '>'
  | '<='
  | '<'
  | '=='
  | '!='
  | 'in'
  | 'not_in'
  | 'ratio_gte'
  | 'exists'
  | 'count_lte';

/** A policy condition extracted by the model. */
export interface ExtractedRule {
  id: string;
  docId: string;
  field: string;
  op: RuleOp;
  value: string;
  unit: string;
  appliesTo: string;
  active: boolean;
  note: string;
}

/** A student/offer fact extracted by the model. */
export interface ExtractedFact {
  docId: string;
  subject: string;
  field: string;
  value: string;
  unit: string;
  official: boolean;
}

export interface Supersession {
  oldDocId: string;
  newDocId: string;
  reason: string;
}

export interface ExtractionIgnored {
  docId: string;
  reason: string;
}

export interface Extraction {
  rules: ExtractedRule[];
  facts: ExtractedFact[];
  supersessions: Supersession[];
  ignored: ExtractionIgnored[];
}

export type RuleStatus = 'pass' | 'violated' | 'missing' | 'conflict';

export interface RuleResult {
  rule: ExtractedRule;
  status: RuleStatus;
  /** The decisive fact for pass/violated, when there is one. */
  fact?: ExtractedFact;
  /** All facts considered for this rule. */
  facts: ExtractedFact[];
  conflictFacts?: ExtractedFact[];
  conflictRules?: ExtractedRule[];
  message: string;
}

export interface EvaluationResult {
  strict: StrictResponse;
  ruleResults: RuleResult[];
  factConflicts: { subject: string; field: string; facts: ExtractedFact[] }[];
  ruleConflicts: { field: string; rules: ExtractedRule[] }[];
  dropped: { docId: string; reason: string }[];
  reason: string;
}

export interface AgentRun {
  verdict: ModelVerdict | null;
  prepass: Prepass;
  attempts: number;
  usedFallback: boolean;
  usedDirectFallback: boolean;
  extraction: Extraction | null;
  evaluation: EvaluationResult | null;
  warnings: string[];
}

export interface PipelineResult {
  strict: StrictResponse;
  run: AgentRun;
  normalization: NormalizedCase;
}

export interface SampleCase {
  id: string;
  name: string;
  blurb: string;
  case: {
    caseId: string;
    question: string;
    documents: { id: string; text: string }[];
  };
  expected: { decision: Decision; evidence: string[] };
}
