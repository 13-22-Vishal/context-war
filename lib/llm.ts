export const DEFAULT_MODEL = 'gemini-3.1-flash-lite';
export const REQUEST_TIMEOUT_MS = 12_000;

const GEMINI_URL = (model: string) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

export type GeminiFailureKind = 'http' | 'timeout' | 'network';

export interface GeminiError extends Error {
  name: 'GeminiError';
  model: string;
  status: number | null;
  durationMs: number;
  kind: GeminiFailureKind;
}

export function isGeminiError(err: unknown): err is GeminiError {
  return (
    !!err &&
    typeof err === 'object' &&
    (err as { name?: unknown }).name === 'GeminiError'
  );
}

function geminiError(
  message: string,
  details: {
    model: string;
    status: number | null;
    durationMs: number;
    kind: GeminiFailureKind;
  },
): GeminiError {
  const err = new Error(message) as GeminiError;
  err.name = 'GeminiError';
  err.model = details.model;
  err.status = details.status;
  err.durationMs = details.durationMs;
  err.kind = details.kind;
  return err;
}

export interface GeminiOptions {
  systemRules: string;
  userPrompt: string;
  model: string;
  timeoutMs?: number;
  responseSchema?: unknown;
  maxOutputTokens?: number;
}

export interface GeminiResult {
  data: unknown;
  model: string;
  status: number;
  durationMs: number;
}

/** Models that rejected thinkingConfig; remember so we do not retry it. */
const modelsWithoutThinking = new Set<string>();

export function getPrimaryModel(): string {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;
}

export function getFallbackModel(): string {
  return process.env.GEMINI_FALLBACK_MODEL?.trim() || '';
}

function requestBody(opts: GeminiOptions, includeThinking: boolean) {
  const generationConfig: Record<string, unknown> = {
    temperature: 0,
    maxOutputTokens: opts.maxOutputTokens ?? 300,
    responseMimeType: 'application/json',
    responseSchema: opts.responseSchema,
  };
  if (includeThinking) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  return {
    systemInstruction: { parts: [{ text: opts.systemRules }] },
    contents: [{ role: 'user', parts: [{ text: opts.userPrompt }] }],
    generationConfig,
  };
}

async function post(
  body: unknown,
  opts: {
    apiKey: string;
    model: string;
    timeoutMs: number;
    started: number;
  },
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    Math.max(1, Math.floor(opts.timeoutMs)),
  );

  try {
    return await fetch(GEMINI_URL(opts.model), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': opts.apiKey,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      cache: 'no-store',
    });
  } catch (err) {
    const durationMs = Date.now() - opts.started;
    if (err instanceof Error && err.name === 'AbortError') {
      throw geminiError('model timeout', {
        model: opts.model,
        status: null,
        durationMs,
        kind: 'timeout',
      });
    }
    throw geminiError('model request failed', {
      model: opts.model,
      status: null,
      durationMs,
      kind: 'network',
    });
  } finally {
    clearTimeout(timer);
  }
}

function extractText(data: unknown): string {
  const candidates = (data as { candidates?: unknown })?.candidates;
  if (!Array.isArray(candidates)) return '';
  const parts = (candidates[0] as { content?: { parts?: unknown } })?.content?.parts;
  if (!Array.isArray(parts)) return '';

  return parts
    .map((part) =>
      part && typeof part === 'object' ? (part as Record<string, unknown>) : null,
    )
    .filter((part): part is Record<string, unknown> => part !== null)
    .filter((part) => typeof part.text === 'string' && part.thought !== true)
    .map((part) => part.text as string)
    .join('');
}

function parseJson(text: string): unknown {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return null;

  try {
    return JSON.parse(cleaned);
  } catch {
    // Some models wrap the object in a sentence or extra prose.
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function readApiKey(): string {
  const trimmed = process.env.GEMINI_API_KEY?.trim() ?? '';
  return trimmed
    .replace(/[\r\n]+/g, '')
    .replace(/^['"]+|['"]+$/g, '')
    .trim();
}

async function logNon200Response(
  res: Response,
  apiKey: string,
  model: string,
): Promise<string> {
  const detail = await res.text().catch(() => '');
  const preview = detail.slice(0, 300);
  const safePreview = apiKey ? preview.split(apiKey).join('[redacted]') : preview;
  console.error(
    `[context-war] gemini non-200 model=${model} status=${res.status} keyLength=${apiKey.length} keyPrefix=${apiKey.slice(0, 4)} body=${safePreview}`,
  );
  return detail;
}

function geminiHttpError(status: number, model: string, started: number): GeminiError {
  return geminiError(`Gemini API error ${status}`, {
    model,
    status,
    durationMs: Date.now() - started,
    kind: 'http',
  });
}

/**
 * Single Gemini attempt. Returns parsed JSON (possibly null when the output
 * is malformed) or throws a GeminiError carrying model/status/timing metadata.
 *
 * thinkingBudget: 0 is sent when supported. If Gemini rejects the thinking
 * config with a 400, the same attempt is retried once without it.
 */
export async function callGemini(opts: GeminiOptions): Promise<GeminiResult> {
  const apiKey = readApiKey();
  if (!apiKey) {
    throw geminiError('GEMINI_API_KEY is not set', {
      model: opts.model,
      status: null,
      durationMs: 0,
      kind: 'network',
    });
  }

  const started = Date.now();
  const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const includeThinking = !modelsWithoutThinking.has(opts.model);

  let res = await post(requestBody(opts, includeThinking), {
    apiKey,
    model: opts.model,
    timeoutMs,
    started,
  });

  if (res.status !== 200) {
    const detail = await logNon200Response(res, apiKey, opts.model);

    if (res.status === 400 && includeThinking && /thinking|unknown name/i.test(detail)) {
      const elapsed = Date.now() - started;
      console.warn(
        `[context-war] model=${opts.model} status=400 duration=${elapsed}ms thinking=unsupported; retrying without thinkingConfig`,
      );
      modelsWithoutThinking.add(opts.model);

      const remaining = timeoutMs - elapsed;
      if (remaining <= 0) {
        throw geminiError('model timeout', {
          model: opts.model,
          status: null,
          durationMs: elapsed,
          kind: 'timeout',
        });
      }

      res = await post(requestBody(opts, false), {
        apiKey,
        model: opts.model,
        timeoutMs: remaining,
        started,
      });
    } else {
      throw geminiHttpError(res.status, opts.model, started);
    }
  }

  if (res.status !== 200) {
    await logNon200Response(res, apiKey, opts.model);
    throw geminiHttpError(res.status, opts.model, started);
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw geminiError('Gemini response was not valid JSON', {
      model: opts.model,
      status: res.status,
      durationMs: Date.now() - started,
      kind: 'network',
    });
  }

  const text = extractText(data);
  return {
    data: text ? parseJson(text) : null,
    model: opts.model,
    status: res.status,
    durationMs: Date.now() - started,
  };
}
