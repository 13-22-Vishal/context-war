# AI-Usage Log

Project: a placement-eligibility agent for the Context War challenge (`POST /api/context-war`).
Live: https://context-war-sandy.vercel.app

## Tools
| Tool | Used for |
|---|---|
| Bolt | First prototype: Next.js app, API route, validator, test page |
| OpenCode (DeepSeek) | Audit, hardening, dynamic rule engine, tests, UI redesign |
| Gemini API (`gemini-3.1-flash-lite`) | The model that runs inside the app |

## How I steered
- I chose the design from the scoring rule: an invalid response scores zero, so the API has a validator, retries and an always-valid fallback.
- I tested instead of trusting: model speed with a script, the live URL with `Invoke-RestMethod`, production failures through logs.
- I kept the API strict (`decision` + `evidence` only) and pushed back on changes that could regress simple cases.

---

## Stage 1: Bolt (first prototype)

Prompt sent to Bolt:

```text
Build "Context War", a small Next.js (App Router, TypeScript) app deployable on Vercel.

PRODUCT
A fictional campus placement office agent. Given a question and ~30 short records, it decides whether a student qualifies for a company's placement drive and cites the smallest set of records (max 5) that proves it.

SCORING (design around this)
- Correct decision = 40 pts. Evidence = 120 * matching / (submitted + expected), so every extra or missing ID costs points. Invalid response (duplicate/unknown/missing IDs, >5, bad decision) = 0.
- Hidden test cases include: outdated draft policies, misleading chat messages, official corrections that flip the answer, equal-authority conflicts, missing records, a single changed fact reversing the result, and multiple companies/students in one packet.

API: POST /api/context-war
- Input: case id (accept caseId/case_id/id), question, documents[]. Per document accept id (id/docId/doc_id), text (text/content/body/message), plus any extra fields (type, status, authority, date/timestamp, source, replaces/references, isOfficial). Keep extras and pass them to the model.
- Output EXACTLY: { "decision": "eligible"|"ineligible"|"insufficient_info", "evidence": ["D1","D3"] }. Nothing else. Always HTTP 200 with valid JSON, never a 500. Set maxDuration and a ~20s model timeout.

PIPELINE
1. Normalize input; tolerate bad or missing fields; dedupe document IDs.
2. Light deterministic pre-pass: tag each doc (policy/student record/correction/chat) and mark drafts superseded by a final policy and records replaced by a correction (via metadata or text such as "replaces D4", "correction to D4", "supersedes"). Pass these tags to the model as hints, not as final truth.
3. Call Gemini server-side (GEMINI_API_KEY, GEMINI_MODEL default "gemini-flash-latest"), temperature 0, responseMimeType application/json with a responseSchema. Ask the model for {decision, evidence, ignored:[{id,reason}], chain:[...]} so the UI can explain itself.
4. Validator: decision in enum; evidence filtered to IDs that exist, deduped, capped at 5, at least 1. If invalid after cleaning, retry up to 2 times. Post-check: remove any cited ID the pre-pass tagged as draft/superseded/chat unless nothing valid remains.
5. Final fallback: {"decision":"insufficient_info","evidence":[first document id]}.

MODEL INSTRUCTION (put in a separate file prompts.ts, well commented)
Rules:
1. Use only the policy for the company and student named in the question.
2. A final policy replaces its draft. Never cite drafts.
3. An official correction replaces the earlier record. Use and cite the correction, never the old record.
4. Only official records count. Ignore chats, rumours, forwards, unverified emails.
5. A proven violation of any active rule means "ineligible". Cite the violated policy record plus the one official record (or correction) that proves it. Stop there.
6. If every rule is proven satisfied, "eligible". Cite each active policy record plus one student record per rule. Merge into one ID when a single record proves several rules.
7. If a required fact is missing, or two equal-authority official records conflict with no later correction, "insufficient_info". Cite the policy that needs the fact, or the two conflicting records, whichever is the smaller proof.
8. Check ineligible before insufficient_info: a proven disqualifier beats missing data elsewhere.
9. Smallest set possible, max 5, no unrelated records.
Example: Nexa needs CGPA >= 7.0 and no active backlogs (D1); draft says 7.5 (D2); Asha CGPA 7.2 (D3), no backlogs (D5) -> eligible, [D1, D3, D5].
Add 3 more few-shot examples: correction flips eligible to ineligible; equal-authority conflict; misleading chat claiming eligibility.

FRONTEND (one clean page, intentional design, not a template look)
- Title "Context War: Campus Placement Qualification Agent".
- Left: JSON case editor + sample picker. 6 samples: demo case, draft-must-be-ignored, correction reverses answer, misleading message ignored, equal-authority conflict, missing record.
- Run button calls the API. Show a decision banner (green/red/amber), evidence chips, a "why these records" panel (ignored docs with reasons, supersession chain like D2 draft -> replaced by D1 final), and raw JSON of the strict API response.
- Show a scoring estimate for samples with known expected answers (40 + 120*m/(s+e)).
- Loading, error and empty states. Mobile-friendly.
- The debug explanation comes from a separate route (/api/context-war/explain). The strict route returns only the two keys.

QUALITY
- Short, clean code, split into lib/normalize.ts, lib/prepass.ts, lib/llm.ts, lib/validate.ts, prompts.ts.
- A test script (npm run test:cases) running the 6 samples through the validator and checking expected decision and evidence.
- .env.example, .env in .gitignore, README with: what it does, architecture diagram, how it decides, scoring logic, and Vercel deploy steps.
Build it in stages and run the tests after each one.
```

