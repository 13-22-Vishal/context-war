/**
 * Pipeline fallback tests with a mocked Gemini fetch. No network calls.
 *
 * Usage: npm run test:fallback
 */

import { runPipeline } from '../lib/pipeline';
import type { PipelineResult } from '../lib/types';

const realError = console.error;
let failures = 0;

function check(label: string, condition: boolean) {
  if (condition) {
    console.log(`  ok  ${label}`);
  } else {
    failures++;
    realError(`  FAIL ${label}`);
  }
}

const TEST_KEY = 'test-secret-key-do-not-log';
process.env.GEMINI_API_KEY = TEST_KEY;
process.env.GEMINI_MODEL = 'primary-model';
process.env.GEMINI_FALLBACK_MODEL = 'fallback-model';

interface CapturedRequest {
  url: string;
  body: Record<string, any>;
  headers: Record<string, string>;
}

type MockResult =
  | { kind: 'json'; data: unknown; status?: number }
  | { kind: 'text'; text: string; status?: number }
  | { kind: 'raw'; text: string; status: number };

let requests: CapturedRequest[] = [];
let queue: MockResult[] = [];
let cursor = 0;

function jsonResponse(obj: unknown): MockResult {
  return { kind: 'json', data: obj };
}

function rawText(text: string, status = 200): MockResult {
  return { kind: 'raw', text, status };
}

function geminiEnvelope(text: string) {
  return { candidates: [{ content: { parts: [{ text }] } }] };
}

const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((value, key) => {
    headers[key] = value;
  });
  requests.push({ url, body, headers });

  const next = queue[cursor] ?? rawText('', 500);
  cursor += 1;
  const status = next.kind === 'text' ? next.status ?? 200 : next.kind === 'json' ? next.status ?? 200 : next.status;
  const ok = status >= 200 && status < 300;

  return {
    ok,
    status,
    async json() {
      if (next.kind === 'json') return geminiEnvelope(JSON.stringify(next.data));
      if (next.kind === 'text') return geminiEnvelope(next.text);
      return {};
    },
    async text() {
      if (next.kind === 'raw' || next.kind === 'text') return next.text;
      return JSON.stringify(next.data);
    },
  } as unknown as Response;
};

(globalThis as unknown as { fetch: typeof fetch }).fetch = fakeFetch as typeof fetch;

// Capture pipeline logs so we can assert the API key never appears.
const capturedLogs: string[] = [];
const capturedErrorLogs: string[] = [];
const realInfo = console.info;
const realWarn = console.warn;
console.info = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
console.warn = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
console.error = (...args: unknown[]) => {
  const line = args.map(String).join(' ');
  capturedLogs.push(line);
  capturedErrorLogs.push(line);
};

function reset(mocks: MockResult[]) {
  requests = [];
  queue = mocks;
  cursor = 0;
}

const demoPayload = {
  question: 'Is Asha eligible for the Nexa placement drive?',
  documents: [
    { id: 'D1', text: 'Nexa official placement policy: CGPA >= 7.0.' },
    { id: 'D3', text: 'Student record: Asha, CGPA 7.2.' },
  ],
};

const emptyExtraction = { rules: [], facts: [], supersessions: [], ignored: [] };

const eligibleExtraction = {
  rules: [
    {
      id: 'R1',
      docId: 'D1',
      field: 'cgpa',
      op: '>=',
      value: '7.0',
      unit: 'CGPA',
      appliesTo: 'Nexa',
      active: true,
      note: '',
    },
  ],
  facts: [
    { docId: 'D3', subject: 'Asha', field: 'cgpa', value: '7.2', unit: 'CGPA', official: true },
  ],
  supersessions: [],
  ignored: [],
};

function schemaProps(request: CapturedRequest): string[] {
  const schema = request.body?.generationConfig?.responseSchema;
  return Object.keys(schema?.properties ?? {});
}

