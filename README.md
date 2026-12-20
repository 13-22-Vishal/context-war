# Placement Proof: Campus Placement Qualification Agent

**Decide eligibility. Cite only the records that prove it.**

A fictional campus placement office agent, built for the Context War challenge.
Given a question and ~30 short records (policies, drafts, student records,
corrections, chats), it decides whether a student qualifies for a company's
placement drive — and cites the smallest set of records (max 5) that proves it.

The point of the game is **context discipline**: every extra or missing cited
record costs points, so the agent has to know which records actually matter.

## What it does

1. You paste a case (question + a packet of short documents) as JSON.
2. The agent normalizes it, tags records deterministically, makes one Gemini
   extraction call for structured rules/facts, evaluates them deterministically,
   and returns strict JSON. The response includes `case_id` when the request
   sent one (`case_id`, `caseId` or `id`); it is omitted otherwise:

   ```json
   { "case_id": "demo-1", "decision": "eligible", "evidence": ["D1", "D3"] }
   ```

   `decision` is `eligible`, `ineligible` or `insufficient_info`.

## Architecture

```
   external client (strict)                Browser (page)
   POST /api/context-war                   POST /api/context-war/explain
   strict JSON only (case_id,             full trace + strict answer
   decision, evidence)
              │                                       │
              └───────────────────┬───────────────────┘
                                  ▼
   ┌──────────────────────────────────────────────────────────┐
   │ 0. lib/pipeline.ts     normalize → prepass → one Gemini  │
   │                        extraction → evaluate → fallback  │
   │ 1. lib/normalize.ts    tolerant parsing, key aliases,    │
   │                        dedupe ids                        │
   │ 2. lib/prepass.ts      deterministic tags: draft,        │
   │                        superseded, chat, kind            │
   │ 3. lib/llm.ts          Gemini call (temp 0, JSON schema, │
   │                        12s attempt cap, thinkingBudget 0)│
   │ 4. lib/extract.ts      coerce rules/facts/supersessions  │
   │ 5. lib/evaluate.ts     drop untrusted docs, detect       │
   │                        conflicts, evaluate every active  │
   │                        rule, choose evidence             │
   │ 6. lib/validate.ts     direct-decision fallback validator│
   └──────────────────────────────────────────────────────────┘
```

The primary path is **one Gemini extraction call** with a JSON response schema
returning `rules`, `facts`, `supersessions` and `ignored`. Rules use normalized
free-text fields (`cgpa`, `backlogs`, `tenth_pct`, `semester_cgpa_N`,
`gap_years`, `attendance_pct`, `ctc_lpa`, `placed_status`, `offer_count`,
`branch`, `phase`, `date`, ...) and ops `>=`, `>`, `<=`, `<`, `==`, `!=`, `in`,
`not_in`, `ratio_gte`, `exists`, `count_lte`. All eligibility logic runs
deterministically in `lib/evaluate.ts`:

- Superseded, draft and unofficial documents are dropped; the latest official
  fact per `(subject, field)` is used.
- A proven violation of any active rule => `ineligible`.
- A missing fact or equal-authority conflict (rule or fact) => `insufficient_info`.
- Otherwise => `eligible`.
- Evidence: violated rule policy + proving fact; each active rule policy + one
  fact doc per rule (deduped); rule doc or the two conflicting docs. Max 5,
  policy docs first. Superseded/draft/unofficial docs are never cited.
- If extraction returns invalid or empty JSON, the pipeline falls back to the
  old single-call direct-decision prompt (validated as before); if that also
  fails, it returns the documented fallback response.

The strict route returns only `case_id` (when the request supplied a case ID),
`decision` and `evidence` — nothing else. The debug explanation comes from the
separate `/api/context-war/explain` route, which also includes the strict answer
so the UI can run the pipeline once.

Input aliases: case ID can be `caseId`, `case_id` or `id` and is echoed as
`case_id` when non-empty; document text can be
`text`, `content`, `body` or `message`; the document list can be `documents`,
`docs`, `records`, `items` or `context`. JSON-string payloads/documents and
string documents are parsed too. `question` falls back to top-level
`text/content/body/message`.

## Model configuration

- `GEMINI_MODEL` — primary model. Defaults to `gemini-3.1-flash-lite`.
- `GEMINI_FALLBACK_MODEL` — optional fallback, e.g.
  `gemini-3-flash-preview`. Attempt 1 is the extraction call on the primary
  model; if extraction fails, attempts 2 and 3 are the direct-decision fallback
  on the fallback model.
