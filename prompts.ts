import type { Doc, Prepass, PrepassTag } from './lib/types';

/**
 * Model instruction for the Context War agent.
 *
 * The prompt is built from two pieces:
 *  - SYSTEM_RULES: the qualification rulebook (always the same).
 *  - buildUserPrompt(): compact case lines + few-shot examples.
 *
 * The model must return JSON matching a responseSchema:
 *   { decision, evidence, ignored?: [{ id, reason }], chain?: [...] }
 */

export const SYSTEM_RULES = `
You are a campus placement qualification agent. You are given a question and a
packet of short records (policies, student records, corrections, chats, emails).

Records are listed one per line as: ID | type | status | text.
Only active official records count. Draft, unofficial, chat and superseded
records never count as evidence.

Decide whether the student qualifies, and cite the SMALLEST set of records that
proves it. Rules:

1. Use only the policy for the company and the student named in the question.
2. A final policy replaces its draft. Never cite drafts.
3. An official correction replaces the earlier record. Use and cite the
   correction, never the old record.
4. Only official records count. Ignore chats, rumours, forwards and unverified
   emails.
5. A proven violation of any active rule means "ineligible". Cite the violated
   policy record plus the one official record (or correction) that proves it.
   Stop there.
6. If every rule is proven satisfied, "eligible". Cite each active policy
   record plus one student record per rule. Merge into one ID when a single
   record proves several rules.
7. If a required fact is missing, or two equal-authority official records
   conflict with no later correction, "insufficient_info". Cite the policy
   that needs the fact, or the two conflicting records, whichever is the
   smaller proof.
8. Check ineligible before insufficient_info: a proven disqualifier beats
   missing data elsewhere.
9. Smallest set possible, max 5, no unrelated records.

Cite document IDs exactly as given. Max 5 evidence IDs, at least 1.
`.trim();

interface ExampleDoc {
  id: string;
  type: string;
  status: string;
  text: string;
}

interface FewShot {
  label: string;
  question: string;
  documents: ExampleDoc[];
  answer: string;
}

const FEW_SHOT: FewShot[] = [
  {
    label: 'Example 1: draft policy must be ignored',
    question: 'Is Asha eligible for the Nexa placement drive?',
    documents: [
      { id: 'D1', type: 'policy', status: 'active', text: 'Nexa official policy: CGPA >= 7.0 and no active backlogs.' },
      { id: 'D2', type: 'policy', status: 'draft', text: 'DRAFT: Nexa policy under review: CGPA >= 7.5.' },
      { id: 'D3', type: 'student_record', status: 'active', text: 'Student record: Asha, CGPA 7.2.' },
      { id: 'D5', type: 'student_record', status: 'active', text: 'Registrar record: Asha has no active backlogs.' },
    ],
    answer: JSON.stringify({
      decision: 'eligible',
      evidence: ['D1', 'D3', 'D5'],
      ignored: [{ id: 'D2', reason: 'draft policy' }],
      chain: ['D2 draft -> D1 final'],
    }),
  },
  {
    label: 'Example 2: correction flips eligible to ineligible',
    question: 'Is Rohit eligible for the Zephyr drive?',
    documents: [
      { id: 'D1', type: 'policy', status: 'active', text: 'Zephyr policy: CGPA >= 7.5 and no active backlogs.' },
      { id: 'D2', type: 'student_record', status: 'superseded by D3', text: 'Student record: Rohit, CGPA 7.8.' },
      { id: 'D3', type: 'correction', status: 'active', text: 'Correction to D2: registrar revised Rohit CGPA to 7.1.' },
    ],
    answer: JSON.stringify({
      decision: 'ineligible',
      evidence: ['D1', 'D3'],
      ignored: [{ id: 'D2', reason: 'replaced by D3' }],
      chain: ['D2 -> D3 correction'],
    }),
  },
  {
    label: 'Example 3: equal-authority conflict',
    question: 'Is Meera eligible for the Orbit drive?',
    documents: [
      { id: 'D1', type: 'policy', status: 'active', text: 'Orbit placement office policy: CGPA >= 7.0.' },
      { id: 'D2', type: 'policy', status: 'active', text: 'Official Orbit HR email: CGPA >= 8.0, dated same day as D1.' },
      { id: 'D3', type: 'student_record', status: 'active', text: 'Student record: Meera, CGPA 7.4.' },
    ],
    answer: JSON.stringify({
      decision: 'insufficient_info',
      evidence: ['D1', 'D2'],
      ignored: [],
      chain: ['D1 and D2 conflict; no correction'],
    }),
  },
  {
    label: 'Example 4: misleading chat must be ignored',
    question: 'Is Karan eligible for the Vertex drive?',
    documents: [
      { id: 'D1', type: 'policy', status: 'active', text: 'Vertex policy: CGPA >= 6.5 and no active backlogs.' },
      { id: 'D2', type: 'chat', status: 'unofficial', text: 'WhatsApp forward: "Karan is cleared for Vertex, backlogs waived".' },
      { id: 'D3', type: 'student_record', status: 'active', text: 'Student record: Karan, CGPA 6.9, one active backlog.' },
    ],
    answer: JSON.stringify({
      decision: 'ineligible',
      evidence: ['D1', 'D3'],
      ignored: [{ id: 'D2', reason: 'unofficial chat' }],
      chain: [],
    }),
  },
];

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function formatDoc(id: string, type: string, status: string, text: string): string {
  return `${id} | ${type} | ${status} | ${oneLine(text)}`;
}

