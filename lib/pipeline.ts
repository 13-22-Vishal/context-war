import { normalize } from './normalize';
import { prepass } from './prepass';
import {
  callGemini,
  getFallbackModel,
  getPrimaryModel,
  isGeminiError,
  REQUEST_TIMEOUT_MS,
} from './llm';
import { coerceVerdict, validate } from './validate';
import { coerceExtraction } from './extract';
import { evaluate } from './evaluate';
import {
  buildExtractionPrompt,
  buildUserPrompt,
  EXTRACTION_SYSTEM_RULES,
  SYSTEM_RULES,
} from '@/prompts';
import { DIRECT_RESPONSE_SCHEMA, EXTRACTION_RESPONSE_SCHEMA } from './schemas';
import type {
  AgentRun,
  Doc,
  EvaluationResult,
  Extraction,
  ModelVerdict,
  PipelineResult,
  StrictResponse,
} from './types';

/** Total model calls: extraction plus at most two direct-decision retries. */
const MAX_ATTEMPTS = 3;

/**
 * Hard overall budget. The route's maxDuration is 30s; leaving ~2s for
 * normalization, validation, fallback construction and framework overhead.
 */
const TOTAL_BUDGET_MS = 28_000;
const MIN_ATTEMPT_MS = 1_000;

/** Extraction JSON is much larger than a direct verdict. */
const EXTRACTION_MAX_TOKENS = 4096;
const DIRECT_MAX_TOKENS = 300;

function withCaseId(caseId: string, strict: StrictResponse): StrictResponse {
  const id = caseId.trim();
  if (!id) return { decision: strict.decision, evidence: strict.evidence };
  return { case_id: id, decision: strict.decision, evidence: strict.evidence };
}

/** Documented fallback: cite the first existing document ID when one exists. */
export function fallbackResponse(docs: Pick<Doc, 'id'>[], caseId = ''): StrictResponse {
  return withCaseId(caseId, {
    decision: 'insufficient_info',
    evidence: docs.length ? [docs[0].id] : [],
  });
}

function logAttempt(
  attempt: number,
  model: string,
  status: string,
  durationMs: number,
  result: string,
): void {
  console.info(
    `[context-war] attempt ${attempt}/${MAX_ATTEMPTS} model=${model} status=${status} duration=${durationMs}ms result=${result}`,
  );
}

function errorStatus(err: unknown): string {
  if (!isGeminiError(err)) return 'error';
  return err.status === null ? err.kind : String(err.status);
}

function errorDuration(err: unknown): number {
  return isGeminiError(err) ? err.durationMs : 0;
}

function isAuthError(err: unknown): boolean {
  return isGeminiError(err) && (err.status === 401 || err.status === 403);
}

function isFatalDirectError(
  err: unknown,
  model: string,
  primary: string,
  fallback: string,
): boolean {
  if (!isGeminiError(err)) return false;
  if (err.status === 401 || err.status === 403) return true;

  const hasFallback = !!fallback && fallback !== primary;
  if (err.status === 400 || err.status === 404) {
    return !hasFallback || model !== primary;
  }
  return false;
}

function verdictFromEvaluation(
  evaluation: EvaluationResult,
  extraction: Extraction,
): ModelVerdict {
  const ignored = new Map<string, string>();
  for (const item of extraction.ignored) ignored.set(item.docId, item.reason);
  for (const item of evaluation.dropped) {
    if (!ignored.has(item.docId)) ignored.set(item.docId, item.reason);
  }

  return {
    decision: evaluation.strict.decision,
    evidence: evaluation.strict.evidence,
    ignored: Array.from(ignored.entries()).map(([id, reason]) => ({ id, reason })),
    chain: extraction.supersessions.map(
      (s) => `${s.oldDocId} -> ${s.newDocId}${s.reason ? `: ${s.reason}` : ''}`,
    ),
  };
}

/**
 * Two-step pipeline:
 *  1. ONE Gemini extraction call -> rules/facts/supersessions/ignored.
 *  2. Deterministic evaluation in lib/evaluate.ts.
 *
 * If extraction is invalid or empty, fall back to the old direct-decision
 * prompt. The extraction call is attempt 1; direct fallback uses attempts 2-3.
 */
