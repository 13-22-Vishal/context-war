import type { Doc, DocKind, Prepass, PrepassTag } from './types';

/**
 * Deterministic tagging hints. These are hints for the model and the
 * validator, never final truth: the model may disagree and that is fine.
 */

const CORRECTION_RE = /\b(correction to|corrects|replaces|supersedes|amends|revises)\b\s*(?:doc(?:ument)?\s*)?([A-Za-z]?[A-Za-z0-9_-]{0,11})/i;
const DRAFT_RE = /\b(draft|draft-only|unapproved|not\s+final|pending\s+approval|rumou?r|unverified|forwarded\s+message|unofficial)\b/i;
const APPROVED_RE = /\b(approved|ratified|in\s+effect|final)\b/i;
const NOT_APPROVED_RE = /\bnot\s+(?:yet\s+)?(?:approved|final|ratified)\b|\bpending\s+approval\b|\bawaiting\s+approval\b/i;
const CHAT_RE = /\b(whatsapp|telegram|slack|group\s?chat|chat\s+message|text\s+message|forwarded)\b/i;
const POLICY_RE = /\b(policy|criteria|eligibility|requirement|guideline|round\s*[01]|shortlist)\b/i;
const STUDENT_RE = /\b(transcripts?|cgpa|backlogs?|marksheets?|students?|resumes?|applied|cgpa\s*[:=]|grades?)\b/i;

function matchId(id: string, docIds: string[]): string | undefined {
  if (!id) return undefined;
  const bare = id.replace(/^[^A-Za-z0-9]+/, '').trim();
  return docIds.find((d) => d.toLowerCase() === bare.toLowerCase());
}

function classifyKind(text: string, extras: Record<string, unknown>): DocKind {
  const type = String(extras.type ?? extras.docType ?? '').toLowerCase();
  if (type.includes('policy')) return 'policy';
  if (type.includes('correction')) return 'correction';
  if (type.includes('chat') || type.includes('message')) return 'chat';
  if (type.includes('student') || type.includes('record')) return 'student_record';
  if (CORRECTION_RE.test(text)) return 'correction';
  if (CHAT_RE.test(text)) return 'chat';
  if (POLICY_RE.test(text)) return 'policy';
  if (STUDENT_RE.test(text)) return 'student_record';
  return 'other';
}

function isDraft(text: string, extras: Record<string, unknown>): boolean {
  const status = String(extras.status ?? '').toLowerCase();
  if (status.includes('draft') || status.includes('unverified') || extras.isOfficial === false) {
    return true;
  }
  // Approved language cancels draft language ("draft ... approved by dean"),
  // except explicit negations like "not yet approved" or "not final".
  if (!DRAFT_RE.test(text)) return false;
  if (NOT_APPROVED_RE.test(text)) return true;
  return !APPROVED_RE.test(text);
}

function explicitReplaceTarget(text: string, docIds: string[]): string | undefined {
  const m = text.match(CORRECTION_RE);
  if (!m) return undefined;
  return matchId(m[2], docIds);
}

/**
 * Tag each doc and mark:
 * - drafts (status "draft", isOfficial false, or draft/rumour language)
 * - docs superseded by a correction that names them (metadata or text)
 * - records replaced via a `replaces`/`references` metadata field
 */
export function prepass(docs: Doc[]): Prepass {
  const ids = docs.map((d) => d.id);
  const tags: PrepassTag[] = [];

  for (const doc of docs) {
    const kind = classifyKind(doc.text, doc.extras);
    tags.push({
      id: doc.id,
      kind,
      draft: isDraft(doc.text, doc.extras),
      note: '',
    });
  }

  for (const doc of docs) {
    const target =
      explicitReplaceTarget(doc.text, ids) ||
      matchId(String(doc.extras.replaces ?? doc.extras.references ?? ''), ids);
    if (!target || target === doc.id) continue;

    const tag = tags.find((t) => t.id === target);
    if (tag) {
      tag.supersededBy = doc.id;
      tag.note = `superseded by ${doc.id}`;
    }
    const self = tags.find((t) => t.id === doc.id);
    if (self) self.replaces = target;
  }

  const excludedIds = tags
    .filter((t) => t.draft || t.supersededBy || t.kind === 'chat')
    .map((t) => t.id);

  return { tags, excludedIds };
}