function statusFor(doc: Doc, tag?: PrepassTag): string {
  if (tag?.draft) return 'draft';
  if (tag?.supersededBy) return `superseded by ${tag.supersededBy}`;
  if (tag?.kind === 'chat') return 'unofficial';

  const explicit = typeof doc.extras.status === 'string' ? oneLine(doc.extras.status) : '';
  return explicit || 'active';
}

function formatCase(question: string, docs: Doc[], prep: Prepass): string {
  const tags = new Map(prep.tags.map((tag) => [tag.id, tag]));
  const lines = docs.map((doc) => {
    const tag = tags.get(doc.id);
    return formatDoc(
      doc.id,
      tag?.kind ?? 'other',
      statusFor(doc, tag),
      doc.text,
    );
  });

  return `Question: ${oneLine(question)}\n\nRecords (ID | type | status | text):\n${lines.join('\n')}`;
}

export function buildUserPrompt(
  question: string,
  docs: Doc[],
  prep: Prepass,
): string {
  const shots = FEW_SHOT.map(
    (s) =>
      `${s.label}\nQuestion: ${s.question}\n${s.documents
        .map((d) => formatDoc(d.id, d.type, d.status, d.text))
        .join('\n')}\nAnswer: ${s.answer}`,
  ).join('\n\n');

  return `${shots}\n\nNow decide this case:\n\n${formatCase(
    question,
    docs,
    prep,
  )}\n\nRespond with JSON only: {"decision": "eligible"|"ineligible"|"insufficient_info", "evidence": ["..."]}. Optional: "ignored": [{"id": "...", "reason": "..."}] (max 3, terse), "chain": ["..."] (max 2, terse).`;
}

/**
 * Extraction prompt: the model only turns records into rules, facts,
 * supersessions and ignored documents. All eligibility logic happens in
 * lib/evaluate.ts.
 */
