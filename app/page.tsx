'use client';

import { useMemo, useState } from 'react';
import { SAMPLES } from '@/lib/samples';
import { scoreDecision } from '@/lib/scoring';
import type {
  Decision,
  EvaluationResult,
  Extraction,
  RuleOp,
} from '@/lib/types';

interface StrictResponse {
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

const DECISION_META: Record<
  Decision,
  { label: string; card: string; word: string; eyebrow: string; badge: string }
> = {
  eligible: {
    label: 'Eligible',
    card: 'bg-emerald-50',
    word: 'text-emerald-700',
    eyebrow: 'text-emerald-700/70',
    badge: 'bg-white/80 text-emerald-900',
  },
  ineligible: {
    label: 'Ineligible',
    card: 'bg-red-50',
    word: 'text-red-700',
    eyebrow: 'text-red-700/70',
    badge: 'bg-white/80 text-red-900',
  },
  insufficient_info: {
    label: 'Insufficient info',
    card: 'bg-amber-50',
    word: 'text-amber-800',
    eyebrow: 'text-amber-800/70',
    badge: 'bg-white/80 text-amber-900',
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
  pass: 'bg-emerald-50 text-emerald-700',
  violated: 'bg-red-50 text-red-700',
  missing: 'bg-amber-50 text-amber-800',
  conflict: 'bg-amber-50 text-amber-800',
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

    const raw = evaluation.reason?.replace(
      /^(eligible|ineligible|insufficient_info):\s*/i,
      '',
    ).trim();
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
  let docs: unknown = record.documents ?? record.docs ?? record.records ?? record.items ?? record.context;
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
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeOpacity="0.25" strokeWidth="4" />
      <path d="M22 12a10 10 0 0 1-10 10" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      className={`h-4 w-4 shrink-0 text-neutral-400 transition-transform ${open ? 'rotate-180' : ''}`}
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
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-2xl bg-white">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-4 rounded-2xl px-5 py-4 text-left text-sm font-medium text-neutral-800 transition-colors hover:text-neutral-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-300"
      >
        <span>{label}</span>
        <Chevron open={open} />
      </button>
      {open ? (
        <div id={id} className="px-5 pb-5">
          {children}
        </div>
      ) : null}
    </div>
  );
}

export default function Home() {
  const [selectedSampleId, setSelectedSampleId] = useState('');
  const [caseJson, setCaseJson] = useState('');
  const [strict, setStrict] = useState<StrictResponse | null>(null);
  const [explain, setExplain] = useState<ExplainResponse | null>(null);
  const [docTexts, setDocTexts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showReasoning, setShowReasoning] = useState(false);
  const [showEditor, setShowEditor] = useState(false);
  const [showApi, setShowApi] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  const activeSample = useMemo(
    () => SAMPLES.find((sample) => sample.id === selectedSampleId) ?? null,
    [selectedSampleId],
  );

  const score = useMemo(() => {
    if (!strict || !activeSample?.expected) return null;
    return scoreDecision(activeSample.expected, strict);
  }, [strict, activeSample]);

  const meta = strict ? DECISION_META[strict.decision] : null;
  const reason = strict ? plainReason(explain, strict) : '';

  async function runCase(payloadOverride?: unknown) {
    if (loading) return;
    setLoading(true);
    setError(null);
    setStrict(null);
    setExplain(null);
    setDocTexts({});
    setCopyState('idle');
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
      setLoading(false);
    }
  }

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
    setCopyState('idle');
    void runCase(sample.case);
  }

  function handleCaseEdit(value: string) {
    setCaseJson(value);
    if (selectedSampleId) setSelectedSampleId('');
  }

  async function copyApiResponse() {
    if (!strict) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(strict, null, 2));
      setCopyState('copied');
      window.setTimeout(() => setCopyState('idle'), 1600);
    } catch {
      setCopyState('failed');
      window.setTimeout(() => setCopyState('idle'), 1600);
    }
  }

  const ignored = explain?.verdict?.ignored ?? [];
  const chain = explain?.verdict?.chain ?? [];
  const ruleResults = explain?.evaluation?.ruleResults ?? [];
  const facts = explain?.extraction?.facts ?? [];

  return (
    <main
      className="min-h-screen bg-neutral-50 font-sans text-neutral-900 antialiased"
      style={{ colorScheme: 'light' }}
    >
      <div className="mx-auto w-full max-w-[720px] px-5 py-12 sm:px-8 sm:py-16">
        <header className="mb-10">
          <h1 className="text-2xl font-semibold tracking-tight text-neutral-900">Context War</h1>
          <p className="mt-1 text-base text-neutral-500">Campus Placement Qualification Agent</p>
          <p className="mt-4 max-w-lg text-sm leading-relaxed text-neutral-500">
            Decides whether a student qualifies for a campus placement drive and cites the records
            that prove it.
          </p>
        </header>

        <div className="space-y-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <label htmlFor="example-select" className="sr-only">
              Load example
            </label>
            <select
              id="example-select"
              value={selectedSampleId}
              onChange={handleSampleChange}
              disabled={loading}
              className="w-full min-w-0 flex-1 rounded-xl border-0 bg-white px-4 py-3 text-sm font-medium text-neutral-800 shadow-sm ring-1 ring-neutral-200/80 transition focus:outline-none focus:ring-2 focus:ring-neutral-400 disabled:cursor-not-allowed disabled:opacity-50"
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
            <button
              type="button"
              onClick={() => void runCase()}
              disabled={loading || !caseJson.trim()}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-neutral-900 px-6 py-3 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-neutral-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-400 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40"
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

          {error && !loading ? (
            <div role="alert" className="rounded-3xl bg-red-50 px-6 py-5 text-sm text-red-800">
              <p className="font-semibold">Could not run the case</p>
              <p className="mt-1 text-red-700">{error}</p>
            </div>
          ) : null}

          {loading ? (
            <section
              className="rounded-3xl bg-white px-8 py-16 text-center"
              aria-busy="true"
              aria-live="polite"
            >
              <Spinner className="mx-auto h-6 w-6 text-neutral-400" />
              <p className="mt-3 text-sm text-neutral-500">Checking the records…</p>
            </section>
          ) : null}

          {!loading && strict && meta ? (
            <section
              className={`rounded-3xl px-7 py-8 sm:px-10 sm:py-10 ${meta.card}`}
              role="status"
              aria-live="polite"
            >
              <div className="flex items-start justify-between gap-4">
                <p className={`text-xs font-semibold uppercase tracking-[0.18em] ${meta.eyebrow}`}>
                  Decision
                </p>
                {score ? (
                  <span
                    title={
                      score.valid
                        ? `Expected ${score.expectedDecision} [${score.expectedEvidence.join(', ')}]; got ${score.submittedDecision} [${score.submittedEvidence.join(', ')}].`
                        : 'Invalid response — 0 pts.'
                    }
                    className={`shrink-0 rounded-full px-3 py-1 text-xs font-semibold ${meta.badge}`}
                  >
                    {score.valid ? `${score.points} / 100 pts` : '0 / 100 pts'}
                  </span>
                ) : null}
              </div>

              <h2 className={`mt-2 text-4xl font-bold tracking-tight sm:text-5xl ${meta.word}`}>
                {meta.label}
              </h2>
              <p className="mt-3 max-w-xl text-base leading-relaxed text-neutral-700">{reason}</p>

              {strict.evidence.length ? (
                <div className="mt-7">
                  <p className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500">
                    Evidence
                  </p>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {strict.evidence.map((id) => {
                      const fullText = docTexts[id] ?? '';
                      const label = shortLabel(fullText);
                      return (
                        <span
                          key={id}
                          title={fullText || id}
                          className="inline-flex max-w-full cursor-default items-center gap-1.5 rounded-full bg-white/80 px-3 py-1.5 text-xs font-medium text-neutral-800 shadow-sm"
                        >
                          <span className="font-semibold">{id}</span>
                          {label ? (
                            <>
                              <span className="text-neutral-400">·</span>
                              <span className="max-w-[220px] truncate sm:max-w-[300px]">{label}</span>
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

          {!loading && !strict && !error ? (
            <section className="rounded-3xl bg-white px-8 py-16 text-center">
              <p className="text-sm text-neutral-400">
                Load an example or edit the case JSON, then run the agent.
              </p>
            </section>
          ) : null}

          <div className="space-y-2.5 pt-2">
            <ToggleSection
              id="reasoning-panel"
              label="Show reasoning"
              open={showReasoning}
              onToggle={() => setShowReasoning((value) => !value)}
            >
              {explain && !explain.error ? (
                <div className="space-y-5 pt-1 text-sm">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-400">
                      Ignored records
                    </p>
                    {ignored.length ? (
                      <ul className="mt-2 space-y-1.5">
                        {ignored.map((item) => (
                          <li key={item.id} className="text-neutral-700">
                            <span className="font-mono text-xs font-semibold text-neutral-500">
                              {item.id}
                            </span>{' '}
                            — {item.reason}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-2 text-neutral-400">No records ignored.</p>
                    )}
                  </div>

                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-400">
                      Rule checks
                    </p>
                    {ruleResults.length ? (
                      <>
                        <ul className="mt-2 space-y-2.5">
                          {ruleResults.map((result) => (
                            <li key={result.rule.id}>
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                                    STATUS_STYLES[result.status] ?? 'bg-neutral-100 text-neutral-600'
                                  }`}
                                >
                                  {result.status}
                                </span>
                                <span className="font-mono text-xs font-semibold text-neutral-500">
                                  {result.rule.id}
                                </span>
                                <span className="text-neutral-800">
                                  {result.rule.field} {result.rule.op} {result.rule.value}
                                  {result.rule.unit ? ` ${result.rule.unit}` : ''}
                                </span>
                                <span className="text-xs text-neutral-400">
                                  ({result.rule.docId})
                                </span>
                              </div>
                              {result.fact ? (
                                <p className="mt-0.5 text-xs text-neutral-500">
                                  Fact:{' '}
                                  <span className="font-mono font-semibold text-neutral-600">
                                    {result.fact.docId}
                                  </span>{' '}
                                  · {result.fact.subject}.{result.fact.field} = {result.fact.value}
                                  {result.fact.unit ? ` ${result.fact.unit}` : ''}
                                </p>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                        {explain.evaluation?.reason ? (
                          <p className="mt-3 text-xs text-neutral-400">
                            {explain.evaluation.reason}
                          </p>
                        ) : null}
                      </>
                    ) : (
                      <p className="mt-2 text-neutral-400">No active rules were evaluated.</p>
                    )}
                  </div>

                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-400">
                      Extracted facts
                    </p>
                    {facts.length ? (
                      <ul className="mt-2 space-y-1.5">
                        {facts.map((fact, index) => (
                          <li
                            key={`${fact.docId}-${fact.field}-${index}`}
                            className="text-neutral-700"
                          >
                            <span className="font-mono text-xs font-semibold text-neutral-500">
                              {fact.docId}
                            </span>{' '}
                            {fact.subject}.{fact.field} = {fact.value}
                            {fact.unit ? ` ${fact.unit}` : ''}
                            {!fact.official ? (
                              <span className="ml-1 text-xs text-neutral-400">(unofficial)</span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-2 text-neutral-400">No facts extracted.</p>
                    )}
                  </div>

                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-neutral-400">
                      Supersession chain
                    </p>
                    {chain.length ? (
                      <ul className="mt-2 space-y-1.5">
                        {chain.map((item, index) => (
                          <li key={index} className="text-neutral-700">
                            {item}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-2 text-neutral-400">No superseded records.</p>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-sm text-neutral-400">Run a case to see the reasoning.</p>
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
                className="w-full resize-y rounded-xl border-0 bg-neutral-50 p-4 font-mono text-xs leading-relaxed text-neutral-800 ring-1 ring-neutral-200 transition focus:outline-none focus:ring-2 focus:ring-neutral-400"
              />
            </ToggleSection>

            <ToggleSection
              id="api-panel"
              label="API response"
              open={showApi}
              onToggle={() => setShowApi((value) => !value)}
            >
              <div className="mb-3 flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-neutral-400">
                  POST /api/context-war
                </span>
                <button
                  type="button"
                  onClick={() => void copyApiResponse()}
                  disabled={!strict}
                  className="rounded-full bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-neutral-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-400 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {copyState === 'copied'
                    ? 'Copied'
                    : copyState === 'failed'
                      ? 'Copy failed'
                      : 'Copy'}
                </button>
              </div>
              <pre className="max-h-80 overflow-auto rounded-xl bg-neutral-100 p-4 text-xs leading-relaxed text-neutral-800">
                {strict
                  ? JSON.stringify(strict, null, 2)
                  : 'Run a case to see the API response.'}
              </pre>
            </ToggleSection>
          </div>
        </div>
      </div>
    </main>
  );
}
