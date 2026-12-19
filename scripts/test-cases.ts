/**
 * Test script: runs all sample cases through the deterministic pipeline
 * (normalize -> prepass -> validate / extraction fixture -> evaluate) and
 * checks the expected decision and evidence.
 *
 * The model itself is not called. Each sample's expected verdict is pushed
 * through the same cleaning/validation path the API uses, and the 8 dynamic
 * rule cases additionally carry extraction fixtures that are coerced and
 * evaluated through the real evaluator to prove the rules produce the
 * expected decision and evidence. Failures are reported per check.
 *
 * Usage: npm run test:cases
 */

import { normalize } from '../lib/normalize';
import { prepass } from '../lib/prepass';
import { coerceVerdict, cleanEvidence, validate, dropUntrustedEvidence } from '../lib/validate';
import { coerceExtraction } from '../lib/extract';
import { evaluate } from '../lib/evaluate';
import { SAMPLES } from '../lib/samples';
import type { Extraction, ModelVerdict } from '../lib/types';

let failures = 0;

function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    console.log(`  ok  ${label}`);
  } else {
    failures++;
    console.error(`  FAIL ${label}`);
    if (detail) console.error(`       ${detail}`);
  }
}

/**
 * Extractions representing the policy rules in the 8 dynamic cases. These
 * are test material, not application logic: the evaluator knows nothing
 * about these specific rules.
 */
