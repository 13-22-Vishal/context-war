/**
 * Deterministic evaluator tests. No model calls: each case supplies a
 * hand-built extraction plus documents, then asserts the decision and the
 * evidence-selection rules.
 *
 * Usage: npm run test:evaluate
 */

import { evaluate } from '../lib/evaluate';
import { coerceExtraction } from '../lib/extract';
import { normalize } from '../lib/normalize';
import { prepass } from '../lib/prepass';
import type {
  Doc,
  ExtractedFact,
  ExtractedRule,
  Extraction,
} from '../lib/types';

let failures = 0;

function check(label: string, condition: boolean) {
  if (condition) {
    console.log(`  ok  ${label}`);
  } else {
    failures++;
    console.error(`  FAIL ${label}`);
  }
}

function doc(id: string, text: string): Doc {
  return { id, text, extras: {} };
}

function rule(partial: Partial<ExtractedRule> & Pick<ExtractedRule, 'docId' | 'field'>): ExtractedRule {
  return {
    id: partial.id ?? 'R1',
    docId: partial.docId,
    field: partial.field,
    op: partial.op ?? '>=',
    value: partial.value ?? '',
    unit: partial.unit ?? '',
    appliesTo: partial.appliesTo ?? 'Asha',
    active: partial.active ?? true,
    note: partial.note ?? '',
  };
}

function fact(partial: Partial<ExtractedFact> & Pick<ExtractedFact, 'docId' | 'field' | 'value'>): ExtractedFact {
  return {
    docId: partial.docId,
    subject: partial.subject ?? 'Asha',
    field: partial.field,
    value: partial.value,
    unit: partial.unit ?? '',
    official: partial.official ?? true,
  };
}

function run(docs: Doc[], extraction: Extraction, question = 'Is Asha eligible for the Nexa drive?') {
  const normalized = normalize({
    caseId: 'test',
    question,
    documents: docs.map((d) => ({ id: d.id, text: d.text })),
  });
  return evaluate(extraction, normalized.docs, prepass(normalized.docs), question);
}

function expectDecision(
  label: string,
  result: ReturnType<typeof evaluate>,
  decision: string,
  evidence: string[],
) {
  check(`${label}: decision ${decision}`, result.strict.decision === decision);
  check(
    `${label}: evidence [${evidence.join(', ')}]`,
    JSON.stringify(result.strict.evidence) === JSON.stringify(evidence),
  );
}

const baseDocs = [
  doc('P1', 'Nexa official placement policy: CGPA >= 7.0 and no active backlogs.'),
  doc('S1', 'Student record: Asha, CGPA 7.2.'),
  doc('S2', 'Registrar record: Asha has no active backlogs.'),
];

// 1. Every active rule passes -> eligible, policy doc first, facts deduped.
{
  const extraction: Extraction = {
    rules: [
      rule({ id: 'R1', docId: 'P1', field: 'cgpa', op: '>=', value: '7.0' }),
      rule({ id: 'R2', docId: 'P1', field: 'backlogs', op: '<=', value: '0' }),
    ],
    facts: [
      fact({ docId: 'S1', field: 'cgpa', value: '7.2' }),
      fact({ docId: 'S2', field: 'backlogs', value: '0' }),
    ],
    supersessions: [],
    ignored: [],
  };
  const result = run(baseDocs, extraction);
  expectDecision('all rules pass', result, 'eligible', ['P1', 'S1', 'S2']);
}

// 2. A proven violation -> ineligible, citing the policy and the proving fact.
{
  const docs = [doc('P1', 'Nexa policy: CGPA >= 7.0.'), doc('S1', 'Student record: Asha, CGPA 6.4.')];
  const result = run(docs, {
    rules: [rule({ docId: 'P1', field: 'cgpa', op: '>=', value: '7.0' })],
    facts: [fact({ docId: 'S1', field: 'cgpa', value: '6.4' })],
    supersessions: [],
    ignored: [],
  });
  expectDecision('proven violation', result, 'ineligible', ['P1', 'S1']);
}

// 3. Missing fact -> insufficient_info with the rule's policy doc.
{
  const result = run(baseDocs, {
    rules: [rule({ docId: 'P1', field: 'completion_certificate', op: 'exists', value: '' })],
    facts: [fact({ docId: 'S1', field: 'cgpa', value: '7.2' })],
    supersessions: [],
    ignored: [],
  });
  expectDecision('missing fact', result, 'insufficient_info', ['P1']);
}