What Bolt built: normalization, a pre-pass that tags drafts / corrections / chat, a Gemini call at temperature 0 with a JSON schema, a validator with retries and fallback, a strict route plus a separate explain route, and a six-sample test page.

My review: it came with database options, but the app is stateless (the case arrives in each request), so I removed any database dependency. I also moved the work into OpenCode because Bolt's free tokens ran out.

---

## Stage 2: OpenCode (DeepSeek), 8 prompts


### 1. Audit against the spec  (18 Dec 23:21 IST)

```text
Audit this project against this spec: Next.js App Router, POST /api/context-war,
accepts caseId/case_id/id and text/content/body/message, returns ONLY
{decision, evidence}, always HTTP 200, evidence 1-5 distinct existing IDs,
validator + 2 retries + fallback {"decision":"insufficient_info","evidence":[first doc id]},
Gemini via GEMINI_API_KEY, temperature 0. List what is missing or wrong, then fix it.
Run npm install and npm run build and fix all errors.
```

Spec in one block: strict `{decision, evidence}`, HTTP 200 always, 1-5 distinct existing IDs, validator + 2 retries + fallback. OpenCode asked me how to handle edge cases and I decided: empty documents / invalid JSON returns `evidence: []` with a server-side warning (no invented IDs); retries cover malformed output, validation failures, timeouts and 429/5xx (3 attempts, 9s each, under maxDuration 30).


### 2. Approve the plan  (18 Dec 23:56 IST)

```text
Proceed with the plan.
```

Reviewed the audit plan, then let OpenCode implement it. Result: strict route fixed, validator hardened, shared pipeline moved to `lib/`, build + tests green.


### 3. Fix timeouts found in production-like testing  (19 Dec 09:53 IST)

```text
Gemini attempts time out. Test showed gemini-flash-latest takes 33s, while
gemini-3.1-flash-lite takes 0.6s. Fix:
1. Default model = gemini-3.1-flash-lite, read from GEMINI_MODEL env var.
2. Optional GEMINI_FALLBACK_MODEL=gemini-3-flash-preview: if the primary model
   fails validation or errors, the next attempt uses the fallback model.
3. If the model supports thinking config, set thinkingBudget: 0 (ignore if it errors),
   maxOutputTokens ~300, responseMimeType application/json.
4. Per-attempt timeout 12s, 3 attempts max, total under maxDuration 30.
5. Send each document compactly as one line "ID | type | status | text".
6. Log model, status and response time of each attempt (never the key).
Then run the demo case and report timing.
```

I measured models myself with a PowerShell script: `gemini-flash-latest` took 33s for "say hi", `gemini-3.1-flash-lite` 0.6s, and `gemini-2.5-*` returned 404 for my key. I picked the model from that data and asked for a fallback model, thinking off, compact document lines and timing logs.


### 4. Make the agent dynamic  (19 Dec 18:01 IST)