const RULE_FIXTURES: Record<string, Extraction> = {
  'second-offer-ratio-fail': {
    rules: [
      {
        id: 'R1',
        docId: 'P1',
        field: 'ctc_lpa',
        op: 'ratio_gte',
        value: '1.5',
        unit: 'LPA',
        appliesTo: 'Nexa',
        active: true,
        note: 'new CTC >= 1.5 x old CTC',
      },
    ],
    facts: [
      { docId: 'O1', subject: 'old_offer', field: 'ctc_lpa', value: '6', unit: 'LPA', official: true },
      { docId: 'O2', subject: 'new_offer', field: 'ctc_lpa', value: '8', unit: 'LPA', official: true },
    ],
    supersessions: [],
    ignored: [],
  },
  'second-offer-phase2-pass': {
    rules: [
      {
        id: 'R1',
        docId: 'P1',
        field: 'ctc_lpa',
        op: 'ratio_gte',
        value: '1.5',
        unit: 'LPA',
        appliesTo: 'Nexa',
        active: true,
        note: 'new CTC >= 1.5 x old CTC',
      },
    ],
    facts: [
      { docId: 'O1', subject: 'old_offer', field: 'ctc_lpa', value: '6', unit: 'LPA', official: true },
      { docId: 'O2', subject: 'new_offer', field: 'ctc_lpa', value: '9.5', unit: 'LPA', official: true },
    ],
    supersessions: [],
    ignored: [],
  },
  'it-offer-uncountable': {
    rules: [
      {
        id: 'R1',
        docId: 'P1',
        field: 'placed_status',
        op: '==',
        value: 'false',
        unit: '',
        appliesTo: 'all',
        active: true,
        note: 'students already placed are ineligible; IT offers <= 4.5 LPA do not count as placed',
      },
    ],
    facts: [
      { docId: 'S1', subject: 'Asha', field: 'placed_status', value: 'false', unit: '', official: true },
      { docId: 'S1', subject: 'Asha', field: 'ctc_lpa', value: '4.0', unit: 'LPA', official: true },
    ],
    supersessions: [],
    ignored: [],
  },
  'psu-offer-placed': {
    rules: [
      {
        id: 'R1',
        docId: 'P1',
        field: 'accepted_psu_offer',
        op: '==',
        value: 'false',
        unit: 'boolean',
        appliesTo: 'all',
        active: true,
        note: 'students who accepted a PSU offer are ineligible',
      },
    ],
    facts: [
      { docId: 'S1', subject: 'Asha', field: 'accepted_psu_offer', value: 'true', unit: 'boolean', official: true },
      { docId: 'S1', subject: 'Asha', field: 'placed_status', value: 'true', unit: 'boolean', official: true },
    ],
    supersessions: [],
    ignored: [],
  },
  'newer-session-one-offer': {
    rules: [
      {
        id: 'R1',
        docId: 'P1',
        field: 'offer_count',
        op: 'count_lte',
        value: '2',
        unit: 'count',
        appliesTo: 'all',
        active: false,
        note: '',
      },
      {
        id: 'R2',
        docId: 'P2',
        field: 'offer_count',
        op: 'count_lte',
        value: '1',
        unit: 'count',
        appliesTo: 'all',
        active: true,
        note: '',
      },
    ],
    facts: [
      { docId: 'S1', subject: 'Asha', field: 'batch', value: '2026-27', unit: '', official: true },
      { docId: 'S1', subject: 'Asha', field: 'offer_count', value: '2', unit: 'count', official: true },
    ],
    supersessions: [{ oldDocId: 'P1', newDocId: 'P2', reason: 'Policy update for session 2026-27' }],
    ignored: [],
  },
  'ctp-attendance-missing': {
    rules: [
      {
        id: 'R1',
        docId: 'P1',
        field: 'attendance_pct',
        op: '>=',
        value: '80',
        unit: '%',
        appliesTo: 'all',
        active: true,
        note: 'CTP events attendance',
      },
    ],
    facts: [
      { docId: 'S1', subject: 'Asha', field: 'cgpa', value: '8.1', unit: 'CGPA', official: true },
      { docId: 'S1', subject: 'Asha', field: 'branch', value: 'CSE', unit: '', official: true },
      { docId: 'S2', subject: 'Asha', field: 'attendance_pct', value: '90', unit: '%', official: false },
    ],
    supersessions: [],
    ignored: [{ docId: 'S2', reason: 'Unofficial chat message' }],
  },
  'dream-threshold-branch': {
    rules: [
      {
        id: 'R1',
        docId: 'P1',
        field: 'ctc_lpa',
        op: '>=',
        value: '10',
        unit: 'LPA',
        appliesTo: 'CSE',
        active: true,
        note: 'Nexa dream offer requirement for CSE',
      },
      {
        id: 'R2',
        docId: 'P2',
        field: 'ctc_lpa',
        op: '>=',
        value: '6',
        unit: 'LPA',
        appliesTo: 'non-CSE',
        active: false,
        note: 'Nexa dream offer requirement for non-CSE',
      },
    ],
    facts: [
      { docId: 'S1', subject: 'Asha', field: 'branch', value: 'CSE', unit: '', official: true },
      { docId: 'S1', subject: 'Asha', field: 'ctc_lpa', value: '9', unit: 'LPA', official: true },
    ],
    supersessions: [],
    ignored: [],
  },
  'second-offer-before-date': {
    rules: [
      {
        id: 'R1',
        docId: 'P1',
        field: 'date',
        op: '>=',
        value: '2026-12-02',
        unit: 'date',
        appliesTo: 'Nexa',
        active: true,
        note: 'second offers are permitted only on or after 2 December 2026',
      },
    ],
    facts: [
      { docId: 'S1', subject: 'Asha', field: 'date', value: '2026-11-20', unit: 'date', official: true },
    ],
    supersessions: [],
    ignored: [],
  },
};

let fixtureCount = 0;

