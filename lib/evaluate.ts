import type {
  Doc,
  EvaluationResult,
  ExtractedFact,
  ExtractedRule,
  Extraction,
  Prepass,
  RuleResult,
  StrictResponse,
} from './types';

const ALL_TARGETS = new Set(['', 'all', 'any', '*']);

function normText(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function normKey(value: string): string {
  return normText(value).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function isAllTarget(value: string): boolean {
  return ALL_TARGETS.has(normText(value));
}

function parseNumber(value: string): number | null {
  const match = value.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : null;
}

function looksLikeDate(value: string): boolean {
  return /\b\d{4}[-/]\d{1,2}(?:[-/]\d{1,2})?\b/.test(value);
}

function parseDate(value: string): number | null {
  if (!looksLikeDate(value)) return null;
  const ts = Date.parse(value);
  return Number.isFinite(ts) ? ts : null;
}

function valueKey(fact: ExtractedFact): string {
  const date = parseDate(fact.value);
  if (date !== null) return `d:${date}`;
  const n = parseNumber(fact.value);
  if (n !== null) return `n:${n}`;
  return `s:${normText(fact.value)}`;
}

function valuesEqual(a: string, b: string): boolean {
  const da = parseDate(a);
  const db = parseDate(b);
  if (da !== null && db !== null) return da === db;
  const na = parseNumber(a);
  const nb = parseNumber(b);
  if (na !== null && nb !== null) return na === nb;
  return normText(a) === normText(b);
}

function parseList(value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed.map((v) => String(v).trim()).filter(Boolean);
    } catch {
      // Fall through to comma/semicolon splitting.
    }
  }
  return trimmed
    .split(/[,;|]/)
    .map((v) => v.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean);
}

function fieldMatch(ruleField: string, factField: string): 'exact' | 'prefix' | null {
  const rf = normKey(ruleField);
  const ff = normKey(factField);
  if (!rf || !ff) return null;
  if (rf === ff) return 'exact';

  const placeholder = rf.replace(/_(?:n|x)$/, '');
  if (placeholder !== rf && (ff === placeholder || ff.startsWith(`${placeholder}_`))) {
    return 'prefix';
  }
  return ff.startsWith(`${rf}_`) ? 'prefix' : null;
}

function subjectMatches(appliesTo: string, subject: string): boolean {
  if (isAllTarget(appliesTo)) return true;
  const a = normText(appliesTo);
  const s = normText(subject);
  if (!s) return true;
  if (s.includes(a) || a.includes(s)) return true;

  const at = a.split(/[^a-z0-9]+/).filter((t) => t.length > 1);
  const st = new Set(s.split(/[^a-z0-9]+/).filter((t) => t.length > 1));
  return at.some((t) => st.has(t));
}

function appliesOverlap(a: string, b: string): boolean {
  if (isAllTarget(a) || isAllTarget(b)) return true;
  return subjectMatches(a, b) || subjectMatches(b, a);
}

