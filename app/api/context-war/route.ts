import { NextResponse } from 'next/server';
import { fallbackResponse, runPipeline } from '@/lib/pipeline';
import { normalize } from '@/lib/normalize';
import type { StrictResponse } from '@/lib/types';

export const runtime = 'nodejs';
export const maxDuration = 30;

function strictJson(body: StrictResponse) {
  return NextResponse.json(body, { status: 200 });
}

export async function POST(request: Request) {
  let payload: unknown;

  try {
    payload = await request.json();
  } catch (err) {
    // No documents can be recovered from an unparseable body; still return
    // the strict two-key shape with HTTP 200 and log server-side only.
    console.warn(
      'context-war: could not parse request body',
      err instanceof Error ? err.message : err,
    );
    return strictJson(fallbackResponse([]));
  }

  try {
    const { strict } = await runPipeline(payload);
    return strictJson(strict);
  } catch (err) {
    // Never 500 and never leak diagnostics into the strict response.
    console.error(
      'context-war: unexpected pipeline failure',
      err instanceof Error ? err.message : err,
    );

    let docs: { id: string }[] = [];
    try {
      docs = normalize(payload).docs;
    } catch {
      // Keep the empty fallback if even normalization fails.
    }
    return strictJson(fallbackResponse(docs));
  }
}
