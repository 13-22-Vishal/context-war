import { NextResponse } from 'next/server';
import { runPipeline } from '@/lib/pipeline';

export const runtime = 'nodejs';
export const maxDuration = 30;

/**
 * Debug route: returns the full reasoning trace (verdict, pre-pass tags,
 * ignored docs with reasons, supersession chain, pipeline warnings) and the
 * strict answer. The strict route (/api/context-war) returns only case_id
 * (when supplied), decision and evidence.
 */
export async function POST(request: Request) {
  try {
    const payload = await request.json();
    const { strict, run, normalization } = await runPipeline(payload);

    return NextResponse.json(
      {
        strict,
        verdict: run.verdict,
        prepass: run.prepass,
        normalization: {
          caseId: normalization.caseId,
          question: normalization.question,
          issues: normalization.issues,
        },
        attempts: run.attempts,
        usedFallback: run.usedFallback,
        usedDirectFallback: run.usedDirectFallback,
        extraction: run.extraction,
        evaluation: run.evaluation,
        warnings: run.warnings,
      },
      { status: 200 },
    );
  } catch (err) {
    console.warn(
      'context-war/explain: request failed',
      err instanceof Error ? err.message : err,
    );
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'error' },
      { status: 200 },
    );
  }
}
