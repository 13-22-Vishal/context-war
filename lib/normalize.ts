import type { Doc, NormalizedCase } from './types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Pick the first field of `keys` that holds a non-empty string. */
function firstString(obj: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return '';
}

/** Parse stringified JSON payloads/documents, but leave plain strings alone. */
function maybeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

const DOC_KEYS = ['documents', 'docs', 'records', 'items', 'context'];

function isDocLike(value: Record<string, unknown>): boolean {
  return ['id', 'docId', 'doc_id', 'text', 'content', 'body', 'message'].some(
    (k) => k in value,
  );
}

function isDocsContainer(value: unknown): boolean {
  if (Array.isArray(value)) return true;
  if (!isRecord(value)) return false;
  if (isDocLike(value)) return true;
  const values = Object.values(value);
  return values.length > 0 && values.every((v) => typeof v === 'string' || isRecord(v));
}

function findDocs(src: Record<string, unknown>): { docs: unknown; key?: string } {
  for (const key of DOC_KEYS) {
    const value = maybeJson(src[key]);
    if (isDocsContainer(value)) return { docs: value, key };
  }
  return { docs: undefined };
}

function docEntries(value: unknown): { id: string; raw: unknown }[] {
  if (Array.isArray(value)) {
    return value.map((raw, i) => ({ id: `D${i + 1}`, raw }));
  }
  if (isRecord(value)) {
    if (isDocLike(value)) {
      return [
        {
          id: firstString(value, ['id', 'docId', 'doc_id']) || 'D1',
          raw: value,
        },
      ];
    }
    return Object.entries(value).map(([id, raw]) => ({ id, raw }));
  }
  return [];
}

const RESERVED = new Set([
  'id', 'docId', 'doc_id', 'text', 'content', 'body', 'message',
]);

function normalizeDoc(raw: unknown, fallbackId: string): Doc | null {
  if (typeof raw === 'string') {
    const text = raw.trim();
    return text ? { id: fallbackId, text, extras: {} } : null;
  }
  if (!isRecord(raw)) return null;

  const id = firstString(raw, ['id', 'docId', 'doc_id']) || fallbackId;
  const text = firstString(raw, ['text', 'content', 'body', 'message']);
  const extras: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!RESERVED.has(k) && v !== undefined) extras[k] = v;
  }
  return { id, text, extras };
}

function firstQuestion(src: Record<string, unknown>): string {
  const direct = firstString(src, ['question', 'query', 'prompt']);
  if (direct) return direct;

  for (const key of ['text', 'content', 'body', 'message']) {
    const value = src[key];
    if (typeof value === 'string' && value.trim() && !isRecord(maybeJson(value))) {
      return value.trim();
    }
  }
  return '';
}

/**
 * Tolerant input normalization: accepts key aliases, coerces bad fields,
 * dedupes document IDs and reports what it had to fix.
 */
export function normalize(input: unknown): NormalizedCase {
  const issues: string[] = [];
  let raw = maybeJson(input);

  // Unwrap common envelopes / JSON-string case text when the outer object
  // does not already expose a usable documents container.
  if (isRecord(raw)) {
    const outer = raw;
    if (!docEntries(findDocs(outer).docs).length) {
      for (const key of ['case', 'data', 'payload', 'input', 'text', 'content', 'body', 'message']) {
        const nested = maybeJson(outer[key]);
        if (isRecord(nested) && docEntries(findDocs(nested).docs).length) {
          raw = { ...outer, ...nested };
          break;
        }
      }
    }
  }

  if (!isRecord(raw)) {
    return { caseId: '', question: '', docs: [], issues: ['input is not an object'] };
  }

  const src = raw;
  const caseId = firstString(src, ['caseId', 'case_id', 'id']);
  const question = firstQuestion(src);
  if (!caseId) issues.push('missing caseId');
  if (!question) issues.push('missing question');

  const found = findDocs(src);
  if (found.key && found.key !== 'documents') {
    issues.push(`documents found under "${found.key}"`);
  }

  const entries = docEntries(found.docs);
  if (!entries.length) issues.push('missing or empty documents');

  const docs: Doc[] = [];
  const seen = new Set<string>();
  entries.forEach((entry, i) => {
    const doc = normalizeDoc(entry.raw, entry.id || `D${i + 1}`);
    if (!doc) {
      issues.push(`documents[${i}] is not a document, skipped`);
      return;
    }
    if (seen.has(doc.id)) {
      issues.push(`duplicate document id "${doc.id}", kept first occurrence`);
      return;
    }
    seen.add(doc.id);
    if (!doc.text) issues.push(`document "${doc.id}" has no text`);
    docs.push(doc);
  });

  return { caseId, question, docs, issues };
}