// 4. Two equal-authority official facts disagree -> insufficient_info.
{
  const docs = [
    doc('P1', 'Nexa policy: CGPA >= 7.0.'),
    doc('S1', 'Student record: Asha, CGPA 7.6.'),
    doc('S2', 'Official registrar extract: Asha, CGPA 6.9.'),
  ];
  const result = run(docs, {
    // Company-scoped appliesTo must still detect a conflict on the student's fact.
    rules: [rule({ docId: 'P1', field: 'cgpa', op: '>=', value: '7.0', appliesTo: 'Nexa' })],
    facts: [
      fact({ docId: 'S1', field: 'cgpa', value: '7.6' }),
      fact({ docId: 'S2', field: 'cgpa', value: '6.9' }),
    ],
    supersessions: [],
    ignored: [],
  });
  expectDecision('fact conflict', result, 'insufficient_info', ['S1', 'S2']);
}

// 5. Supersession drops the old fact, so only the correction decides.
{
  const docs = [
    doc('P1', 'Nexa policy: CGPA >= 7.0.'),
    doc('S1', 'Student record: Asha, CGPA 7.8.'),
    doc('S2', 'Correction to S1: registrar revised Asha CGPA to 6.8.'),
  ];
  const result = run(docs, {
    rules: [rule({ docId: 'P1', field: 'cgpa', op: '>=', value: '7.0' })],
    facts: [
      fact({ docId: 'S1', field: 'cgpa', value: '7.8' }),
      fact({ docId: 'S2', field: 'cgpa', value: '6.8' }),
    ],
    supersessions: [{ oldDocId: 'S1', newDocId: 'S2', reason: 'registrar correction' }],
    ignored: [],
  });
  expectDecision('superseded fact dropped', result, 'ineligible', ['P1', 'S2']);
}

// 6. Two official policies with different cutoffs conflict.
{
  const docs = [
    doc('P1', 'Nexa placement office policy: CGPA >= 7.0.'),
    doc('P2', 'Official Nexa HR email: CGPA >= 8.0.'),
    doc('S1', 'Student record: Asha, CGPA 7.5.'),
  ];
  const result = run(docs, {
    rules: [
      rule({ id: 'R1', docId: 'P1', field: 'cgpa', op: '>=', value: '7.0' }),
      rule({ id: 'R2', docId: 'P2', field: 'cgpa', op: '>=', value: '8.0' }),
    ],
    facts: [fact({ docId: 'S1', field: 'cgpa', value: '7.5' })],
    supersessions: [],
    ignored: [],
  });
  expectDecision('rule conflict', result, 'insufficient_info', ['P1', 'P2']);
}

// 7. ratio_gte: new CTC must be at least 1.5x the old CTC.
{
  const docs = [
    doc('P1', 'Nexa policy: a new offer must beat the old CTC by at least 1.5x.'),
    doc('S1', 'Old offer: Asha, CTC 10 LPA.'),
    doc('S2', 'New offer: Asha, CTC 16 LPA.'),
  ];
  const extraction: Extraction = {
    rules: [
      rule({ docId: 'P1', field: 'ctc_lpa', op: 'ratio_gte', value: '1.5', appliesTo: 'Asha' }),
    ],
    facts: [
      fact({ docId: 'S1', subject: 'old_offer', field: 'ctc_lpa', value: '10' }),
      fact({ docId: 'S2', subject: 'new_offer', field: 'ctc_lpa', value: '16' }),
    ],
    supersessions: [],
    ignored: [],
  };
  expectDecision('ratio passes', run(docs, extraction), 'eligible', ['P1', 'S2']);

  const failed = run(docs, {
    ...extraction,
    facts: [
      fact({ docId: 'S1', subject: 'old_offer', field: 'ctc_lpa', value: '10' }),
      fact({ docId: 'S2', subject: 'new_offer', field: 'ctc_lpa', value: '12' }),
    ],
  });
  expectDecision('ratio fails', failed, 'ineligible', ['P1', 'S2']);
}

// 8. Per-semester rules: one bad semester is a violation.
{
  const docs = [
    doc('P1', 'Nexa policy: each semester CGPA must be at least 7.0.'),
    doc('S1', 'Transcript: Asha semester 1 CGPA 7.4.'),
    doc('S2', 'Transcript: Asha semester 2 CGPA 6.6.'),
  ];
  const extraction: Extraction = {
    rules: [
      rule({ docId: 'P1', field: 'semester_cgpa_N', op: '>=', value: '7.0', note: 'each semester' }),
    ],
    facts: [
      fact({ docId: 'S1', field: 'semester_cgpa_1', value: '7.4' }),
      fact({ docId: 'S2', field: 'semester_cgpa_2', value: '6.6' }),
    ],
    supersessions: [],
    ignored: [],
  };
  expectDecision('semester violation', run(docs, extraction), 'ineligible', ['P1', 'S2']);
}