- Each attempt has a 12s cap; the pipeline also enforces a 28s overall budget,
  so 3 attempts stay inside `maxDuration = 30`.
- Requests use temperature 0, JSON response mode, and
  `thinkingConfig: { thinkingBudget: 0 }` when the model supports it. The
  extraction call allows up to 4096 output tokens for the structured rules and
  facts; the direct-decision fallback uses 300. If Gemini rejects the thinking
  config with a 400, the same attempt retries without it.
- Documents are sent one per line as `ID | type | status | text`.
- Every attempt logs its model, HTTP/validation status and duration. The API
  key is never logged.

## How it decides

- **Pre-pass (hints, not truth).** Each record is tagged `policy`,
  `student_record`, `correction` or `chat`. Drafts and rumours are flagged,
  and a record superseded by a correction ("replaces D4", metadata `replaces`)
  is marked. The tag's type and status are sent in each compact document line.
- **Extraction call.** Gemini is called once server-side with
  `GEMINI_API_KEY`, the primary model from `GEMINI_MODEL` (default
  `gemini-3.1-flash-lite`), temperature 0 and a JSON response schema for
  `rules`, `facts`, `supersessions` and `ignored`. Each attempt is capped at
  12s and the whole pipeline at 28s.
- **Evaluator.** `lib/evaluate.ts` drops superseded/draft/unofficial docs,
  detects equal-authority rule and fact conflicts, evaluates every active rule
  (numeric, date, list, ratio, per-semester, existence and count checks), and
  builds the evidence list. Proven violation beats missing/conflict.
- **Direct fallback and validator.** If extraction JSON is invalid or empty,
  the pipeline uses the old single-call direct-decision prompt and validator.
  The decision must be one of the three enum values; evidence IDs are trimmed,
  matched to known IDs (case-insensitively), deduped and capped at 5, with at
  least 1 remaining. Malformed output, validation failures, timeouts, 429s and
  5xx responses trigger the next attempt (3 attempts total). If
  `GEMINI_FALLBACK_MODEL` is set, attempts 2 and 3 use it. Auth failures stop
  immediately. A post-check then removes any cited record the pre-pass tagged
  as draft/superseded/chat — unless nothing valid remains.
- **Final fallback.** If everything fails and documents exist, the API returns
  `{"decision":"insufficient_info","evidence":[first document id]}` (plus
  `case_id` when supplied) — always HTTP 200, never a 500. If the request has no
  usable documents or invalid JSON, there is no existing ID to cite: the API
  returns `{"decision":"insufficient_info","evidence":[]}` and logs the reason
  server-side only.

The rulebook lives in `prompts.ts`: drafts never count, an official
correction replaces the old record, chats and forwards are ignored, a proven
violation means `ineligible` (cite the violated policy + the proving record),
all rules proven satisfied means `eligible`, and a missing fact or an
equal-authority conflict with no later correction means `insufficient_info`.
Ineligibility is checked before insufficient info. The explain route exposes
the extracted rules/facts, per-rule pass/violated/missing/conflict status, and
the evaluator's reason alongside the strict answer.

## Scoring

- Correct decision: **40 pts**.
- Evidence: **120 × matching / (submitted + expected)**, so every extra or
  missing cited ID costs points. Perfect evidence adds 60 (40 + 60 = 100).
- Invalid response (duplicate/unknown/missing IDs, more than 5, bad
  decision): **0**.

Example: expected 2 records, you submit the same 2 → 40 + 120×2/4 = 100.
Submit 3 (one extra, both correct) → 40 + 120×2/5 = 88.

## Run locally

Requires Node.js 18.17+.

```bash
cp .env.example .env   # add your GEMINI_API_KEY
npm install
npm run dev            # http://localhost:3000
npm run test:cases     # 14 samples: validator + 8 dynamic rule evaluation fixtures
npm run test:evaluate  # deterministic rule/fact/evidence tests (no API calls)
```

## Deploy to Vercel

1. Push the repo to GitHub.
2. In Vercel, **New Project** → import the repo (framework auto-detects Next.js).
3. Add environment variables in **Settings → Environment Variables**:
   `GEMINI_API_KEY` (required), `GEMINI_MODEL` (optional, default
   `gemini-3.1-flash-lite`), `GEMINI_FALLBACK_MODEL` (optional, e.g.
   `gemini-3-flash-preview`).
4. Deploy. Both API routes set `maxDuration = 30` (12s attempt cap, 28s
   overall pipeline budget, plus framework overhead).
