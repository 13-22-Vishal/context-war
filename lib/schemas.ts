/** Gemini response schemas. Kept out of the transport layer so both paths
 * (structured extraction and direct-decision fallback) are explicit. */

export const DIRECT_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    decision: {
      type: 'string',
      enum: ['eligible', 'ineligible', 'insufficient_info'],
    },
    evidence: { type: 'array', items: { type: 'string' } },
    ignored: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, reason: { type: 'string' } },
        required: ['id', 'reason'],
      },
    },
    chain: { type: 'array', items: { type: 'string' } },
  },
  required: ['decision', 'evidence'],
} as const;

export const EXTRACTION_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    rules: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          docId: { type: 'string' },
          field: { type: 'string' },
          op: {
            type: 'string',
            enum: [
              '>=',
              '>',
              '<=',
              '<',
              '==',
              '!=',
              'in',
              'not_in',
              'ratio_gte',
              'exists',
              'count_lte',
            ],
          },
          value: { type: 'string' },
          unit: { type: 'string' },
          appliesTo: { type: 'string' },
          active: { type: 'boolean' },
          note: { type: 'string' },
        },
        required: ['id', 'docId', 'field', 'op', 'value', 'appliesTo', 'active'],
      },
    },
    facts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          docId: { type: 'string' },
          subject: { type: 'string' },
          field: { type: 'string' },
          value: { type: 'string' },
          unit: { type: 'string' },
          official: { type: 'boolean' },
        },
        required: ['docId', 'subject', 'field', 'value', 'official'],
      },
    },
    supersessions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          oldDocId: { type: 'string' },
          newDocId: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['oldDocId', 'newDocId'],
      },
    },
    ignored: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          docId: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['docId'],
      },
    },
  },
  required: ['rules', 'facts', 'supersessions', 'ignored'],
} as const;