// 9. Date/phase rules compare parsed dates.
{
  const docs = [
    doc('P1', 'Nexa policy: offer must be accepted on or after 2026-01-01.'),
    doc('S1', 'Offer record: Asha accepted on 2025-12-20.'),
  ];
  const result = run(docs, {
    rules: [rule({ docId: 'P1', field: 'offer_date', op: '>=', value: '2026-01-01' })],
    facts: [fact({ docId: 'S1', field: 'offer_date', value: '2025-12-20' })],
    supersessions: [],
    ignored: [],
  });
  expectDecision('date violation', result, 'ineligible', ['P1', 'S1']);
}

// 10. count_lte on offer_count.
{
  const docs = [
    doc('P1', 'Nexa policy: at most 1 active offer allowed.'),
    doc('S1', 'Offer summary: Asha holds 2 active offers.'),
  ];
  const result = run(docs, {
    rules: [rule({ docId: 'P1', field: 'offer_count', op: 'count_lte', value: '1' })],
    facts: [fact({ docId: 'S1', field: 'offer_count', value: '2' })],
    supersessions: [],
    ignored: [],
  });
  expectDecision('count violation', result, 'ineligible', ['P1', 'S1']);
}

// 11. in / not_in lists.
{
  const docs = [
    doc('P1', 'Nexa policy: open to CSE and IT only.'),
    doc('S1', 'Student record: Asha, branch MECH.'),
  ];
  const result = run(docs, {
    rules: [rule({ docId: 'P1', field: 'branch', op: 'in', value: '["CSE","IT"]' })],
    facts: [fact({ docId: 'S1', field: 'branch', value: 'MECH' })],
    supersessions: [],
    ignored: [],
  });
  expectDecision('not_in list', result, 'ineligible', ['P1', 'S1']);
}

// 12. Inactive rules for other companies are not evaluated or cited.
{
  const docs = [
    doc('P1', 'Orbit policy: CGPA >= 9.0.'),
    doc('P2', 'Nexa policy: CGPA >= 7.0.'),
    doc('S1', 'Student record: Asha, CGPA 7.2.'),
  ];
  const result = run(docs, {
    rules: [
      rule({ id: 'R1', docId: 'P1', field: 'cgpa', op: '>=', value: '9.0', appliesTo: 'Orbit', active: false }),
      rule({ id: 'R2', docId: 'P2', field: 'cgpa', op: '>=', value: '7.0', appliesTo: 'Nexa' }),
    ],
    facts: [fact({ docId: 'S1', field: 'cgpa', value: '7.2' })],
    supersessions: [],
    ignored: [],
  });
  expectDecision('inactive rule ignored', result, 'eligible', ['P2', 'S1']);
}

// 13. Unofficial facts are dropped.
{
  const result = run(baseDocs, {
    rules: [rule({ docId: 'P1', field: 'cgpa', op: '>=', value: '7.0' })],
    facts: [fact({ docId: 'S1', field: 'cgpa', value: '9.0', official: false })],
    supersessions: [],
    ignored: [],
  });
  expectDecision('unofficial fact dropped', result, 'insufficient_info', ['P1']);
}

// 14. Evidence is capped at 5 with policy docs first.
{
  const docs = [
    doc('P1', 'Nexa policy A.'),
    doc('P2', 'Nexa policy B.'),
    doc('S1', 'Student record: Asha cgpa 7.5.'),
    doc('S2', 'Student record: Asha backlogs 0.'),
    doc('S3', 'Student record: Asha tenth_pct 80.'),
    doc('S4', 'Student record: Asha attendance_pct 90.'),
    doc('S5', 'Student record: Asha gap_years 0.'),
    doc('S6', 'Student record: Asha branch CSE.'),
  ];
  const result = run(docs, {
    rules: [
      rule({ id: 'R1', docId: 'P1', field: 'cgpa', op: '>=', value: '7.0' }),
      rule({ id: 'R2', docId: 'P1', field: 'backlogs', op: '<=', value: '0' }),
      rule({ id: 'R3', docId: 'P1', field: 'tenth_pct', op: '>=', value: '70' }),
      rule({ id: 'R4', docId: 'P2', field: 'attendance_pct', op: '>=', value: '75' }),
      rule({ id: 'R5', docId: 'P2', field: 'gap_years', op: '<=', value: '1' }),
      rule({ id: 'R6', docId: 'P2', field: 'branch', op: 'in', value: '["CSE"]' }),
    ],
    facts: [
      fact({ docId: 'S1', field: 'cgpa', value: '7.5' }),
      fact({ docId: 'S2', field: 'backlogs', value: '0' }),
      fact({ docId: 'S3', field: 'tenth_pct', value: '80' }),
      fact({ docId: 'S4', field: 'attendance_pct', value: '90' }),
      fact({ docId: 'S5', field: 'gap_years', value: '0' }),
      fact({ docId: 'S6', field: 'branch', value: 'CSE' }),
    ],
    supersessions: [],
    ignored: [],
  });
  check('evidence cap: at most 5', result.strict.evidence.length === 5);
  check(
    'evidence cap: policy docs first',
    JSON.stringify(result.strict.evidence.slice(0, 2)) === JSON.stringify(['P1', 'P2']),
  );
}

