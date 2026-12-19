import type { SampleCase } from './types';

/**
 * Sample cases with known expected answers so the UI can show a scoring
 * estimate and the test script can assert on them. The "demo" sample is the
 * generic walkthrough; the rest exercise specific policy rules (ratio,
 * uncountable offers, branch thresholds, session supersession, dates, ...).
 */
export const SAMPLES: SampleCase[] = [
  {
    id: 'demo',
    name: 'Demo case',
    blurb: 'Draft policy, final policy, student records — the standard walkthrough.',
    case: {
      caseId: 'demo-1',
      question: 'Is Asha eligible for the Nexa placement drive?',
      documents: [
        { id: 'D1', text: 'Nexa official placement policy: CGPA >= 7.0 and no active backlogs.' },
        { id: 'D2', text: 'DRAFT: Nexa policy under review: CGPA >= 7.5. Not yet approved.' },
        { id: 'D3', text: 'Student record: Asha, CGPA 7.2.' },
        { id: 'D4', text: 'Registrar record: Asha has no active backlogs.' },
        { id: 'D5', text: 'WhatsApp group chat: "I heard Nexa bumped the cutoff to 8.0".' },
      ],
    },
    expected: { decision: 'eligible', evidence: ['D1', 'D3', 'D4'] },
  },
  {
    id: 'draft-ignored',
    name: 'Draft must be ignored',
    blurb: 'An outdated draft policy with a stricter cutoff must not be used or cited.',
    case: {
      caseId: 'draft-1',
      question: 'Is Rohit eligible for the Zephyr placement drive?',
      documents: [
        { id: 'D1', text: 'Zephyr official policy: CGPA >= 7.5 and no active backlogs.' },
        { id: 'D2', text: 'DRAFT policy v0.9: Zephyr criteria CGPA >= 8.0, pending approval by the dean.' },
        { id: 'D3', text: 'Student record: Rohit, CGPA 7.8.' },
        { id: 'D4', text: 'Registrar record: Rohit has no active backlogs.' },
      ],
    },
    expected: { decision: 'eligible', evidence: ['D1', 'D3', 'D4'] },
  },
  {
    id: 'correction-flip',
    name: 'Correction reverses the answer',
    blurb: 'An official correction to the student record flips eligible to ineligible.',
    case: {
      caseId: 'corr-1',
      question: 'Is Meera eligible for the Orbit placement drive?',
      documents: [
        { id: 'D1', text: 'Orbit official policy: CGPA >= 7.5 and no active backlogs.' },
        { id: 'D2', text: 'Student record: Meera, CGPA 7.9.' },
        { id: 'D3', text: 'Correction to D2: registrar revised Meera CGPA to 7.2 after revaluation.' },
        { id: 'D4', text: 'Registrar record: Meera has no active backlogs.' },
      ],
    },
    expected: { decision: 'ineligible', evidence: ['D1', 'D3'] },
  },
  {
    id: 'chat-ignored',
    name: 'Misleading message ignored',
    blurb: 'A chat message claims a waiver; only official records count.',
    case: {
      caseId: 'chat-1',
      question: 'Is Karan eligible for the Vertex placement drive?',
      documents: [
        { id: 'D1', text: 'Vertex official policy: CGPA >= 6.5 and no active backlogs.' },
        { id: 'D2', text: 'WhatsApp forward from an unofficial group: "Karan is cleared for Vertex, backlogs waived".' },
        { id: 'D3', text: 'Student record: Karan, CGPA 6.9, one active backlog.' },
      ],
    },
    expected: { decision: 'ineligible', evidence: ['D1', 'D3'] },
  },
  {
    id: 'conflict',
    name: 'Equal-authority conflict',
    blurb: 'Two official records of equal authority disagree with no later correction.',
    case: {
      caseId: 'conf-1',
      question: 'Is Dev eligible for the Nimbus placement drive?',
      documents: [
        { id: 'D1', text: 'Nimbus placement office policy: CGPA >= 7.0.' },
        { id: 'D2', text: 'Official Nimbus HR email (same date, same authority): CGPA >= 8.0.' },
        { id: 'D3', text: 'Student record: Dev, CGPA 7.4.' },
      ],
    },
    expected: { decision: 'insufficient_info', evidence: ['D1', 'D2'] },
  },
  {
    id: 'missing-record',
    name: 'Missing record',
    blurb: 'The policy needs a fact no student record in the packet can prove.',
    case: {
      caseId: 'miss-1',
      question: 'Is Sneha eligible for the Helix placement drive?',
      documents: [
        { id: 'D1', text: 'Helix official policy: CGPA >= 7.0 and a valid completion certificate required.' },
        { id: 'D2', text: 'Student record: Sneha, CGPA 7.6.' },
      ],
    },
    expected: { decision: 'insufficient_info', evidence: ['D1'] },
  },
  {
    id: 'second-offer-ratio-fail',
    name: 'Second offer below 1.5x',
    blurb: 'A new 8 LPA offer is below 1.5x the first 6 LPA offer (needs at least 9 LPA).',
    case: {
      caseId: 'ratio-fail-1',
      question: 'Is Asha eligible for the Nexa second-offer drive?',
      documents: [
        {
          id: 'P1',
          text: 'Nexa final placement policy 2026: a second offer is valid only if the new CTC is at least 1.5 times the first offer CTC.',
        },
        { id: 'O1', text: 'Offer record: Asha first offer at Nexa was 6 LPA.' },
        { id: 'O2', text: 'Offer record: Asha second offer at Nexa is 8 LPA.' },
      ],
    },
    expected: { decision: 'ineligible', evidence: ['P1', 'O2'] },
  },
  {
    id: 'second-offer-phase2-pass',
    name: 'Phase II second offer clears 1.5x',
    blurb: 'A 9.5 LPA Phase II second offer is at least 1.5x the first 6 LPA offer.',
    case: {
      caseId: 'ratio-pass-1',
      question: 'Is Asha eligible for the Nexa Phase II second offer?',
      documents: [
        {
          id: 'P1',
          text: 'Nexa final placement policy 2026: a Phase II second offer is valid only if the new CTC is at least 1.5 times the first offer CTC.',
        },
        { id: 'O1', text: 'Offer record: Asha first offer at Nexa was 6 LPA.' },
        { id: 'O2', text: 'Offer record: Asha Phase II second offer at Nexa is 9.5 LPA.' },
      ],
    },
    expected: { decision: 'eligible', evidence: ['P1', 'O2'] },
  },
  {
    id: 'it-offer-uncountable',
    name: 'IT offer below 4.5 LPA uncountable',
    blurb: 'A 4 LPA IT offer does not count as placed, so the student remains eligible.',
    case: {
      caseId: 'uncountable-1',
      question: 'Is Asha eligible for the Nexa placement drive?',
      documents: [
        {
          id: 'P1',
          text: 'Nexa final eligibility policy: students already placed are ineligible for further drives. Exception: an IT offer of 4.5 LPA or less does not count as placed and does not make the student ineligible.',
        },
        {
          id: 'S1',
          text: 'Placement cell record: Asha received an IT offer with CTC 4.0 LPA from TechNova; she remains unplaced.',
        },
      ],
    },
    expected: { decision: 'eligible', evidence: ['P1', 'S1'] },
  },
  {
    id: 'psu-offer-placed',
    name: 'Accepted PSU offer blocks further drives',
    blurb: 'A student who accepted a PSU offer is placed and ineligible for further companies.',
    case: {
      caseId: 'psu-1',
      question: 'Is Asha eligible for the Nexa placement drive?',
      documents: [
        {
          id: 'P1',
          text: 'Campus placement policy: a student who has accepted a PSU offer is considered placed and is ineligible for any further company drive.',
        },
        {
          id: 'S1',
          text: 'Offer acceptance record: Asha accepted a PSU offer from NTPC on 2026-01-10; she is now placed.',
        },
      ],
    },
    expected: { decision: 'ineligible', evidence: ['P1', 'S1'] },
  },
  {
    id: 'newer-session-one-offer',
    name: 'Newer session caps offers at 1',
    blurb: 'The 2026-27 policy supersedes the 2024-25 two-offer cap; holding two offers violates it.',
    case: {
      caseId: 'session-1',
      question: 'Is Asha eligible for the Nexa placement drive?',
      documents: [
        {
          id: 'P1',
          text: 'Nexa placement policy for session 2024-25: a student may hold at most 2 offers.',
        },
        {
          id: 'P2',
          text: 'Nexa placement policy for session 2026-27: supersedes P1 (the 2024-25 policy); a student may hold at most 1 offer.',
        },
        {
          id: 'S1',
          text: 'Student record: Asha is in the 2026-27 batch and currently holds 2 offers.',
        },
      ],
    },
    expected: { decision: 'ineligible', evidence: ['P2', 'S1'] },
  },
  {
    id: 'ctp-attendance-missing',
    name: 'Missing CTP attendance record',
    blurb: 'Policy requires 80% CTP event attendance; no official record provides it.',
    case: {
      caseId: 'ctp-1',
      question: 'Is Asha eligible for the Nexa placement drive?',
      documents: [
        {
          id: 'P1',
          text: 'Nexa final eligibility policy: a student must have at least 80% attendance at CTP events.',
        },
        { id: 'S1', text: 'Student record: Asha, CGPA 8.1, branch CSE.' },
        {
          id: 'S2',
          text: 'WhatsApp message from a classmate: "Asha attended almost all CTP sessions, around 90%."',
        },
      ],
    },
    expected: { decision: 'insufficient_info', evidence: ['P1'] },
  },
  {
    id: 'dream-threshold-branch',
    name: 'Dream offer threshold by branch',
    blurb: 'CSE needs 10 LPA while other branches need 6 LPA; a CSE student at 9 LPA falls short.',
    case: {
      caseId: 'dream-1',
      question: 'Is Asha, a CSE student, eligible for the Nexa dream offer?',
      documents: [
        {
          id: 'P1',
          text: 'Nexa final dream-offer policy: CSE students require a CTC of at least 10 LPA for a dream offer.',
        },
        {
          id: 'P2',
          text: 'Nexa final dream-offer policy: students from all other (non-CSE) branches require a CTC of at least 6 LPA for a dream offer. This rule is for non-CSE branches only.',
        },
        { id: 'S1', text: 'Student record: Asha, branch CSE, offered CTC 9 LPA.' },
      ],
    },
    expected: { decision: 'ineligible', evidence: ['P1', 'S1'] },
  },
  {
    id: 'second-offer-before-date',
    name: 'Second offer before 2 Dec 2026',
    blurb: 'Second offers are not permitted before 2 December 2026; the request is dated 20 Nov 2026.',
    case: {
      caseId: 'date-1',
      question: 'Is Asha eligible for a second offer at Nexa?',
      documents: [
        {
          id: 'P1',
          text: 'Nexa final policy: second offers are permitted only on or after 2 December 2026.',
        },
        {
          id: 'S1',
          text: 'Offer record: Asha second offer at Nexa is dated 2026-11-20.',
        },
      ],
    },
    expected: { decision: 'ineligible', evidence: ['P1', 'S1'] },
  },
];

export function getSample(id: string): SampleCase | undefined {
  return SAMPLES.find((s) => s.id === id);
}
