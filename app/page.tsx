'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { SAMPLES } from '@/lib/samples';
import { scoreDecision } from '@/lib/scoring';
import type {
  Decision,
  EvaluationResult,
  Extraction,
  RuleOp,
} from '@/lib/types';

interface StrictResponse {
  case_id?: string;
  decision: Decision;
  evidence: string[];
}

interface ExplainResponse {
  strict: StrictResponse;
  verdict: {
    decision: Decision;
    evidence: string[];
    ignored: { id: string; reason: string }[];
    chain: string[];
  } | null;
  extraction?: Extraction | null;
  evaluation?: EvaluationResult | null;
  error?: string;
}

type CopyFeedback = { id: string; ok: boolean } | null;

const DEMO_SAMPLE = SAMPLES[0];
const GITHUB_URL = 'https://github.com/13-22-Vishal/context-war';

const API_SAMPLE_REQUEST = `{
  "case_id": "demo-1",
  "question": "Is Asha eligible for the Nexa placement drive?",
  "documents": [
    {
      "id": "D1",
      "text": "Nexa official placement policy: CGPA >= 7.0 and no active backlogs."
    },
    {
      "id": "D3",
      "text": "Student record: Asha, CGPA 7.2."
    },
    {
      "id": "D4",
      "text": "Registrar record: Asha has no active backlogs."
    }
  ]
}`;

const API_SAMPLE_RESPONSE = `{
  "case_id": "demo-1",
  "decision": "eligible",
  "evidence": ["D1", "D3", "D4"]
}`;

const BASIC_SAMPLE_IDS = new Set([
  'demo',
  'draft-ignored',
  'correction-flip',
  'chat-ignored',
  'conflict',
  'missing-record',
]);

const BASIC_SAMPLES = SAMPLES.filter((s) => BASIC_SAMPLE_IDS.has(s.id));
const RULE_SAMPLES = SAMPLES.filter((s) => !BASIC_SAMPLE_IDS.has(s.id));

const HOW_IT_WORKS: {
  step: string;
  title: string;
  description: string;
  icon: 'read' | 'resolve' | 'decide';
}[] = [
  {
    step: '01',
    title: 'Read policy + records',
    description:
      'Extracts structured rules and facts from policies, student records, corrections, and messages in one pass.',
    icon: 'read',
  },
  {
    step: '02',
    title: 'Resolve drafts, corrections, unofficial messages',
    description:
      'Drops drafts, superseded versions, and chats so only official, current records carry weight.',
    icon: 'resolve',
  },
  {
    step: '03',
    title: 'Decide + cite the smallest proof set',
    description:
      'Evaluates every active rule, catches conflicts, and returns the smallest set of records that proves the decision.',
    icon: 'decide',
  },
];

const DECISION_META: Record<
  Decision,
  { label: string; card: string; border: string; word: string; badge: string }
> = {
  eligible: {
    label: 'Eligible',
    card: 'bg-[#ECFDF5]',
    border: 'border-[#A7F3D0]',
    word: 'text-[#059669]',
    badge: 'bg-white/80 text-[#065F46]',
  },
  ineligible: {
    label: 'Ineligible',
    card: 'bg-[#FEF2F2]',
    border: 'border-[#FECACA]',
    word: 'text-[#DC2626]',
    badge: 'bg-white/80 text-[#991B1B]',
  },
  insufficient_info: {
    label: 'Insufficient info',
    card: 'bg-[#FFFBEB]',
    border: 'border-[#FDE68A]',
    word: 'text-[#D97706]',
    badge: 'bg-white/80 text-[#92400E]',
  },
};

const FIELD_LABELS: Record<string, string> = {
  cgpa: 'CGPA',
  ctc_lpa: 'CTC',
  offer_count: 'offer count',
  placed_status: 'placement status',
  accepted_psu_offer: 'PSU offer acceptance',
  attendance_pct: 'attendance',
  offer_date: 'offer date',
  second_offer_date: 'second offer date',
  date: 'date',
  branch: 'branch',
  backlogs: 'backlogs',
  gap_years: 'gap years',
  tenth_pct: 'class 10 percentage',
  twelfth_pct: 'class 12 percentage',
  registered: 'registration status',
  grad_year: 'graduation year',
  phase: 'phase',
};

const OP_WORDS: Record<RuleOp, string> = {
  '>=': 'at least',
  '>': 'more than',
  '<=': 'at most',
  '<': 'less than',
  '==': 'equal to',
  '!=': 'anything other than',
  in: 'one of',
  not_in: 'not one of',
  ratio_gte: 'at least',
  exists: 'present',
  count_lte: 'at most',
};

const STATUS_STYLES: Record<string, string> = {
  pass: 'bg-[#ECFDF5] text-[#047857]',
  violated: 'bg-[#FEF2F2] text-[#B91C1C]',
  missing: 'bg-[#FFFBEB] text-[#B45309]',
  conflict: 'bg-[#FFFBEB] text-[#B45309]',
};