async function main() {
  // 1. Empty extraction -> direct-decision fallback succeeds on attempt 2.
  {
    reset([
      jsonResponse(emptyExtraction),
      jsonResponse({ decision: 'eligible', evidence: ['D1', 'D3'] }),
    ]);
    const result: PipelineResult = await runPipeline(demoPayload);
    check('empty extraction: falls back to direct decision', result.run.usedDirectFallback === true);
    check('empty extraction: strict decision from direct path', result.strict.decision === 'eligible');
    check(
      'empty extraction: strict evidence from direct path',
      JSON.stringify(result.strict.evidence) === JSON.stringify(['D1', 'D3']),
    );
    check('empty extraction: 2 model calls', requests.length === 2);
    check('empty extraction: attempt 1 uses primary model', requests[0].url.includes('/primary-model:'));
    check('empty extraction: attempt 2 uses fallback model', requests[1].url.includes('/fallback-model:'));
    check(
      'empty extraction: attempt 1 requests extraction schema',
      schemaProps(requests[0]).includes('rules') &&
        requests[0].body.generationConfig.maxOutputTokens === 4096,
    );
    check(
      'empty extraction: attempt 2 requests direct schema',
      schemaProps(requests[1]).includes('decision') &&
        !schemaProps(requests[1]).includes('rules') &&
        requests[1].body.generationConfig.maxOutputTokens === 300,
    );
  }

  // 2. Malformed extraction JSON -> direct fallback.
  {
    reset([
      { kind: 'text', text: 'this is not json' },
      jsonResponse({ decision: 'ineligible', evidence: ['D1'] }),
    ]);
    const result = await runPipeline(demoPayload);
    check('malformed extraction: falls back to direct decision', result.run.usedDirectFallback === true);
    check('malformed extraction: direct decision used', result.strict.decision === 'ineligible');
    check('malformed extraction: 2 model calls', requests.length === 2);
  }

  // 3. Direct fallback retries malformed/validation failures, then final fallback.
  {
    reset([
      jsonResponse(emptyExtraction),
      { kind: 'text', text: 'not json' },
      jsonResponse({ decision: 'eligible', evidence: ['NOPE'] }),
    ]);
    const result = await runPipeline(demoPayload);
    check('all attempts fail: final fallback used', result.run.usedFallback === true);
    check('all attempts fail: attempts counted', result.run.attempts === 3);
    check('all attempts fail: 3 model calls', requests.length === 3);
    check(
      'all attempts fail: documented fallback response',
      result.strict.decision === 'insufficient_info' &&
        JSON.stringify(result.strict.evidence) === JSON.stringify(['D1']),
    );
    check(
      'all attempts fail: attempts 2 and 3 use fallback model',
      requests[1].url.includes('/fallback-model:') && requests[2].url.includes('/fallback-model:'),
    );
  }

  // 4. 401 on extraction stops immediately (no direct fallback call).
  {
    reset([rawText('unauthorized', 401)]);
    const result = await runPipeline(demoPayload);
    check('auth failure: no further model calls', requests.length === 1);
    check('auth failure: final fallback response', result.strict.decision === 'insufficient_info');
    check('auth failure: usedFallback set', result.run.usedFallback === true);
    check('auth failure: direct fallback not marked', result.run.usedDirectFallback === false);
  }

  // 5. 429 on extraction -> direct fallback on the fallback model.
  {
    reset([
      rawText('rate limited', 429),
      jsonResponse({ decision: 'eligible', evidence: ['D1', 'D3'] }),
    ]);
    const result = await runPipeline(demoPayload);
    check('429 extraction: direct fallback succeeds', result.strict.decision === 'eligible');
    check('429 extraction: fallback model used on attempt 2', requests[1].url.includes('/fallback-model:'));
    check('429 extraction: 2 model calls', requests.length === 2);
  }

  // 6. Thinking config 400 retries the same attempt without thinkingConfig.
  {
    reset([
      rawText('Invalid JSON payload: Unknown name "thinkingConfig"', 400),
      jsonResponse({
        rules: [
          {
            id: 'R1',
            docId: 'D1',
            field: 'cgpa',
            op: '>=',
            value: '7.0',
            unit: 'CGPA',
            appliesTo: 'Nexa',
            active: true,
            note: '',
          },
        ],
        facts: [
          {
            docId: 'D3',
            subject: 'Asha',
            field: 'cgpa',
            value: '7.2',
            unit: 'CGPA',
            official: true,
          },
        ],
        supersessions: [],
        ignored: [],
      }),
    ]);
    const result = await runPipeline(demoPayload);
    check('thinking retry: extraction succeeds', result.strict.decision === 'eligible');
    check('thinking retry: usedDirectFallback false', result.run.usedDirectFallback === false);
    check('thinking retry: attempts still 1', result.run.attempts === 1);
    check('thinking retry: 2 HTTP calls', requests.length === 2);
    check(
      'thinking retry: first request had thinkingConfig',
      requests[0].body.generationConfig.thinkingConfig?.thinkingBudget === 0,
    );
    check(
      'thinking retry: retry omitted thinkingConfig',
      requests[1].body.generationConfig.thinkingConfig === undefined,
    );
  }

  // 7. No documents -> empty evidence, no model calls.
  {
    reset([]);
    const result = await runPipeline({ question: 'Anything?', documents: [] });
    check(
      'no documents: insufficient_info with empty evidence',
      result.strict.decision === 'insufficient_info' && result.strict.evidence.length === 0,
    );
    check('no documents: no model calls', requests.length === 0);
  }

  // 8. Strict response shape omits case_id when the payload has none.
  {
    reset([
      jsonResponse({
        rules: [
          {
            id: 'R1',
            docId: 'D1',
            field: 'cgpa',
            op: '>=',
            value: '7.0',
            appliesTo: 'Nexa',
            active: true,
          },
        ],
        facts: [
          { docId: 'D3', subject: 'Asha', field: 'cgpa', value: '6.5', official: true },
        ],
        supersessions: [],
        ignored: [],
      }),
    ]);
    const result = await runPipeline(demoPayload);
    check(
      'strict shape: omits case_id when absent',
      JSON.stringify(Object.keys(result.strict).sort()) === JSON.stringify(['decision', 'evidence']),
    );
    check('strict shape: violated rule -> ineligible', result.strict.decision === 'ineligible');
  }

  // 9. Key normalization, header placement, and endpoint shape.
  {
    process.env.GEMINI_API_KEY = `\r\n"  ${TEST_KEY}  "\r\n`;
    reset([
      jsonResponse(emptyExtraction),
      jsonResponse({ decision: 'eligible', evidence: ['D1', 'D3'] }),
    ]);
    const result = await runPipeline(demoPayload);
    check(
      'key normalization: surrounding quotes and newlines stripped',
      requests[0].headers['x-goog-api-key'] === TEST_KEY,
    );
    check(
      'key normalization: key sent only in x-goog-api-key header',
      requests[0].url ===
        'https://generativelanguage.googleapis.com/v1beta/models/primary-model:generateContent' &&
        !requests[0].url.includes(TEST_KEY) &&
        !requests[0].url.includes('key='),
    );
    check('key normalization: request still succeeds', result.strict.decision === 'eligible');
    process.env.GEMINI_API_KEY = TEST_KEY;
  }

  // 10. Non-200 responses log status, a 300-char body preview, and key
  //     metadata without exposing the key.
  {
    const body = `${'E'.repeat(100)}${TEST_KEY}${'F'.repeat(400)}TAIL_SHOULD_NOT_BE_LOGGED`;
    const cappedPreview = body.slice(0, 300).split(TEST_KEY).join('[redacted]');
    const beyondCapped = body.slice(0, 301).split(TEST_KEY).join('[redacted]');
    const errorsBefore = capturedErrorLogs.length;

    reset([
      rawText(body, 429),
      jsonResponse({ decision: 'eligible', evidence: ['D1', 'D3'] }),
    ]);
    const result = await runPipeline(demoPayload);
    const newErrors = capturedErrorLogs.slice(errorsBefore);
    const log = newErrors.find((line) => line.includes('status=429')) ?? '';

    check('non-200 log: status logged via console.error', !!log);
    check(
      'non-200 log: body preview capped at 300 chars',
      log.includes(cappedPreview) && !log.includes(beyondCapped),
    );
    check(
      'non-200 log: key redacted from body preview',
      log.includes('[redacted]') && !log.includes(TEST_KEY),
    );
    check(
      'non-200 log: key length and first 4 chars only',
      log.includes(`keyLength=${TEST_KEY.length}`) &&
        log.includes(`keyPrefix=${TEST_KEY.slice(0, 4)}`) &&
        !log.includes('test-secret-key'),
    );
    check('non-200 log: request still falls back cleanly', result.strict.decision === 'eligible');
  }

  // 11. case_id aliases are accepted and echoed; absent case id is omitted.
  {
    const aliases: { key: 'case_id' | 'caseId' | 'id'; value: string }[] = [
      { key: 'case_id', value: 'snake-1' },
      { key: 'caseId', value: 'camel-1' },
      { key: 'id', value: 'plain-1' },
    ];

    for (const alias of aliases) {
      reset([jsonResponse(eligibleExtraction)]);
      const result = await runPipeline({ ...demoPayload, [alias.key]: alias.value });
      check(
        `case_id alias ${alias.key}: strict key order`,
        JSON.stringify(Object.keys(result.strict)) ===
          JSON.stringify(['case_id', 'decision', 'evidence']),
      );
      check(`case_id alias ${alias.key}: echoed`, result.strict.case_id === alias.value);
      check(`case_id alias ${alias.key}: decision intact`, result.strict.decision === 'eligible');
    }

    reset([rawText('unauthorized', 401)]);
    const fallbackResult = await runPipeline({ ...demoPayload, case_id: 'fallback-echo' });
    check(
      'case_id alias: echoed on final fallback',
      fallbackResult.strict.case_id === 'fallback-echo' && fallbackResult.run.usedFallback === true,
    );
  }

  // 12. The API key never appears in logs.
  {
    const joined = capturedLogs.join('\n');
    check('logs: API key never logged', !joined.includes(TEST_KEY) && !joined.includes('test-secret-key'));
    check('logs: attempt lines include model/status/duration', /model=primary-model/.test(joined) && /duration=\d+ms/.test(joined));
  }
}

main()
  .catch((err) => {
    realError(err);
    failures += 1;
  })
  .finally(() => {
    console.info = realInfo;
    console.warn = realWarn;
    console.error = realError;
    console.log(failures === 0 ? '\nAll fallback checks passed.' : `\n${failures} check(s) failed.`);
    process.exit(failures === 0 ? 0 : 1);
  });