export const EXTRACTION_SYSTEM_RULES = `
You extract structured placement rules and student facts from a packet of
records. You do NOT decide eligibility and you do NOT return evidence.

Return JSON only, matching the provided schema:
{rules, facts, supersessions, ignored}

Records are listed one per line as: ID | type | status | text.

RULES
- Extract every eligibility or qualification condition from every policy.
  One condition per rule.
- id: R1, R2, ... in reading order.
- docId: the exact policy record ID.
- field: a normalized snake_case fact name. Do not limit yourself to a fixed
  list. Examples: cgpa, backlogs, tenth_pct, twelfth_pct, semester_cgpa_1,
  gap_years, attendance_pct, ctc_lpa, placed_status, offer_count, registered,
  branch, grad_year, phase, date.
- op: one of >=, >, <=, <, ==, !=, in, not_in, ratio_gte, exists, count_lte.
  - ratio_gte: value is the multiplier, e.g. new CTC >= 1.5 x old CTC.
  - exists: the fact must be present, value may be "".
  - count_lte: value is the maximum count.
- value: a scalar string. Numbers as plain strings ("7.0"). Booleans as
  "true"/"false". Dates as ISO strings when possible. For in/not_in use a JSON
  array string, e.g. "[\\"CSE\\",\\"IT\\"]".
- unit: e.g. CGPA, %, LPA, years, count.
- appliesTo: the student name for a student-specific rule, the company name
  for a company-wide rule, or "all" for a general rule.
- active: true only when the rule is final/official AND applies to the company,
  branch/category and student named in the question. Set false for drafts,
  superseded records, other companies, other students, other branches or
  categories that do not match the named student, chats, rumours and
  unverified records. For example, if the student is CSE, a rule for non-CSE
  branches is inactive.
- note: a short note when the rule has a condition or exception, e.g. "offers
  <= 4.5 LPA do not count as placed", "new CTC >= 1.5 x old", "each semester".
- Express exceptions as their own evaluable rules, preserving the policy's
  direction:
  - If the policy says a student is placed only with a qualifying offer and
    "IT offers <= 4.5 LPA do not count as placed", emit a rule on ctc_lpa with
    op ">" and value "4.5" (plus placed_status == true if the policy requires
    placement), and extract the offer's ctc_lpa and offer_type.
  - If the policy says already-placed students are ineligible and "IT offers
    <= 4.5 LPA do not count as placed", emit a rule on placed_status with op
    "==" and value "false" and extract placed_status from the record. Do NOT
    emit a ctc_lpa threshold rule in this direction: a low IT offer leaves the
    student unplaced, which satisfies the not-placed condition.
- For "each semester CGPA >= X" or per-semester checks, use field
  semester_cgpa_N (the evaluator matches semester_cgpa_1, semester_cgpa_2, ...).
- For "new CTC >= 1.5 x old", use field ctc_lpa, op ratio_gte, value "1.5",
  and emit facts with subjects new_offer and old_offer.

FACTS
- Extract one fact per subject and field from student records, offer records,
  registrar records, corrections, and other records.
- docId: exact record ID.
- subject: the student name, or an offer label such as "new_offer"/"old_offer"
  when the fact describes a specific offer.
- field: normalized snake_case, matching the rule's field when the fact is the
  value that satisfies or violates it.
- value: scalar string; unit as written.
- official: true only for official records. Chats, rumours, forwards, drafts and
  unverified emails are false.
- Extract status/category facts whenever a record states them: placed_status,
  accepted_psu_offer, offer_type, branch, batch/grad_year, offer_count,
  ctc_lpa, phase, date. Use the same field name in the rule and the fact that
  proves or violates it.
- Keep facts from all records, including unofficial ones; the evaluator drops
  unofficial facts. Never invent a value.

SUPERSESSIONS
- List oldDocId -> newDocId whenever a final policy replaces a draft, a newer
  session/year replaces an older one, or an official correction replaces an
  older record. reason is short.

IGNORED
- List docId + reason for chats, rumours, forwards, drafts, and records that are
  irrelevant to the question.

EXAMPLE: direction of an exception
Policy: "Already placed students are ineligible. Exception: an IT offer of
4.5 LPA or less does not count as placed and does not make the student
ineligible." Student record: "Asha received an IT offer with CTC 4.0 LPA; she
remains unplaced."
Correct rules: one rule on placed_status, op "==", value "false", active true
(note: low IT offers do not count as placed).
Correct facts: Asha.placed_status = "false" and Asha.ctc_lpa = "4.0".
Do NOT emit a ctc_lpa > 4.5 rule here: that would wrongly disqualify the
student. A ctc_lpa > 4.5 rule is correct only when the policy requires a
qualifying/high offer (e.g. "placed only with an offer above 4.5 LPA").

CONFLICTS
- Do not resolve equal-authority conflicts. If two official rules or facts for
  the same subject/field disagree and no supersession resolves them, include
  both. The evaluator will return insufficient_info.

Use only document IDs that appear in the records. Return all rules, including
inactive ones, so they can be inspected.
`.trim();

export function buildExtractionPrompt(
  question: string,
  docs: Doc[],
  prep: Prepass,
): string {
  return `${formatCase(
    question,
    docs,
    prep,
  )}\n\nExtract rules, facts, supersessions and ignored documents. Return JSON only.`;
}