```text
Make the agent dynamic: it must work for ANY policy in the packet, not hardcoded
to one college. Refactor into a two-step pipeline with ONE Gemini call:

STEP 1 (LLM extraction, JSON only, responseSchema):
Return {
  rules:[{id, docId, field, op, value, unit, appliesTo, active, note}],
  facts:[{docId, subject, field, value, unit, official}],
  supersessions:[{oldDocId, newDocId, reason}],
  ignored:[{docId, reason}]
}
- field is a free-text normalized name (cgpa, backlogs, tenth_pct, twelfth_pct,
  semester_cgpa_N, gap_years, attendance_pct, ctc_lpa, placed_status, offer_count,
  registered, branch, grad_year, phase/date, ...). Do NOT limit to a fixed list.
- op in: >=, >, <=, <, ==, !=, in, not_in, ratio_gte, exists, count_lte.
- Detect: final vs draft, newer session/year replacing older, official correction
  replacing older record, chats/rumours/forwards as unofficial, equal-authority
  conflicts (two official facts, same field, no correction).
- Rules from policies for a different company or different student are active:false.

STEP 2 (deterministic code, lib/evaluate.ts):
- Drop superseded/unofficial docs. Take the latest official fact per (subject, field).
- Evaluate every active rule against facts. Handle ratio_gte (e.g. new CTC >= 1.5 x old),
  per-semester checks, date/phase checks and uncountable offers (rule can say
  "IT <= 4.5 LPA does not count as placed").
- Decision order: any proven violation => ineligible; else any rule with no fact
  or an equal-authority conflict => insufficient_info; else eligible.
- Evidence: ineligible = violated rule's policy doc + the one fact doc (or correction).
  eligible = each active rule's doc + one fact doc per rule, deduped.
  insufficient_info = the rule doc needing the fact, or the two conflicting docs.
  Cap at 5 (policy docs first, then most decisive facts). Never cite superseded,
  draft, or unofficial docs.

FALLBACK: if extraction JSON is invalid or empty, use the old single-call direct
decision. Then the validator and final fallback as before.
Add to the explain route: extracted rules, facts, and which rule passed/failed.
```

I read two real college placement policies (2024-25 and 2026-27) and saw rule types beyond CGPA: 1.5x CTC ratio for a second offer, phase dates, uncountable low offers, per-semester rules. Prompted a two-step design: LLM extracts rules/facts, deterministic code evaluates. I flagged the risks first (wrong extraction, latency, free-tier limits) and required a direct-decision fallback so simple cases cannot regress.


### 5. Test material from real policy rules  (19 Dec 18:38 IST)

```text
Using these rules as test material (not hardcoded), add 8 sample cases:
1. Second offer: first CTC 6 LPA, new 8 LPA => ineligible (needs >= 1.5x = 9).
2. Same but new 9.5 LPA in Phase II => eligible.
3. Offer of 4 LPA from an IT company is uncountable => student still not placed.
4. Student accepted a PSU offer => ineligible for any further company.
5. 2024-25 policy says 2 offers, 2026-27 says 1 offer => newer session wins.
6. Attendance of CTP events missing => insufficient_info.
7. Dream threshold depends on branch (CSE 10 LPA vs others 6 LPA).
8. Date is before 2 Dec 2026 and student wants a second offer => ineligible.
Add expected decision and evidence to npm run test:cases and report failures.
```

Eight cases written from the policy PDFs, with expected decisions and evidence added to `npm run test:cases`. I treated 14/14 passing as a floor, since the same agent wrote the cases, and wrote extra cases myself (alias field names, correction of a correction, two students in one packet).


### 6. Cut UI clutter  (19 Dec 19:00 IST)

