import type { Decision, IgnoredDoc, ModelVerdict, Prepass } from './types';

const VALID_DECISIONS: Decision[] = ['eligible', 'ineligible', 'insufficient_info'];

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim())
    .filter(Boolean);
}

function asIgnored(value: unknown): IgnoredDoc[] {
  if (!Array.isArray(value)) return [];
  const out: IgnoredDoc[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== 'string' || !rec.id) continue;
    out.push({
      id: rec.id,
      reason: typeof rec.reason === 'string' ? rec.reason : '',
    });
  }
  return out;
}

/** Coerce arbitrary model output into a ModelVerdict, or null if unusable. */
export function coerceVerdict(raw: unknown): ModelVerdict | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const decision = String(rec.decision ?? '').trim().toLowerCase();
  if (!VALID_DECISIONS.includes(decision as Decision)) return null;
  return {
    decision: decision as Decision,
    evidence: asStringArray(rec.evidence),
    ignored: asIgnored(rec.ignored),
    chain: asStringArray(rec.chain),
  };
}

/**
 * Drop unknown IDs, dedupe, cap at 5, and map case-insensitive model output
 * back to the canonical document IDs. Returns null if nothing valid remains.
 */
export function cleanEvidence(evidence: string[], knownIds: string[]): string[] | null {
  const known = new Set(knownIds);
  const lower = new Map<string, string>();
  for (const id of knownIds) {
    const key = id.toLowerCase();
    if (!lower.has(key)) lower.set(key, id);
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of evidence) {
    const id = raw.trim();
    if (!id) continue;
    const resolved = known.has(id) ? id : lower.get(id.toLowerCase());
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);
    out.push(resolved);
    if (out.length === 5) break;
  }
  return out.length ? out : null;
}

/**
 * Post-check: unless nothing valid remains, drop evidence the pre-pass
 * flagged as draft, superseded or chat (the model should never cite these).
 */
export function dropUntrustedEvidence(evidence: string[], prepass: Prepass): string[] {
  const untrusted = new Set(prepass.excludedIds);
  const trusted = evidence.filter((id) => !untrusted.has(id));
  return trusted.length ? trusted : evidence;
}

/** Validate and clean a verdict; returns null when it cannot be salvaged. */
export function validate(verdict: ModelVerdict, knownIds: string[], prepass: Prepass): ModelVerdict | null {
  const evidence = cleanEvidence(verdict.evidence, knownIds);
  if (!evidence) return null;

  const finalEvidence = dropUntrustedEvidence(evidence, prepass);
  if (
    finalEvidence.length < 1 ||
    finalEvidence.length > 5 ||
    new Set(finalEvidence).size !== finalEvidence.length ||
    !finalEvidence.every((id) => knownIds.includes(id))
  ) {
    return null;
  }

  return { ...verdict, evidence: finalEvidence };
}

/** Score for a submitted answer vs the expected one (0 when invalid). */
export function score(
  expected: { decision: Decision; evidence: string[] },
  submitted: { decision: Decision; evidence: string[] },
): { valid: boolean; points: number; matching: number; submittedCount: number; expectedCount: number } {
  const validDecision = VALID_DECISIONS.includes(submitted.decision);
  const validEvidence =
    submitted.evidence.length >= 1 &&
    submitted.evidence.length <= 5 &&
    new Set(submitted.evidence).size === submitted.evidence.length;
  const valid = validDecision && validEvidence;
  if (!valid) return { valid: false, points: 0, matching: 0, submittedCount: submitted.evidence.length, expectedCount: expected.evidence.length };

  const expectedSet = new Set(expected.evidence);
  const matching = submitted.evidence.filter((id) => expectedSet.has(id)).length;
  const points = Math.round(
    (40 + (120 * matching) / (submitted.evidence.length + expected.evidence.length)) * 100,
  ) / 100;
  return { valid: true, points, matching, submittedCount: submitted.evidence.length, expectedCount: expected.evidence.length };
}