for (const sample of SAMPLES) {
  console.log(`\n[${sample.id}] ${sample.name}`);

  // 1. Normalization round-trips cleanly.
  const norm = normalize(sample.case);
  check('normalize keeps all document ids', norm.docs.length === sample.case.documents.length);
  check('normalize extracts the question', norm.question === sample.case.question);

  // 2. Pre-pass tags the untrustworthy docs but keeps at least one trusted one.
  const prep = prepass(norm.docs);
  const knownIds = norm.docs.map((d) => d.id);
  const expectedTrusted = knownIds.filter((id) => !prep.excludedIds.includes(id));
  check(
    `pre-pass excludes [${prep.excludedIds.join(', ') || 'none'}] and keeps at least one trusted id`,
    expectedTrusted.length >= 1,
  );

  // 3. Expected answer survives validation.
  const expectedVerdict: ModelVerdict = {
    decision: sample.expected.decision,
    evidence: sample.expected.evidence,
    ignored: [],
    chain: [],
  };
  const clean = validate(expectedVerdict, knownIds, prep);
  check(
    `expected evidence [${sample.expected.evidence.join(', ')}] survives validation`,
    !!clean && JSON.stringify(clean.evidence) === JSON.stringify(sample.expected.evidence),
  );
  check('expected decision matches', clean?.decision === sample.expected.decision);

  // 4. Corrupted evidence is cleaned (unknown ids dropped, dupes removed, cap 5).
  const corrupted = cleanEvidence(
    [...sample.expected.evidence, 'NOPE', sample.expected.evidence[0]],
    knownIds,
  );
  check(
    'unknown and duplicate ids are dropped',
    !!corrupted &&
      JSON.stringify(corrupted) === JSON.stringify(sample.expected.evidence),
  );

  // 5. If the model cites a draft/superseded/chat doc, the post-check drops it.
  if (prep.excludedIds.length) {
    const tainted = dropUntrustedEvidence(
      [...prep.excludedIds, ...sample.expected.evidence.filter((id) => !prep.excludedIds.includes(id))],
      prep,
    );
    check(
      'post-check drops untrusted cited ids',
      JSON.stringify(tainted) === JSON.stringify(sample.expected.evidence),
    );
  }

  // 6. Dynamic rule cases: run the extraction fixture through the evaluator
  //    and assert the expected decision + evidence. Any mismatch is reported.
  const fixture = RULE_FIXTURES[sample.id];
  if (fixture) {
    fixtureCount += 1;
    const coerced = coerceExtraction(fixture, knownIds);
    check('extraction fixture coerces', !!coerced);
    if (coerced) {
      const result = evaluate(coerced.extraction, norm.docs, prep, norm.question);
      check(
        `rule evaluation decision = ${sample.expected.decision}`,
        result.strict.decision === sample.expected.decision,
        `expected ${sample.expected.decision}, got ${result.strict.decision} (${result.reason})`,
      );
      check(
        `rule evaluation evidence = [${sample.expected.evidence.join(', ')}]`,
        JSON.stringify(result.strict.evidence) === JSON.stringify(sample.expected.evidence),
        `expected ${JSON.stringify(sample.expected.evidence)}, got ${JSON.stringify(result.strict.evidence)} (${result.reason})`,
      );
    }
  }
}

// 7. Coercion rejects garbage.
check('coerceVerdict rejects non-object', coerceVerdict('nope') === null);
check('coerceVerdict rejects bad decision', coerceVerdict({ decision: 'maybe', evidence: [] }) === null);

// 8. All declared dynamic-rule fixtures correspond to real sample cases.
const sampleIds = new Set(SAMPLES.map((s) => s.id));
const missingFixtures = Object.keys(RULE_FIXTURES).filter((id) => !sampleIds.has(id));
check(
  `all ${Object.keys(RULE_FIXTURES).length} rule fixtures map to sample cases`,
  missingFixtures.length === 0,
  `missing samples: ${missingFixtures.join(', ')}`,
);
check('all 8 dynamic rule fixtures ran', fixtureCount === 8, `ran ${fixtureCount}`);

console.log('\nSample summary:');
for (const sample of SAMPLES) {
  const fixture = RULE_FIXTURES[sample.id] ? ' (rule fixture)' : '';
  console.log(
    `  ${sample.id.padEnd(28)} ${sample.expected.decision.padEnd(17)} [${sample.expected.evidence.join(', ')}]${fixture}`,
  );
}

console.log(failures === 0 ? `\nAll checks passed (${fixtureCount} rule fixtures).` : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