function prettyField(field: string): string {
  const key = field.trim().toLowerCase();
  if (FIELD_LABELS[key]) return FIELD_LABELS[key];
  const semester = key.match(/^semester_cgpa_?(\d+)$/);
  if (semester) return `semester ${semester[1]} CGPA`;
  return key.replace(/_/g, ' ');
}

function formatWithUnit(value: string, unit: string, label: string): string {
  const u = unit.trim();
  const lower = u.toLowerCase();
  if (!u || lower === 'count' || lower === 'boolean' || lower === 'bool' || lower === 'date') {
    return value;
  }
  if (lower === label.toLowerCase()) return value;
  return `${value} ${u}`;
}

function formatRuleTarget(rule: { op: RuleOp; value: string; unit: string }, label: string): string {
  if (rule.op === 'in' || rule.op === 'not_in') {
    try {
      const parsed: unknown = JSON.parse(rule.value);
      if (Array.isArray(parsed) && parsed.length) {
        return parsed.map((item) => String(item)).join(', ');
      }
    } catch {
      // Fall through to the raw value.
    }
  }
  return formatWithUnit(rule.value, rule.unit, label);
}

function plainReason(explain: ExplainResponse | null, strict: StrictResponse): string {
  const evaluation = explain?.evaluation;
  if (evaluation) {
    const results = evaluation.ruleResults ?? [];

    if (strict.decision === 'ineligible') {
      const violated = results.find((r) => r.status === 'violated');
      if (violated) {
        const label = prettyField(violated.rule.field);
        if (violated.rule.op === 'ratio_gte') {
          const actual = violated.fact
            ? formatWithUnit(violated.fact.value, violated.fact.unit, label)
            : 'below target';
          return `${label} was ${actual}, short of the required ${violated.rule.value}× comparison.`;
        }
        if (violated.rule.op === 'exists') {
          return `A required ${label} record is missing.`;
        }
        const actual = violated.fact
          ? formatWithUnit(violated.fact.value, violated.fact.unit, label)
          : 'not met';
        const required = formatRuleTarget(violated.rule, label);
        const op = OP_WORDS[violated.rule.op] ?? violated.rule.op;
        return `${label} was ${actual}; the policy requires ${op} ${required}.`;
      }
    }

    if (strict.decision === 'insufficient_info') {
      const missing = results.find((r) => r.status === 'missing');
      if (missing) {
        return `Missing required information: ${prettyField(missing.rule.field)}.`;
      }
      const conflict = results.find((r) => r.status === 'conflict');
      if (conflict) {
        const label = prettyField(conflict.rule.field);
        if (conflict.conflictRules?.length) {
          return `Two official policies conflict about ${label}, with no later correction.`;
        }
        return `Official records conflict about ${label}, with no later correction.`;
      }
      if (!results.length) return 'No active policy rule applies to this case.';
    }

    if (strict.decision === 'eligible' && results.length) {
      if (results.length === 1) return 'The active policy rule is satisfied.';
      return `All ${results.length} active policy rules are satisfied.`;
    }

    const raw = evaluation.reason
      ?.replace(/^(eligible|ineligible|insufficient_info):\s*/i, '')
      .trim();
    if (raw) {
      const sentence = raw.charAt(0).toUpperCase() + raw.slice(1);
      return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
    }
  }

  if (strict.decision === 'eligible') return 'The student meets the policy requirements.';
  if (strict.decision === 'ineligible') return 'The student does not meet the policy requirements.';
  return 'There is not enough official information to decide.';
}

function extractDocTexts(payload: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!payload || typeof payload !== 'object') return out;
  const record = payload as Record<string, unknown>;
  let docs: unknown =
    record.documents ?? record.docs ?? record.records ?? record.items ?? record.context;
  if (typeof docs === 'string') {
    try {
      docs = JSON.parse(docs);
    } catch {
      return out;
    }
  }
  if (!Array.isArray(docs)) return out;

  for (const item of docs) {
    if (!item || typeof item !== 'object') continue;
    const doc = item as Record<string, unknown>;
    const id = [doc.id, doc.docId, doc.doc_id].find(
      (value): value is string => typeof value === 'string' && value.trim().length > 0,
    );
    const text = [doc.text, doc.content, doc.body, doc.message].find(
      (value): value is string => typeof value === 'string',
    );
    if (id && text !== undefined) out[id.trim()] = text;
  }
  return out;
}

function shortLabel(text: string | undefined): string {
  if (!text) return '';
  const words = text.trim().replace(/\s+/g, ' ').split(' ').filter(Boolean);
  if (!words.length) return '';
  const first = words.slice(0, 4).join(' ').replace(/[:;,.]+$/, '');
  return words.length > 4 ? `${first}…` : first;
}

