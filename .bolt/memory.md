# Project memory

## Product intent & audience

- "Context War": Next.js (App Router, TS) app for Vercel — a fictional campus placement office qualification agent.
- Input: question + ~30 short records; decides eligible/ineligible/insufficient_info and cites minimal evidence set (max 5 IDs).
- Primary consumers: evaluators/hidden test harness (strict API) and a human user via the one-page UI.
- Stateless — no database; Gemini called server-side (GEMINI_API_KEY, model default "gemini-flash-latest").

## Brand personality & voice

- Precise, evidence-driven, adversarial ("context war" theme): the app is about defending decisions against misleading/draft/conflicting records.
- UI copy should read like a reasoned verdict, not marketing.

## Visual design & UX direction

- Single page, deliberately non-template look; no cookie-cutter layout (per `.bolt/prompt`).
- Left: JSON case editor + sample picker (6 samples). Right/primary area: decision banner color-coded (green=eligible, red=ineligible, amber=insufficient_info), evidence chips, "why these records" panel (ignored docs w/ reasons, supersession chain like "D2 draft → replaced by D1 final"), raw strict JSON, scoring estimate for samples with known answers.
- Loading, error, empty states required; mobile-friendly responsive layout.
- Stack constraints: Tailwind + shadcn/ui + lucide-react icons only; no extra UI/icon packages (per `.bolt/prompt`).

## Decisions, constraints & rationale

- Strict route `POST /api/context-war` returns exactly `{decision, evidence}`; always HTTP 200 (never 500); maxDuration set with ~20s model timeout. Debug explanations come from separate `/api/context-war/explain`.
- Pipeline: normalize (key aliases, dedupe doc IDs) → deterministic pre-pass tags docs (policy/student record/correction/chat; flags drafts superseded by finals, records replaced by corrections via metadata or text like "replaces D4") passed as hints → Gemini call (temp 0, responseMimeType json + responseSchema) asking for {decision, evidence, ignored[], chain[]} → validator (clean IDs, dedupe, cap 5, ≥1; retry ≤2; strip pre-pass-flagged draft/superseded/chat citations unless nothing valid remains) → fallback `{insufficient_info, [first doc id]}`.
- Model rulebook lives in `prompts.ts`: 9 rules (use only relevant policy; never cite drafts/chats/superseded records; corrections replace originals; ineligible beats insufficient_info; smallest proof set ≤5) + 4 few-shot examples (draft, correction flip, equal-authority conflict, misleading chat).
- Scoring: 40 pts correct decision + 120×matching/(submitted+expected) evidence overlap; invalid responses score 0 — hence strict validator/fallback design.
- Code split: `lib/normalize.ts`, `lib/prepass.ts`, `lib/llm.ts`, `lib/validate.ts`, `prompts.ts`; tests via `npm run test:cases` (tsx) running 6 samples against the validator.
- Case for the "draft" sample initially mis-tagged because text mentioned "dean"; pre-pass official-sounding exception was fixed — beware text-based heuristics overriding metadata.
- `.env.example` provided; `.env` git-ignored; API key never stored in code/memory. Until GEMINI_API_KEY is set, agent falls back to `insufficient_info`.
- README covers purpose, architecture diagram, decision logic, scoring, Vercel deploy steps.

## Open questions & assumptions

- Hidden test cases assumed to cover: outdated drafts, misleading chats, corrections flipping answers, equal-authority conflicts, missing records, single changed facts, multi-company/student packets.
- Assumed Gemini availability/latency fits the ~20s timeout; behavior under rate limits untested.
- Pre-pass heuristics (text-pattern supersession detection) may miss cases where metadata is absent and phrasing is unusual; robustness against unseen phrasings unverified beyond the 6 samples.
- No auth or persistence needed; assumption that the strict route is only called server-to-server/harness.