export async function runPipeline(payload: unknown): Promise<PipelineResult> {
  const normalization = normalize(payload);
  const prep = prepass(normalization.docs);
  const run: AgentRun = {
    verdict: null,
    prepass: prep,
    attempts: 0,
    usedFallback: false,
    usedDirectFallback: false,
    extraction: null,
    evaluation: null,
    warnings: [...normalization.issues],
  };
  const knownIds = normalization.docs.map((d) => d.id);
  const primary = getPrimaryModel();
  const fallback = getFallbackModel();
  const hasFallback = !!fallback && fallback !== primary;
  const deadline = Date.now() + TOTAL_BUDGET_MS;

  const finishFallback = (): PipelineResult => {
    run.usedFallback = true;
    const strict = fallbackResponse(normalization.docs, normalization.caseId);
    if (!strict.evidence.length) {
      console.warn('context-war: no documents available for fallback evidence');
    }
    return { strict, run, normalization };
  };

  if (!normalization.docs.length) {
    run.warnings.push('no documents: cannot extract rules or facts');
    return finishFallback();
  }

  if (!process.env.GEMINI_API_KEY) {
    run.warnings.push('GEMINI_API_KEY is not set');
    console.warn(
      `[context-war] model=${primary} status=skipped reason=GEMINI_API_KEY is not set`,
    );
    return finishFallback();
  }

  const extractionPrompt = buildExtractionPrompt(
    normalization.question,
    normalization.docs,
    prep,
  );

  // Step 1: one structured extraction call.
  const extractionRemaining = deadline - Date.now();
  if (extractionRemaining >= MIN_ATTEMPT_MS) {
    const timeoutMs = Math.min(REQUEST_TIMEOUT_MS, extractionRemaining);
    run.attempts = 1;

    try {
      const result = await callGemini({
        systemRules: EXTRACTION_SYSTEM_RULES,
        userPrompt: extractionPrompt,
        model: primary,
        timeoutMs,
        responseSchema: EXTRACTION_RESPONSE_SCHEMA,
        maxOutputTokens: EXTRACTION_MAX_TOKENS,
      });

      const coerced = coerceExtraction(result.data, knownIds);
      if (coerced) {
        const evaluation = evaluate(
          coerced.extraction,
          normalization.docs,
          prep,
          normalization.question,
        );
        run.extraction = coerced.extraction;
        run.evaluation = evaluation;
        run.verdict = verdictFromEvaluation(evaluation, coerced.extraction);
        if (coerced.issues.length) {
          run.warnings.push(...coerced.issues.map((issue) => `extraction: ${issue}`));
        }
        logAttempt(
          1,
          result.model,
          String(result.status),
          result.durationMs,
          'extracted',
        );
        return {
          strict: withCaseId(normalization.caseId, evaluation.strict),
          run,
          normalization,
        };
      }

      logAttempt(
        1,
        result.model,
        String(result.status),
        result.durationMs,
        'invalid_extraction',
      );
      run.warnings.push('extraction invalid or empty; using direct-decision fallback');
    } catch (err) {
      logAttempt(1, primary, errorStatus(err), errorDuration(err), 'error');
      run.warnings.push(
        `extraction attempt failed (${errorStatus(err)}); using direct-decision fallback`,
      );
      if (isAuthError(err)) return finishFallback();
    }
  } else {
    run.warnings.push('extraction skipped: time budget exhausted');
  }

  // Step 1 fallback: old direct-decision prompt, attempts 2-3.
  run.usedDirectFallback = true;
  const directPrompt = buildUserPrompt(
    normalization.question,
    normalization.docs,
    prep,
  );

  for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining < MIN_ATTEMPT_MS) {
      run.warnings.push(`attempt ${attempt}: skipped, time budget exhausted`);
      console.warn(
        `[context-war] attempt ${attempt}/${MAX_ATTEMPTS} skipped: time budget exhausted`,
      );
      break;
    }

    const model = hasFallback ? fallback : primary;
    const timeoutMs = Math.min(REQUEST_TIMEOUT_MS, remaining);
    run.attempts = attempt;

    try {
      const result = await callGemini({
        systemRules: SYSTEM_RULES,
        userPrompt: directPrompt,
        model,
        timeoutMs,
        responseSchema: DIRECT_RESPONSE_SCHEMA,
        maxOutputTokens: DIRECT_MAX_TOKENS,
      });
      const raw = coerceVerdict(result.data);

      if (!raw) {
        logAttempt(
          attempt,
          result.model,
          String(result.status),
          result.durationMs,
          'malformed',
        );
        run.warnings.push(`attempt ${attempt}: malformed direct-decision output`);
        continue;
      }

      const clean = validate(raw, knownIds, prep);
      if (clean) {
        run.verdict = clean;
        logAttempt(
          attempt,
          result.model,
          String(result.status),
          result.durationMs,
          'direct_valid',
        );
        return {
          strict: withCaseId(normalization.caseId, {
            decision: clean.decision,
            evidence: clean.evidence,
          }),
          run,
          normalization,
        };
      }

      logAttempt(
        attempt,
        result.model,
        String(result.status),
        result.durationMs,
        'invalid_evidence',
      );
      run.warnings.push(`attempt ${attempt}: no valid evidence IDs after cleaning`);
    } catch (err) {
      logAttempt(attempt, model, errorStatus(err), errorDuration(err), 'error');
      run.warnings.push(`attempt ${attempt}: model error (${errorStatus(err)})`);
      if (isFatalDirectError(err, model, primary, fallback)) break;
    }
  }

  return finishFallback();
}
