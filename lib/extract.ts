import type {
  Extraction,
  ExtractedFact,
  ExtractedRule,
  RuleOp,
  Supersession,
} from './types';

const RULE_OPS: RuleOp[] = [
  '>=',
  '>',
  '<=',
  '<',
  '==',
  '!=',
  'in',
  'not_in',
  'ratio_gte',
  'exists',
  'count_lte',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) {
    try {
      return JSON.stringify(value);
    } catch {
      return '';
    }
  }
  return '';
}

function asBool(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === 'true' || v === 'yes' || v === '1') return true;
    if (v === 'false' || v === 'no' || v === '0') return false;
  }
  if (typeof value === 'number') return value !== 0;
  return fallback;
}

function canonicalId(value: unknown, knownIds: string[]): string | null {
  const id = asString(value);
  if (!id) return null;
  const exact = knownIds.find((k) => k === id);
  if (exact) return exact;
  const lower = id.toLowerCase();
  return knownIds.find((k) => k.toLowerCase() === lower) ?? null;
}

function asOp(value: unknown): RuleOp | null {
  const op = asString(value);
  return RULE_OPS.includes(op as RuleOp) ? (op as RuleOp) : null;
}

/**
 * Coerce the model's extraction JSON into the exact internal shape.
 * Returns null when the payload is unusable (not an object, no rules, or
 * missing arrays), which triggers the direct-decision fallback.
 */
export function coerceExtraction(
  raw: unknown,
  knownIds: string[],
): { extraction: Extraction; issues: string[] } | null {
  if (!isRecord(raw)) return null;
  if (!Array.isArray(raw.rules)) return null;

  // Empty lists are often omitted by the model; only `rules` is essential.
  const rawFacts = Array.isArray(raw.facts) ? raw.facts : [];
  const rawSupersessions = Array.isArray(raw.supersessions) ? raw.supersessions : [];
  const rawIgnored = Array.isArray(raw.ignored) ? raw.ignored : [];

  const issues: string[] = [];
  const rules: ExtractedRule[] = [];
  const ruleIds = new Set<string>();

  raw.rules.forEach((item, i) => {
    if (!isRecord(item)) {
      issues.push(`rule ${i + 1} is not an object`);
      return;
    }
    const docId = canonicalId(item.docId, knownIds);
    if (!docId) {
      issues.push(`rule ${i + 1} references an unknown docId`);
      return;
    }
    const field = asString(item.field);
    const op = asOp(item.op);
    if (!field || !op) {
      issues.push(`rule ${i + 1} has an invalid field or op`);
      return;
    }

    let id = asString(item.id) || `R${i + 1}`;
    if (ruleIds.has(id)) {
      let n = 2;
      while (ruleIds.has(`${id}_${n}`)) n += 1;
      id = `${id}_${n}`;
    }
    ruleIds.add(id);

    rules.push({
      id,
      docId,
      field,
      op,
      value: asString(item.value),
      unit: asString(item.unit),
      appliesTo: asString(item.appliesTo) || 'all',
      active: asBool(item.active, true),
      note: asString(item.note),
    });
  });

  const facts: ExtractedFact[] = [];
  const factKeys = new Set<string>();
  rawFacts.forEach((item, i) => {
    if (!isRecord(item)) {
      issues.push(`fact ${i + 1} is not an object`);
      return;
    }
    const docId = canonicalId(item.docId, knownIds);
    if (!docId) {
      issues.push(`fact ${i + 1} references an unknown docId`);
      return;
    }
    const field = asString(item.field);
    if (!field) {
      issues.push(`fact ${i + 1} has no field`);
      return;
    }
    const fact: ExtractedFact = {
      docId,
      subject: asString(item.subject) || 'unknown',
      field,
      value: asString(item.value),
      unit: asString(item.unit),
      official: asBool(item.official, false),
    };
    const key = [
      fact.docId,
      fact.subject.toLowerCase(),
      fact.field.toLowerCase(),
      fact.value,
      fact.unit,
      fact.official,
    ].join('|');
    if (factKeys.has(key)) return;
    factKeys.add(key);
    facts.push(fact);
  });

  const supersessions: Supersession[] = [];
  rawSupersessions.forEach((item, i) => {
    if (!isRecord(item)) {
      issues.push(`supersession ${i + 1} is not an object`);
      return;
    }
    const oldDocId = canonicalId(item.oldDocId, knownIds);
    const newDocId = canonicalId(item.newDocId, knownIds);
    if (!oldDocId || !newDocId || oldDocId === newDocId) {
      issues.push(`supersession ${i + 1} is invalid`);
      return;
    }
    supersessions.push({
      oldDocId,
      newDocId,
      reason: asString(item.reason),
    });
  });

  const ignored: Extraction['ignored'] = [];
  rawIgnored.forEach((item, i) => {
    if (!isRecord(item)) {
      issues.push(`ignored ${i + 1} is not an object`);
      return;
    }
    const docId = canonicalId(item.docId, knownIds);
    if (!docId) {
      issues.push(`ignored ${i + 1} references an unknown docId`);
      return;
    }
    ignored.push({ docId, reason: asString(item.reason) });
  });

  if (!rules.length) {
    issues.push('extraction contains no usable rules');
    return null;
  }

  return {
    extraction: { rules, facts, supersessions, ignored },
    issues,
  };
}