function Spinner({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg
      className={`animate-spin motion-reduce:animate-none ${className}`}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeOpacity="0.25" strokeWidth="4" />
      <path
        d="M22 12a10 10 0 0 1-10 10"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
      />
    </svg>
  );
}

function ShieldCheckIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3 5 6v6c0 4.2 2.9 7.6 7 9 4.1-1.4 7-4.8 7-9V6l-7-3Z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

function StepIcon({ kind }: { kind: 'read' | 'resolve' | 'decide' }) {
  if (kind === 'read') {
    return (
      <svg
        className="h-5 w-5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15.5H6.5A2.5 2.5 0 0 0 4 21V5.5Z" />
        <path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20" />
        <path d="M8 7.5h7M8 11h5" />
      </svg>
    );
  }
  if (kind === 'resolve') {
    return (
      <svg
        className="h-5 w-5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M4 5h16l-6 7.2V19l-4 2v-8.8L4 5Z" />
      </svg>
    );
  }
  return (
    <svg
      className="h-5 w-5"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="5" y="4" width="14" height="17" rx="2" />
      <path d="M9 4.5h6v3H9z" />
      <path d="m9 14 2 2 4-4" />
    </svg>
  );
}

function CopyIcon({ className = 'h-3.5 w-3.5' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function CheckIcon({ className = 'h-3.5 w-3.5' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

function GitHubIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .5C5.65.5.5 5.65.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2.17c-3.2.7-3.88-1.36-3.88-1.36-.53-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.23-1.28-5.23-5.7 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.8 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.43-2.69 5.41-5.25 5.69.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      className={`h-4 w-4 shrink-0 text-[#64748B] transition-transform duration-200 motion-reduce:transition-none ${
        open ? 'rotate-180' : ''
      }`}
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
    >
      <path
        fillRule="evenodd"
        d="M5.23 7.21a.75.75 0 011.06.02L10 11.17l3.71-3.94a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function CopyButton({
  copyId,
  text,
  disabled = false,
  feedback,
  onCopy,
}: {
  copyId: string;
  text: string;
  disabled?: boolean;
  feedback: CopyFeedback;
  onCopy: (id: string, text: string) => Promise<void>;
}) {
  const state = feedback?.id === copyId ? (feedback.ok ? 'copied' : 'failed') : 'idle';
  const label = state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy';

  return (
    <button
      type="button"
      onClick={() => void onCopy(copyId, text)}
      disabled={disabled || !text}
      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-[#0F172A] shadow-sm transition-colors hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5] disabled:cursor-not-allowed disabled:opacity-40"
    >
      {state === 'copied' ? (
        <CheckIcon className="h-3.5 w-3.5 text-[#059669]" />
      ) : (
        <CopyIcon className="h-3.5 w-3.5" />
      )}
      {label}
    </button>
  );
}

function ToggleSection({
  id,
  label,
  open,
  onToggle,
  children,
}: {
  id: string;
  label: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="soft-card overflow-hidden rounded-xl">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-4 rounded-xl px-5 py-4 text-left text-sm font-semibold text-[#0F172A] transition-colors hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#4F46E5]"
      >
        <span>{label}</span>
        <Chevron open={open} />
      </button>
      {open ? (
        <div id={id} className="border-t border-slate-100 px-5 py-5">
          {children}
        </div>
      ) : null}
    </div>
  );
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the legacy path when clipboard permission is denied.
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

function useScrollReveal() {
  useEffect(() => {
    const nodes = Array.from(document.querySelectorAll<HTMLElement>('.reveal'));
    if (!nodes.length) return;

    if (typeof IntersectionObserver === 'undefined') {
      nodes.forEach((node) => node.classList.add('is-visible'));
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            observer.unobserve(entry.target);
          }
        });
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.08 },
    );

    nodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, []);
}

export default function Home() {
  const [selectedSampleId, setSelectedSampleId] = useState(DEMO_SAMPLE.id);
  const [caseJson, setCaseJson] = useState(() => JSON.stringify(DEMO_SAMPLE.case, null, 2));
  const [strict, setStrict] = useState<StrictResponse | null>(null);
  const [explain, setExplain] = useState<ExplainResponse | null>(null);
  const [docTexts, setDocTexts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [showReasoning, setShowReasoning] = useState(false);
  const [showEditor, setShowEditor] = useState(false);
  const [showApi, setShowApi] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback>(null);

  const inFlightRef = useRef(false);
  const preloadStartedRef = useRef(false);

  useScrollReveal();

  const activeSample = useMemo(
    () => SAMPLES.find((sample) => sample.id === selectedSampleId) ?? null,
    [selectedSampleId],
  );

  const score = useMemo(() => {
    if (!strict || !activeSample?.expected) return null;
    return scoreDecision(activeSample.expected, {
      decision: strict.decision,
      evidence: strict.evidence,
    });
  }, [strict, activeSample]);

  const executeCase = useCallback(
    async (payloadOverride?: unknown) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      setLoading(true);
      setError(null);
      setStrict(null);
      setExplain(null);
      setDocTexts({});
      setCopyFeedback(null);
      setShowReasoning(false);
      setShowApi(false);

      try {
        let payload: unknown;
        if (payloadOverride !== undefined) {
          payload = payloadOverride;
        } else {
          if (!caseJson.trim()) throw new Error('Paste a case JSON or load an example first.');
          try {
            payload = JSON.parse(caseJson);
          } catch (err) {
            throw new Error(
              `Invalid case JSON: ${err instanceof Error ? err.message : 'could not parse input'}`,
            );
          }
        }

        const texts = extractDocTexts(payload);
        const res = await fetch('/api/context-war/explain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error(`Request failed with status ${res.status}.`);

        let data: ExplainResponse;
        try {
          data = (await res.json()) as ExplainResponse;
        } catch {
          throw new Error('The API returned invalid JSON.');
        }
        if (data.error) throw new Error(data.error);

        setDocTexts(texts);
        setStrict(data.strict);
        setExplain(data);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Something went wrong.');
      } finally {
        inFlightRef.current = false;
        setLoading(false);
      }
    },
    [caseJson],
  );

  useEffect(() => {
    if (preloadStartedRef.current) return;
    preloadStartedRef.current = true;
    void executeCase(DEMO_SAMPLE.case);
  }, [executeCase]);

  function handleSampleChange(event: React.ChangeEvent<HTMLSelectElement>) {
    const sample = SAMPLES.find((item) => item.id === event.target.value);
    if (!sample) {
      setSelectedSampleId('');
      return;
    }
    setSelectedSampleId(sample.id);
    setCaseJson(JSON.stringify(sample.case, null, 2));
    setShowReasoning(false);
    setShowEditor(false);
    setShowApi(false);
    setCopyFeedback(null);
    void executeCase(sample.case);
  }

  function handleCaseEdit(value: string) {
    setCaseJson(value);
    if (selectedSampleId) setSelectedSampleId('');
  }

  async function handleCopy(id: string, text: string) {
    const ok = await copyToClipboard(text);
    setCopyFeedback({ id, ok });
    window.setTimeout(() => {
      setCopyFeedback((current) => (current && current.id === id ? null : current));
    }, 1600);
  }

  const meta = strict ? DECISION_META[strict.decision] : null;
  const reason = strict ? plainReason(explain, strict) : '';
  const ignored = explain?.verdict?.ignored ?? [];
  const chain = explain?.verdict?.chain ?? [];
  const ruleResults = explain?.evaluation?.ruleResults ?? [];
  const facts = explain?.extraction?.facts ?? [];
  const apiResponseText = strict ? JSON.stringify(strict, null, 2) : '';

  return (
    <div id="top" className="min-h-screen bg-[#F8FAFC] text-[#0F172A]">
      <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/85 backdrop-blur supports-[backdrop-filter]:bg-white/70">
        <nav
          aria-label="Primary"
          className="mx-auto flex h-14 max-w-[1000px] items-center justify-between gap-3 px-4 sm:px-8"
        >
          <a
            href="#top"
            aria-label="Placement Proof"
            className="inline-flex shrink-0 items-center gap-2 rounded-lg py-1 text-sm font-bold tracking-tight text-[#0F172A] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5]"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#4F46E5] text-white shadow-sm">
              <ShieldCheckIcon className="h-4 w-4" />
            </span>
            <span className="hidden min-[360px]:inline">Placement Proof</span>
          </a>
          <div className="flex items-center gap-3 text-xs font-medium text-[#64748B] sm:gap-7 sm:text-sm">
            <a
              href="#how-it-works"
              className="whitespace-nowrap rounded py-1 transition-colors hover:text-[#0F172A] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5]"
            >
              How it works
            </a>
            <a
              href="#demo"
              className="rounded py-1 transition-colors hover:text-[#0F172A] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5]"
            >
              Demo
            </a>
            <a
              href="#api"
              className="rounded py-1 transition-colors hover:text-[#0F172A] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5]"
            >
              API
            </a>
          </div>
        </nav>
      </header>

      <main>
        {/* Hero */}
        <section className="relative overflow-hidden">
          <div className="hero-gradient pointer-events-none absolute inset-0" aria-hidden="true" />
          <div className="relative mx-auto flex max-w-[1000px] flex-col items-center px-5 pb-20 pt-20 text-center sm:px-8 sm:pb-28 sm:pt-28">
            <div
              className="reveal inline-flex items-center gap-2 rounded-full border border-indigo-100 bg-white/80 px-3 py-1 text-xs font-semibold text-[#4F46E5] shadow-sm"
              style={{ transitionDelay: '0ms' }}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[#4F46E5]" aria-hidden="true" />
              Placement Proof
            </div>
            <h1
              className="reveal mt-6 max-w-4xl text-4xl font-bold tracking-tight text-[#0F172A] sm:text-5xl lg:text-6xl"
              style={{ transitionDelay: '60ms' }}
            >
              Decide eligibility. Cite only the records that prove it.
            </h1>
            <p
              className="reveal mt-5 max-w-2xl text-base leading-relaxed text-[#64748B] sm:text-lg"
              style={{ transitionDelay: '120ms' }}
            >
              An evidence-first agent that turns placement policy packets into a clear decision and
              a minimal set of proof.
            </p>
            <div
              className="reveal mt-8 flex w-full flex-col items-center justify-center gap-3 sm:w-auto sm:flex-row"
              style={{ transitionDelay: '180ms' }}
            >
              <a
                href="#demo"
                className="inline-flex w-full items-center justify-center rounded-xl bg-[#4F46E5] px-6 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[#4338CA] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5] focus-visible:ring-offset-2 sm:w-auto"
              >
                Try it live
              </a>
              <a
                href="#api"
                className="inline-flex w-full items-center justify-center rounded-xl border border-slate-200 bg-white px-6 py-3 text-sm font-semibold text-[#0F172A] shadow-sm transition-colors hover:border-slate-300 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5] focus-visible:ring-offset-2 sm:w-auto"
              >
                View API
              </a>
            </div>
          </div>
        </section>

        {/* How it works */}
        <section
          id="how-it-works"
          aria-labelledby="how-it-works-title"
          className="scroll-mt-20 border-t border-slate-200/70 bg-white/50"
        >
          <div className="mx-auto max-w-[1000px] px-5 py-16 sm:px-8 sm:py-24">
            <div className="reveal max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#4F46E5]">
                How it works
              </p>
              <h2
                id="how-it-works-title"
                className="mt-2 text-3xl font-bold tracking-tight text-[#0F172A] sm:text-4xl"
              >
                From messy packets to a minimal proof set.
              </h2>
              <p className="mt-3 text-base leading-relaxed text-[#64748B]">
                Three focused steps keep every decision grounded in official, current records.
              </p>
            </div>
            <div className="mt-10 grid gap-5 md:grid-cols-3">
              {HOW_IT_WORKS.map((item, index) => (
                <div
                  key={item.step}
                  className="reveal h-full"
                  style={{ transitionDelay: `${index * 90}ms` }}
                >
                  <article className="card-lift soft-card flex h-full flex-col rounded-xl p-6">
                    <div className="flex items-center justify-between gap-4">
                      <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#EEF2FF] text-[#4F46E5]">
                        <StepIcon kind={item.icon} />
                      </span>
                      <span className="font-mono text-xs font-semibold text-[#64748B]">
                        {item.step}
                      </span>
                    </div>
                    <h3 className="mt-5 text-base font-semibold leading-snug text-[#0F172A]">
                      {item.title}
                    </h3>
                    <p className="mt-2 text-sm leading-relaxed text-[#64748B]">
                      {item.description}
                    </p>
                  </article>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Live demo */}
        <section id="demo" aria-labelledby="demo-title" className="scroll-mt-20">
          <div className="mx-auto max-w-[1000px] px-5 py-16 sm:px-8 sm:py-24">
            <div className="reveal max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#4F46E5]">
                Live demo
              </p>
              <h2
                id="demo-title"
                className="mt-2 text-3xl font-bold tracking-tight text-[#0F172A] sm:text-4xl"
              >
                See the proof, not just the verdict.
              </h2>
              <p className="mt-3 text-base leading-relaxed text-[#64748B]">
                The demo case is preloaded and run automatically. Pick another example or edit the
                raw JSON to test your own packet.
              </p>
            </div>

            <div className="reveal mt-8" style={{ transitionDelay: '80ms' }}>
              <div className="soft-card rounded-xl p-4 sm:p-6">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1">
                    <label htmlFor="example-select" className="sr-only">
                      Load example
                    </label>
                    <select
                      id="example-select"
                      value={selectedSampleId}
                      onChange={handleSampleChange}
                      disabled={loading}
                      className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-medium text-[#0F172A] shadow-sm transition-colors hover:border-slate-300 focus:border-[#4F46E5] focus:outline-none focus:ring-2 focus:ring-[#4F46E5] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <option value="">Load example…</option>
                      <optgroup label="Basics">
                        {BASIC_SAMPLES.map((sample) => (
                          <option key={sample.id} value={sample.id}>
                            {sample.name}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Policy rules">
                        {RULE_SAMPLES.map((sample) => (
                          <option key={sample.id} value={sample.id}>
                            {sample.name}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={() => void executeCase()}
                    disabled={loading || !caseJson.trim()}
                    className="inline-flex min-w-[112px] items-center justify-center gap-2 rounded-xl bg-[#4F46E5] px-6 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[#4338CA] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {loading ? (
                      <>
                        <Spinner />
                        Running…
                      </>
                    ) : (
                      'Run'
                    )}
                  </button>
                </div>

                <div className="mt-5 min-h-[244px]">
                  {loading ? (
                    <div
                      className="flex min-h-[244px] flex-col items-center justify-center rounded-xl border border-slate-200 bg-[#F8FAFC] p-8 text-center"
                      role="status"
                      aria-live="polite"
                      aria-busy="true"
                    >
                      <Spinner className="h-7 w-7 text-[#4F46E5]" />
                      <p className="mt-3 text-sm text-[#64748B]">Checking the records…</p>
                    </div>
                  ) : null}

                  {!loading && error ? (
                    <div
                      role="alert"
                      className="flex min-h-[244px] flex-col justify-center rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-6 sm:p-8"
                    >
                      <p className="text-sm font-semibold text-[#991B1B]">Could not run the case</p>
                      <p className="mt-1 text-sm leading-relaxed text-[#7F1D1D]">{error}</p>
                      <button
                        type="button"
                        onClick={() => void executeCase()}
                        className="mt-4 inline-flex w-fit items-center rounded-lg border border-[#FCA5A5] bg-white px-3 py-2 text-xs font-semibold text-[#991B1B] transition-colors hover:bg-[#FEE2E2] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#DC2626]"
                      >
                        Try again
                      </button>
                    </div>
                  ) : null}

                  {!loading && !error && strict && meta ? (
                    <section
                      className={`decision-enter flex min-h-[244px] flex-col justify-center rounded-xl border p-6 shadow-[0_12px_32px_-20px_rgba(15,23,42,0.25)] sm:p-8 ${meta.card} ${meta.border}`}
                      role="status"
                      aria-live="polite"
                      aria-atomic="true"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#334155]">
                          Decision
                        </p>
                        {score ? (
                          <span
                            title={
                              score.valid
                                ? `Expected ${score.expectedDecision} [${score.expectedEvidence.join(', ')}]; got ${score.submittedDecision} [${score.submittedEvidence.join(', ')}].`
                                : 'Invalid response — 0 pts.'
                            }
                            className={`shrink-0 rounded-full px-3 py-1 text-xs font-semibold shadow-sm ${meta.badge}`}
                          >
                            {score.valid ? `${score.points} / 100 pts` : '0 / 100 pts'}
                          </span>
                        ) : null}
                      </div>

                      <h3
                        className={`mt-2 text-4xl font-extrabold tracking-tight sm:text-5xl ${meta.word}`}
                      >
                        {meta.label}
                      </h3>
                      <p className="mt-3 max-w-2xl text-base leading-relaxed text-[#0F172A]">
                        {reason}
                      </p>

                      {strict.evidence.length ? (
                        <div className="mt-6">
                          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[#475569]">
                            Evidence
                          </p>
                          <div className="mt-2.5 flex flex-wrap gap-2">
                            {strict.evidence.map((id, index) => {
                              const fullText = docTexts[id] ?? '';
                              const label = shortLabel(fullText);
                              return (
                                <span
                                  key={id}
                                  title={fullText || id}
                                  style={{ animationDelay: `${index * 60}ms` }}
                                  className="evidence-chip inline-flex max-w-full cursor-default items-center gap-1.5 rounded-full bg-white/85 px-3 py-1.5 text-xs font-medium text-[#0F172A] shadow-sm ring-1 ring-black/5"
                                >
                                  <span className="font-mono font-semibold">{id}</span>
                                  {label ? (
                                    <>
                                      <span className="text-[#64748B]">·</span>
                                      <span className="max-w-[190px] truncate sm:max-w-[300px]">
                                        {label}
                                      </span>
                                    </>
                                  ) : null}
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      ) : null}
                    </section>
                  ) : null}

                  {!loading && !error && !strict ? (
                    <div className="flex min-h-[244px] flex-col items-center justify-center rounded-xl border border-slate-200 bg-[#F8FAFC] p-8 text-center">
                      <p className="text-sm text-[#64748B]">
                        Load an example or edit the case JSON, then run the agent.
                      </p>
                    </div>
                  ) : null}
                </div>
              </div>

              <div className="mt-4 space-y-3">
                <ToggleSection
                  id="reasoning-panel"
                  label="Show reasoning"
                  open={showReasoning}
                  onToggle={() => setShowReasoning((value) => !value)}
                >
                  {explain && !explain.error ? (
                    <div className="space-y-6 text-sm">
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#64748B]">
                          Ignored records
                        </p>
                        {ignored.length ? (
                          <ul className="mt-2.5 space-y-2">
                            {ignored.map((item) => (
                              <li key={item.id} className="leading-relaxed text-[#0F172A]">
                                <span className="font-mono text-xs font-semibold text-[#4F46E5]">
                                  {item.id}
                                </span>
                                <span className="text-[#64748B]"> — </span>
                                {item.reason}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="mt-2 text-[#64748B]">No records ignored.</p>
                        )}
                      </div>

                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#64748B]">
                          Rule checks
                        </p>
                        {ruleResults.length ? (
                          <>
                            <ul className="mt-2.5 space-y-3">
                              {ruleResults.map((result) => (
                                <li
                                  key={result.rule.id}
                                  className="rounded-lg border border-slate-100 bg-[#F8FAFC] px-3.5 py-3"
                                >
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                    <span
                                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                                        STATUS_STYLES[result.status] ??
                                        'bg-slate-100 text-[#475569]'
                                      }`}
                                    >
                                      {result.status}
                                    </span>
                                    <span className="font-mono text-xs font-semibold text-[#64748B]">
                                      {result.rule.id}
                                    </span>
                                    <span className="text-[#0F172A]">
                                      {result.rule.field} {result.rule.op} {result.rule.value}
                                      {result.rule.unit ? ` ${result.rule.unit}` : ''}
                                    </span>
                                    <span className="text-xs text-[#64748B]">
                                      ({result.rule.docId})
                                    </span>
                                  </div>
                                  {result.fact ? (
                                    <p className="mt-1 text-xs leading-relaxed text-[#64748B]">
                                      Fact:{' '}
                                      <span className="font-mono font-semibold text-[#475569]">
                                        {result.fact.docId}
                                      </span>{' '}
                                      · {result.fact.subject}.{result.fact.field} ={' '}
                                      {result.fact.value}
                                      {result.fact.unit ? ` ${result.fact.unit}` : ''}
                                    </p>
                                  ) : null}
                                </li>
                              ))}
                            </ul>
                            {explain.evaluation?.reason ? (
                              <p className="mt-3 text-xs leading-relaxed text-[#64748B]">
                                {explain.evaluation.reason}
                              </p>
                            ) : null}
                          </>
                        ) : (
                          <p className="mt-2 text-[#64748B]">No active rules were evaluated.</p>
                        )}
                      </div>

                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#64748B]">
                          Extracted facts
                        </p>
                        {facts.length ? (
                          <ul className="mt-2.5 space-y-2">
                            {facts.map((fact, index) => (
                              <li
                                key={`${fact.docId}-${fact.field}-${index}`}
                                className="leading-relaxed text-[#0F172A]"
                              >
                                <span className="font-mono text-xs font-semibold text-[#4F46E5]">
                                  {fact.docId}
                                </span>{' '}
                                {fact.subject}.{fact.field} = {fact.value}
                                {fact.unit ? ` ${fact.unit}` : ''}
                                {!fact.official ? (
                                  <span className="ml-1 text-xs text-[#64748B]">(unofficial)</span>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="mt-2 text-[#64748B]">No facts extracted.</p>
                        )}
                      </div>

                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#64748B]">
                          Supersession chain
                        </p>
                        {chain.length ? (
                          <ul className="mt-2.5 space-y-2">
                            {chain.map((item, index) => (
                              <li key={index} className="leading-relaxed text-[#0F172A]">
                                {item}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="mt-2 text-[#64748B]">No superseded records.</p>
                        )}
                      </div>
                    </div>
                  ) : (
                    <p className="text-sm text-[#64748B]">Run a case to see the reasoning.</p>
                  )}
                </ToggleSection>

                <ToggleSection
                  id="editor-panel"
                  label="Edit case JSON"
                  open={showEditor}
                  onToggle={() => setShowEditor((value) => !value)}
                >
                  <label htmlFor="case-json" className="sr-only">
                    Case JSON
                  </label>
                  <textarea
                    id="case-json"
                    value={caseJson}
                    onChange={(event) => handleCaseEdit(event.target.value)}
                    spellCheck={false}
                    rows={14}
                    placeholder='{ "question": "...", "documents": [...] }'
                    className="w-full resize-y rounded-lg border border-slate-200 bg-[#F8FAFC] p-4 font-mono text-xs leading-relaxed text-[#0F172A] transition-colors focus:border-[#4F46E5] focus:outline-none focus:ring-2 focus:ring-[#4F46E5]"
                  />
                </ToggleSection>

                <ToggleSection
                  id="api-panel"
                  label="API response"
                  open={showApi}
                  onToggle={() => setShowApi((value) => !value)}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="font-mono text-xs font-medium text-[#64748B]">
                      POST /api/context-war
                    </span>
                    <CopyButton
                      copyId="api-response"
                      text={apiResponseText}
                      disabled={!strict}
                      feedback={copyFeedback}
                      onCopy={handleCopy}
                    />
                  </div>
                  <pre
                    className={`mt-3 max-h-80 overflow-auto rounded-lg bg-[#0F172A] p-4 text-xs leading-relaxed ${
                      strict ? 'text-slate-100' : 'text-slate-400'
                    }`}
                  >
                    {strict ? apiResponseText : 'Run a case to see the API response.'}
                  </pre>
                </ToggleSection>
              </div>
            </div>
          </div>
        </section>

        {/* API */}
        <section
          id="api"
          aria-labelledby="api-title"
          className="scroll-mt-20 border-t border-slate-200/70 bg-white/50"
        >
          <div className="mx-auto max-w-[1000px] px-5 py-16 sm:px-8 sm:py-24">
            <div className="reveal max-w-2xl">
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#4F46E5]">
                API
              </p>
              <h2
                id="api-title"
                className="mt-2 text-3xl font-bold tracking-tight text-[#0F172A] sm:text-4xl"
              >
                One endpoint. Strict JSON.
              </h2>
              <p className="mt-3 text-base leading-relaxed text-[#64748B]">
                Post a case packet and receive the decision with the smallest set of records that
                proves it.
              </p>
            </div>

            <div
              className="reveal mt-8 flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4"
              style={{ transitionDelay: '60ms' }}
            >
              <span className="rounded-lg bg-[#EEF2FF] px-2.5 py-1 font-mono text-xs font-bold text-[#4F46E5]">
                POST
              </span>
              <code className="font-mono text-sm font-medium text-[#0F172A]">
                /api/context-war
              </code>
              <span className="ml-auto text-xs text-[#64748B]">HTTP 200 · strict JSON</span>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-2">
              <div className="reveal h-full min-w-0" style={{ transitionDelay: '120ms' }}>
                <div className="card-lift soft-card flex h-full min-w-0 flex-col overflow-hidden rounded-xl">
                  <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
                    <span className="text-xs font-semibold uppercase tracking-[0.14em] text-[#64748B]">
                      Request
                    </span>
                    <CopyButton
                      copyId="api-sample-request"
                      text={API_SAMPLE_REQUEST}
                      feedback={copyFeedback}
                      onCopy={handleCopy}
                    />
                  </div>
                  <pre className="flex-1 min-w-0 overflow-auto bg-[#0F172A] p-4 font-mono text-xs leading-relaxed text-slate-100 sm:p-5">
                    <code>{API_SAMPLE_REQUEST}</code>
                  </pre>
                </div>
              </div>

              <div className="reveal h-full min-w-0" style={{ transitionDelay: '180ms' }}>
                <div className="card-lift soft-card flex h-full min-w-0 flex-col overflow-hidden rounded-xl">
                  <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3">
                    <span className="text-xs font-semibold uppercase tracking-[0.14em] text-[#64748B]">
                      Response
                    </span>
                    <CopyButton
                      copyId="api-sample-response"
                      text={API_SAMPLE_RESPONSE}
                      feedback={copyFeedback}
                      onCopy={handleCopy}
                    />
                  </div>
                  <pre className="flex-1 min-w-0 overflow-auto bg-[#0F172A] p-4 font-mono text-xs leading-relaxed text-slate-100 sm:p-5">
                    <code>{API_SAMPLE_RESPONSE}</code>
                  </pre>
                </div>
              </div>
            </div>

            <div className="reveal mt-6 flex flex-wrap gap-x-6 gap-y-2 text-sm text-[#475569]">
              <span className="inline-flex items-center gap-2">
                <CheckIcon className="h-4 w-4 text-[#4F46E5]" />
                No sign-in
              </span>
              <span className="inline-flex items-center gap-2">
                <CheckIcon className="h-4 w-4 text-[#4F46E5]" />
                Strict JSON
              </span>
              <span className="inline-flex items-center gap-2">
                <CheckIcon className="h-4 w-4 text-[#4F46E5]" />
                1-5 distinct IDs
              </span>
            </div>
            <p className="reveal mt-3 text-xs leading-relaxed text-[#64748B]">
              Send the case ID as <code className="font-mono">case_id</code>,{' '}
              <code className="font-mono">caseId</code>, or <code className="font-mono">id</code>.
              When provided, it is echoed back as <code className="font-mono">case_id</code>.
            </p>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1000px] flex-col gap-5 px-5 py-10 text-sm text-[#64748B] sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <div>
            <p className="font-semibold text-[#0F172A]">Placement Proof</p>
            <p className="mt-1">Built with Next.js, Tailwind CSS, and the Gemini API.</p>
          </div>
          <div className="flex flex-col gap-3 sm:items-end">
            <p>Built for the Context War challenge</p>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex w-fit items-center gap-2 rounded-lg font-medium text-[#0F172A] underline-offset-4 transition-colors hover:text-[#4F46E5] hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5]"
            >
              <GitHubIcon className="h-4 w-4" />
              GitHub
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