function questionMentions(question: string, subject: string): boolean {
  const q = normText(question);
  const s = normText(subject);
  if (!q || !s || isAllTarget(s) || s === 'unknown') return false;
  const escaped = s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`).test(q);
}

function sortFacts(
  facts: ExtractedFact[],
  docIndex: Map<string, number>,
  factOrder: Map<ExtractedFact, number>,
): ExtractedFact[] {
  return [...facts].sort((a, b) => {
    const da = docIndex.get(a.docId) ?? Number.MAX_SAFE_INTEGER;
    const db = docIndex.get(b.docId) ?? Number.MAX_SAFE_INTEGER;
    if (da !== db) return da - db;
    return (factOrder.get(a) ?? 0) - (factOrder.get(b) ?? 0);
  });
}

function capEvidence(ids: (string | undefined)[], trusted: Set<string>, fallback: string): string[] {
  const out: string[] = [];
  for (const raw of ids) {
    if (!raw || !trusted.has(raw) || out.includes(raw)) continue;
    out.push(raw);
    if (out.length === 5) break;
  }
  if (!out.length && fallback && trusted.has(fallback)) out.push(fallback);
  return out;
}

function compareValues(
  factValue: string,
  ruleValue: string,
  op: ExtractedRule['op'],
): boolean {
  if (op === '==') return valuesEqual(factValue, ruleValue);
  if (op === '!=') return !valuesEqual(factValue, ruleValue);

  const fa = parseDate(factValue);
  const rb = parseDate(ruleValue);
  if (fa !== null && rb !== null) {
    return op === '>=' ? fa >= rb : op === '>' ? fa > rb : op === '<=' ? fa <= rb : fa < rb;
  }

  const na = parseNumber(factValue);
  const nb = parseNumber(ruleValue);
  if (na !== null && nb !== null) {
    return op === '>=' ? na >= nb : op === '>' ? na > nb : op === '<=' ? na <= nb : na < nb;
  }

  const a = normText(factValue);
  const b = normText(ruleValue);
  return op === '>=' ? a >= b : op === '>' ? a > b : op === '<=' ? a <= b : a < b;
}

function evaluateSingle(
  rule: ExtractedRule,
  fact: ExtractedFact,
  group: ExtractedFact[],
): { status: 'pass' | 'violated'; message: string } {
  if (rule.op === 'exists') {
    return { status: 'pass', message: `${fact.field} exists` };
  }

  if (rule.op === 'in' || rule.op === 'not_in') {
    const list = parseList(rule.value);
    const present = list.some((v) => valuesEqual(fact.value, v));
    const ok = rule.op === 'in' ? present : !present;
    return {
      status: ok ? 'pass' : 'violated',
      message: `${fact.field} ${fact.value} ${rule.op} [${list.join(', ')}]`,
    };
  }

  if (rule.op === 'count_lte') {
    const limit = parseNumber(rule.value);
    // A count fact holds a bare number; otherwise each matching fact is one item.
    const bareNumber = /^-?\d+(?:\.\d+)?$/.test(fact.value.trim())
      ? Number(fact.value.trim())
      : null;
    const count = bareNumber ?? group.length;
    if (limit === null) return { status: 'violated', message: `${rule.field} has invalid count limit` };
    return {
      status: count <= limit ? 'pass' : 'violated',
      message: `${fact.field} ${count} <= ${limit}`,
    };
  }

  const ok = compareValues(fact.value, rule.value, rule.op);
  return {
    status: ok ? 'pass' : 'violated',
    message: `${fact.field} ${fact.value} ${rule.op} ${rule.value}${rule.unit ? ` ${rule.unit}` : ''}`,
  };
}

function evaluateRatio(
  rule: ExtractedRule,
  group: ExtractedFact[],
  docIndex: Map<string, number>,
  factOrder: Map<ExtractedFact, number>,
): { status: 'pass' | 'violated' | 'missing'; fact?: ExtractedFact; message: string } {
  const numeric = sortFacts(
    group.filter((f) => parseNumber(f.value) !== null),
    docIndex,
    factOrder,
  );
  const ratio = parseNumber(rule.value);
  if (numeric.length < 2 || ratio === null) {
    return { status: 'missing', message: `not enough numeric facts for ${rule.field} ratio` };
  }

  const newFact =
    numeric.find((f) => /new|current|revised|latest|newer/i.test(f.subject)) ??
    numeric[numeric.length - 1];
  const oldFact =
    numeric.find(
      (f) => f !== newFact && /old|previous|original|earlier/i.test(f.subject),
    ) ?? numeric[numeric.length - 2];

  if (newFact === oldFact) {
    return { status: 'missing', message: `not enough distinct ${rule.field} facts` };
  }

  const newValue = parseNumber(newFact.value) as number;
  const oldValue = parseNumber(oldFact.value) as number;
  const ok = newValue >= ratio * oldValue;
  return {
    status: ok ? 'pass' : 'violated',
    fact: newFact,
    message: `${newFact.field} ${newValue} ${ok ? '>=' : '<'} ${ratio} x ${oldValue}`,
  };
}

function ruleConflictGroups(rules: ExtractedRule[]): ExtractedRule[][] {
  const byField = new Map<string, ExtractedRule[]>();
  for (const rule of rules) {
    const key = normKey(rule.field);
    const group = byField.get(key) ?? [];
    group.push(rule);
    byField.set(key, group);
  }

  const conflicts: ExtractedRule[][] = [];
  for (const group of Array.from(byField.values())) {
    const buckets: ExtractedRule[][] = [];
    for (const rule of group) {
      const bucket = buckets.find((b) => b.every((r) => appliesOverlap(r.appliesTo, rule.appliesTo)));
      if (bucket) bucket.push(rule);
      else buckets.push([rule]);
    }

    for (const bucket of buckets) {
      const keys = new Set(
        bucket.map((r) => `${r.op}|${normText(r.value)}|${normText(r.unit)}`),
      );
      if (bucket.length > 1 && keys.size > 1) conflicts.push(bucket);
    }
  }
  return conflicts;
}

function trustDocs(
  extraction: Extraction,
  prep: Prepass,
  docs: Doc[],
): { trusted: Set<string>; dropped: { docId: string; reason: string }[] } {
  const known = new Set(docs.map((d) => d.id));
  const dropped = new Map<string, string>();

  const add = (docId: string, reason: string) => {
    if (known.has(docId) && !dropped.has(docId)) dropped.set(docId, reason);
  };

  for (const id of prep.excludedIds) add(id, 'pre-pass: draft/superseded/chat');
  for (const item of extraction.ignored) add(item.docId, item.reason || 'ignored by extraction');
  for (const item of extraction.supersessions) {
    add(item.oldDocId, item.reason || `superseded by ${item.newDocId}`);
  }

  return {
    trusted: new Set(docs.map((d) => d.id).filter((id) => !dropped.has(id))),
    dropped: Array.from(dropped.entries()).map(([docId, reason]) => ({ docId, reason })),
  };
}

export function evaluate(
  extraction: Extraction,
  docs: Doc[],
  prep: Prepass,
  question = '',
): EvaluationResult {
  const docIndex = new Map(docs.map((d, i) => [d.id, i]));
  const factOrder = new Map(extraction.facts.map((f, i) => [f, i]));
  const { trusted, dropped } = trustDocs(extraction, prep, docs);

  const activeRules = extraction.rules.filter(
    (r) => r.active && trusted.has(r.docId),
  );
  const facts = extraction.facts.filter(
    (f) => f.official && trusted.has(f.docId),
  );
  const firstTrusted = docs.find((d) => trusted.has(d.id))?.id ?? '';

  // If the packet holds facts for several people, prefer the subject named
  // in the question when a rule is scoped to a company/label rather than a name.
  const onQuestionSubjects = new Set(
    facts
      .filter((f) => questionMentions(question, f.subject))
      .map((f) => normText(f.subject)),
  );

  const conflicts = ruleConflictGroups(activeRules);
  const conflictByRule = new Map<string, ExtractedRule[]>();
  for (const group of conflicts) {
    for (const rule of group) {
      conflictByRule.set(rule.id, group.filter((r) => r.id !== rule.id));
    }
  }

  const factGroups = new Map<string, ExtractedFact[]>();
  for (const fact of facts) {
    const key = `${normText(fact.subject)}|${normKey(fact.field)}`;
    const group = factGroups.get(key) ?? [];
    group.push(fact);
    factGroups.set(key, group);
  }

  const factConflicts: EvaluationResult['factConflicts'] = [];
  for (const group of Array.from(factGroups.values())) {
    const keys = new Set(group.map(valueKey));
    if (group.length > 1 && keys.size > 1) {
      const first = group[0];
      factConflicts.push({ subject: first.subject, field: first.field, facts: group });
    }
  }

  const ruleResults: RuleResult[] = [];

  for (const rule of activeRules) {
    const ruleConflict = conflictByRule.get(rule.id);
    if (ruleConflict) {
      ruleResults.push({
        rule,
        status: 'conflict',
        facts: [],
        conflictRules: ruleConflict,
        message: `conflicting rules for ${rule.field}: ${ruleConflict.map((r) => r.id).join(', ')}`,
      });
      continue;
    }

    let relevantConflicts = factConflicts.filter((c) =>
      fieldMatch(rule.field, c.field),
    );
    if (!isAllTarget(rule.appliesTo)) {
      const scopedConflicts = relevantConflicts.filter((c) =>
        subjectMatches(rule.appliesTo, c.subject),
      );
      if (scopedConflicts.length) relevantConflicts = scopedConflicts;
    }
    if (onQuestionSubjects.size && rule.op !== 'ratio_gte') {
      relevantConflicts = relevantConflicts.filter((c) =>
        onQuestionSubjects.has(normText(c.subject)),
      );
    }
    if (relevantConflicts.length) {
      const conflict = relevantConflicts[0];
      ruleResults.push({
        rule,
        status: 'conflict',
        facts: conflict.facts,
        conflictFacts: conflict.facts,
        message: `equal-authority conflict for ${conflict.field}: ${conflict.facts.map((f) => `${f.docId}=${f.value}`).join(', ')}`,
      });
      continue;
    }

    let matching = facts.filter((f) => fieldMatch(rule.field, f.field));
    if (!isAllTarget(rule.appliesTo)) {
      const scoped = matching.filter((f) => subjectMatches(rule.appliesTo, f.subject));
      if (scoped.length) matching = scoped;
    }
    if (onQuestionSubjects.size && rule.op !== 'ratio_gte') {
      matching = matching.filter((f) =>
        onQuestionSubjects.has(normText(f.subject)),
      );
    }

    if (!matching.length) {
      ruleResults.push({
        rule,
        status: 'missing',
        facts: [],
        message: `no fact for ${rule.field}`,
      });
      continue;
    }

    // Ratio rules compare two facts (new vs old offer), so they must be
    // evaluated across subjects rather than within a single subject group.
    if (rule.op === 'ratio_gte') {
      const result = evaluateRatio(rule, matching, docIndex, factOrder);
      if (result.status === 'violated') {
        ruleResults.push({
          rule,
          status: 'violated',
          fact: result.fact,
          facts: matching,
          message: result.message,
        });
      } else if (result.status === 'missing') {
        ruleResults.push({
          rule,
          status: 'missing',
          facts: matching,
          message: result.message,
        });
      } else {
        ruleResults.push({
          rule,
          status: 'pass',
          fact: result.fact,
          facts: matching,
          message: result.message,
        });
      }
      continue;
    }

    const bySubject = new Map<string, ExtractedFact[]>();
    for (const fact of matching) {
      const key = normText(fact.subject);
      const group = bySubject.get(key) ?? [];
      group.push(fact);
      bySubject.set(key, group);
    }

    let violation: { fact: ExtractedFact; message: string } | null = null;
    let missing: string | null = null;
    let passing: ExtractedFact | null = null;
    let conflictFact: ExtractedFact[] | null = null;

    for (const group of Array.from(bySubject.values())) {
      const exact = group.filter((f) => normKey(f.field) === normKey(rule.field));
      const prefix = group.filter((f) => normKey(f.field) !== normKey(rule.field));

      if (exact.length) {
        const latest = sortFacts(exact, docIndex, factOrder).at(-1);
        if (latest) {
          const result = evaluateSingle(rule, latest, group);
          if (result.status === 'violated') violation = { fact: latest, message: result.message };
          else passing = passing ?? latest;
        }
      }

      for (const fact of sortFacts(prefix, docIndex, factOrder)) {
        const result = evaluateSingle(rule, fact, group);
        if (result.status === 'violated') violation = { fact, message: result.message };
        else passing = passing ?? fact;
      }

      if (!exact.length && !prefix.length) conflictFact = group;
    }

    if (conflictFact) {
      ruleResults.push({
        rule,
        status: 'conflict',
        facts: conflictFact,
        conflictFacts: conflictFact,
        message: `unresolved facts for ${rule.field}`,
      });
    } else if (violation) {
      ruleResults.push({
        rule,
        status: 'violated',
        fact: violation.fact,
        facts: matching,
        message: violation.message,
      });
    } else if (missing) {
      ruleResults.push({
        rule,
        status: 'missing',
        facts: matching,
        message: missing,
      });
    } else {
      ruleResults.push({
        rule,
        status: 'pass',
        fact: passing ?? matching[0],
        facts: matching,
        message: `all ${rule.field} checks passed`,
      });
    }
  }

  const violated = ruleResults.find((r) => r.status === 'violated');
  if (violated) {
    const evidence = capEvidence(
      [violated.rule.docId, violated.fact?.docId],
      trusted,
      firstTrusted,
    );
    return {
      strict: { decision: 'ineligible', evidence },
      ruleResults,
      factConflicts,
      ruleConflicts: conflicts.map((rules) => ({ field: rules[0].field, rules })),
      dropped,
      reason: `ineligible: ${violated.rule.id} ${violated.message}`,
    };
  }

  const missing = ruleResults.find((r) => r.status === 'missing');
  const conflict = ruleResults.find((r) => r.status === 'conflict');
  if (missing || conflict) {
    const conflictDocs = conflict
      ? conflict.conflictFacts
        ? conflict.conflictFacts.map((f) => f.docId)
        : [
            conflict.rule.docId,
            ...(conflict.conflictRules?.map((r) => r.docId) ?? []),
          ]
      : [];
    const evidence = capEvidence(
      missing ? [missing.rule.docId] : conflictDocs,
      trusted,
      firstTrusted,
    );
    return {
      strict: { decision: 'insufficient_info', evidence },
      ruleResults,
      factConflicts,
      ruleConflicts: conflicts.map((rules) => ({ field: rules[0].field, rules })),
      dropped,
      reason: missing
        ? `insufficient_info: ${missing.rule.id} ${missing.message}`
        : `insufficient_info: ${conflict?.message ?? 'conflict'}`,
    };
  }

  if (!activeRules.length) {
    const evidence = capEvidence([firstTrusted], trusted, firstTrusted);
    return {
      strict: { decision: 'insufficient_info', evidence },
      ruleResults,
      factConflicts,
      ruleConflicts: [],
      dropped,
      reason: 'insufficient_info: no active rules for this case',
    };
  }

  const policyDocs = ruleResults.map((r) => r.rule.docId);
  const factDocs = ruleResults.map((r) => r.fact?.docId);
  const evidence = capEvidence([...policyDocs, ...factDocs], trusted, firstTrusted);
  return {
    strict: { decision: 'eligible', evidence },
    ruleResults,
    factConflicts,
    ruleConflicts: [],
    dropped,
    reason: `eligible: ${ruleResults.length} active rule(s) passed`,
  };
}