```text
Simplify the UI. Keep all logic and the API unchanged. Only change the frontend.

1. Header: title, subtitle, and ONE sentence explaining what it does.
2. Replace the 14 sample buttons with a single "Load example" dropdown (grouped:
   Basics, Policy rules). Selecting one fills the case and runs it.
3. Primary area = one large Decision card: big decision word with color
   (green eligible / red ineligible / amber insufficient_info), a one-line plain
   English reason (use the explain output), and evidence chips showing
   "ID · short label" (first ~4 words of that record). Full record text on hover.
4. Collapse everything else by default into three toggles: "Show reasoning"
   (ignored records, rule checks, extracted facts, supersession chain; hide
   pre-pass hints entirely), "Edit case JSON" (textarea), "API response" (raw
   JSON with Copy button).
5. Move the scoring estimate into a small badge inside the decision card, only
   when the sample has an expected answer.
6. Visual: lots of whitespace, max width ~720px single column, one accent
   color per decision, system font, no borders on every panel. Mobile friendly.
7. Add loading (spinner on Run) and error states.
Run build and make sure /api/context-war output is untouched.
```

The first UI showed 16 things at once (14 buttons, 4 panels). I asked for one decision card up front and everything else collapsed, plus a preloaded demo.


### 7. Debug the 403 on Vercel  (20 Dec 08:41 IST)

```text
Verify the Gemini call in lib/llm.ts and fix if needed:
1. Read the key as process.env.GEMINI_API_KEY?.trim() and strip surrounding quotes
   and newlines. Send it in the x-goog-api-key header (not in the URL).
2. Use endpoint https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent
3. On a non-200 response, console.error the status and the first 300 chars of the
   response body (never the key). Also log key length and its first 4 characters only.
Keep the strict API response unchanged.
```

Live API returned `insufficient_info` + first ID while local was correct. Vercel logs showed `status=403` in ~70ms, so it was auth, not code or latency. I asked for a safer key read (trim, header instead of URL) and error-body logging. Cause: key setup in Vercel environment variables (`.env` is not read on Vercel); fixed by re-adding the key and redeploying.


### 8. Landing-page redesign + case_id  (20 Dec 13:42 IST)

```text
Redesign the frontend only. Do NOT change /api/context-war logic or its tests.

API tweak first: accept case_id/caseId/id, and include "case_id" in the strict response:
{ case_id, decision, evidence }. Keep all existing validation and fallback. If no
case id was sent, omit case_id. Run test:cases afterwards.

Branding: remove "Context War" from the UI title. Use the name "Placement Proof"
with the tagline "Decide eligibility. Cite only the records that prove it."
Mention "Built for the Context War challenge" only in the footer.

Page structure (single page, smooth scroll, sticky slim navbar with anchors):
1. Hero: headline, one-line subtitle, two buttons ("Try it live" scrolls to demo,
   "View API" scrolls to API section). Subtle animated gradient background.
2. How it works: 3 cards (1 Read policy + records, 2 Resolve drafts/corrections/
   unofficial messages, 3 Decide + cite the smallest proof set). Simple icons.
3. Live demo: the existing playground (Load example dropdown, Run, Decision card,
   evidence chips, collapsible "Show reasoning", "Edit case JSON", "API response"
   with Copy). Demo case preloaded and already run on page load.
4. API section: endpoint, a sample request and response in code blocks with a Copy
   button, and a note: no sign-in, strict JSON, 1-5 distinct IDs.
5. Footer: tools used, "Built for the Context War challenge", GitHub link.

Style: Inter or system font, generous whitespace, max-width 1000px, rounded-xl cards
with light border and soft shadow. Palette: bg #F8FAFC, ink #0F172A, slate #64748B,
accent indigo #4F46E5. Decision colors: green #059669/#ECFDF5, red #DC2626/#FEF2F2,
amber #D97706/#FFFBEB.

Animation (CSS + IntersectionObserver only, no heavy libraries): fade-up on scroll
for sections, hover lift on cards, decision card scales/fades in when a result
arrives, evidence chips appear one by one with a short stagger, button loading
spinner. Keep durations 200-500ms. Respect prefers-reduced-motion.

Also: mobile friendly, accessible contrast, no layout shift, and page load must stay
fast. Run lint, typecheck and build, and confirm the API response is unchanged.
```

After re-reading the problem statement: the response may carry `case_id`, so I added it. Asked for a calmer palette, scroll animation with reduced-motion support, and an API section, while keeping API logic and tests untouched.


---

## What I verified myself
- `npm run test:cases` on 14 samples, plus typecheck, lint and build.
- Live URL checked with `Invoke-RestMethod` on the demo case and an empty-documents case (no 500).
- Production failure traced through Vercel logs (403), not guessed.