// 15. Extraction coercion: omitted empty arrays are tolerated.
{
  const coerced = coerceExtraction(
    {
      rules: [{ id: 'R1', docId: 'P1', field: 'cgpa', op: '>=', value: '7.0', appliesTo: 'Asha', active: true }],
    },
    ['P1', 'S1'],
  );
  check('coerce: missing optional arrays tolerated', !!coerced);
  check('coerce: facts default to empty', coerced?.extraction.facts.length === 0);
}

// 16. Extraction coercion rejects unknown docs and invalid ops.
{
  const unknownDoc = coerceExtraction(
    { rules: [{ id: 'R1', docId: 'NOPE', field: 'cgpa', op: '>=', value: '7.0' }] },
    ['P1'],
  );
  check('coerce: unknown doc dropped and empty extraction rejected', unknownDoc === null);

  const badOp = coerceExtraction(
    { rules: [{ id: 'R1', docId: 'P1', field: 'cgpa', op: 'maybe', value: '7.0' }] },
    ['P1'],
  );
  check('coerce: invalid op rejected', badOp === null);
}

// 17. Multi-student packets: use the student named in the question.
{
  const docs = [
    doc('P1', 'Nexa policy: CGPA >= 7.0.'),
    doc('S1', 'Student record: Asha CGPA 7.2.'),
    doc('S2', 'Student record: Rohit CGPA 6.0.'),
  ];
  const result = run(
    docs,
    {
      rules: [rule({ docId: 'P1', field: 'cgpa', op: '>=', value: '7.0', appliesTo: 'Nexa' })],
      facts: [
        fact({ docId: 'S1', subject: 'Asha', field: 'cgpa', value: '7.2' }),
        fact({ docId: 'S2', subject: 'Rohit', field: 'cgpa', value: '6.0' }),
      ],
      supersessions: [],
      ignored: [],
    },
    'Is Asha eligible for the Nexa placement drive?',
  );
  expectDecision('multi-student: other student ignored', result, 'eligible', ['P1', 'S1']);

  const withOtherConflict = run(
    [
      doc('P1', 'Nexa policy: CGPA >= 7.0.'),
      doc('S1', 'Student record: Asha CGPA 7.2.'),
      doc('S2', 'Student record: Rohit CGPA 7.8.'),
      doc('S3', 'Registrar record: Rohit CGPA 6.5.'),
    ],
    {
      rules: [rule({ docId: 'P1', field: 'cgpa', op: '>=', value: '7.0', appliesTo: 'Nexa' })],
      facts: [
        fact({ docId: 'S1', subject: 'Asha', field: 'cgpa', value: '7.2' }),
        fact({ docId: 'S2', subject: 'Rohit', field: 'cgpa', value: '7.8' }),
        fact({ docId: 'S3', subject: 'Rohit', field: 'cgpa', value: '6.5' }),
      ],
      supersessions: [],
      ignored: [],
    },
    'Is Asha eligible for the Nexa placement drive?',
  );
  expectDecision('multi-student: other student conflict ignored', withOtherConflict, 'eligible', ['P1', 'S1']);
}

// 18. Normalization aliases still work through the evaluator input path.
{
  const normalized = normalize({
    case_id: 'alias-1',
    query: 'Is Asha eligible for the Nexa drive?',
    docs: [{ doc_id: 'P1', content: 'Nexa policy: CGPA >= 7.0.' }],
  });
  check('alias: docs normalized', normalized.docs.length === 1);
  check('alias: question normalized', normalized.question.includes('Asha'));
}

console.log(failures === 0 ? '\nAll evaluator checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
