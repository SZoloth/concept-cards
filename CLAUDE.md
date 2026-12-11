# concept-cards

Turns a misconception into an interactive card with a quiz, shown in a Rex pane and scheduled with FSRS.

- `skills/concept-cards/` is the agent skill (symlinked to `~/.agents/skills/concept-cards`). `skills/concept-cards/detector.md` is the detection rubric.
- `src/` is the core: `card.ts` parses and validates card files (the only trust boundary for cards), `session.ts` is the tutoring-session log (`sessions/<topic>.jsonl`; events validated on append, state rebuilt by replay), `catalog.ts` is the json-render component catalog, `store.ts` is the file store, `schedule.ts` replays `reviews.jsonl` through FSRS, `server.ts` serves the app and the review endpoint, `cli.ts` is `cards`.
- `app/` is the React app, built against Preact (`preact/compat` aliases in `vite.config.ts`; 57 KB of JS, down from 417 KB). It does not import json-render or zod at runtime: `card.ts` already validated every card, and `app/registry.tsx` maps each beat type to a component with props typed from the catalog. Components use only the semantic color tokens in `app/styles.css`.
- The server writes the first `/api/state` snapshot into the page (`<script id="snap">`), so the deck paints without a fetch.
- `cards prompt` prints `reference()` from `src/catalog.ts`: compact signatures with text caps plus every zod `.describe()` as a field note. Don't hand-edit prop docs into the guide; put them on the schema.
- Data: `~/.local/share/concept-cards/` (`cards/*.json`, `reviews.jsonl`, `sessions/*.jsonl`). Override with `CONCEPT_CARDS_DIR`; port with `CONCEPT_CARDS_PORT` (default 4517).

Rules:
- Cards are written only through `cards add`. The app writes only reviews, plus a session's answers and disputes; everything else in a session comes from the tutor through `cards tutor`.
- Schedule state and skill maps are never stored; they are derived from the review log and the session logs.
- Adding a card primitive means a catalog entry, a registry component, validation in `card.ts` if it has cross-field rules, and a test.

Checks: `pnpm test`, `pnpm typecheck`, `pnpm build`, `pnpm exec tsx evals/detector.ts` (needs the `claude` CLI; bar is 7/10 on `fixtures/private/golden.json`, which is gitignored because it holds real transcript excerpts; `EVAL_MODE=handoff` gives the detector the tutor's expected answer).

## Release

Built for public release as a companion to Jane Street's socratic-tutor (janestreet/agent_skills, MIT; it takes no PRs, so nothing here edits it). `pnpm build` makes the app (dist/) and a single-file CLI (bin/cards.mjs, no TypeScript loader); `pnpm pack` ships bin/cards.mjs, dist, skills, examples, README, LICENSE. Also a Claude Code plugin (.claude-plugin/) and a skills-CLI layout (skills/concept-cards/). examples/ holds only public demo cards; never put a real user's card or quote there or in test fixtures. Public copy: github.com/SZoloth/concept-cards and npm `concept-cards`, published 2026-12-09 from a fresh history, because this repo's history holds private card material. Never push this repo there; export the tree (`git archive`) into the public clone. Bump the version in package.json and the pinned `npx -y concept-cards@<version>` in the skill together (a test checks it).

## Design

A card is 4-7 beats, one per screen (Sam chose this over a single scrolling card and over a flow-map-only card, 2026-12-09). The first version, a scrolling page of text with a quiz attached, was rejected as "terrible".

- Draw the idea. Each beat is one picture or one act; prose only in Claim, Reframe and captions, under hard length caps in `src/catalog.ts`.
- Primitives (16): Claim, Split, Flow, Guess, Scrubber, Steps, Order, Reframe, Code, Choice, and (added 2026-12-09, Sam picked all five plus Dots and Trace) Plot, Matrix, Delta, Scene, Loop, Dots, Trace in `app/primitives.tsx`. Formulas take x and k plus sin, cos, tan and pi.
- Belief first, then reality: Split, Flow, Plot, Delta, Loop and Dots open on "Your model" (the learner's belief drawn) and flip to "What happens".
- Commit before reveal: Guess, predict Choices, Split's ask and Order gate Continue until the learner acts.
- Color: pass-through quantities are neutral greys, the part that matters is the accent, ok/miss only for feedback.
- Look (direction C "Quiet", Sam 2026-12-09, with A's motion and B's keys): no header bar; a 3px progress line is the only fixed chrome. The drawing is the page: Split draws equal-width columns whose heights compare the parts (one encoding only: width and height together overstate the big part); Claim and Reframe sit large and centered. Options and lists are hairline rows, not boxes. Every next act lives in one floating pill at the bottom: a beat registers its act with `useAction` ("Lock in my guess", "See what happens", or a hint like "Pick an answer"), and the pill becomes Continue once the beat is done.
- Type is fluid (`--text-*` clamps in `app/styles.css`): quote 32px, headline 27px/600, numbers up to 60px, body 16px, full size by ~480px; gutters use `--gutter`. Panes go as narrow as 162px. Drawings never scale text below 9px: Flow maps keep 85% of their natural width (labels are 11 units), grow into the gutters, then scroll sideways, and crop to what they draw; node boxes fit their measured labels; edge labels take the first spot clear of nodes, other labels and other edges (`placeLabels`). Plot's axis labels are HTML, not SVG text.
- Motion: beats and screens move like cards in a stack (View Transitions, 380ms `--ease-drawer`, direction-aware); presses scale to 0.97; a wrong pick shakes 320ms; quantities animate 500ms; flow dots move at a steady 1.8s; count-ups 700ms; all respect reduced motion.
- Keys: `?` lists them. Deck: j/k, Enter begins the queue (due reviews first, then new cards), r reviews. Card: Enter/Space continue or run the beat's act, ←/⌫ back, → next, 1-4 answer, m flips the model, arrows move the focused slider, Esc to the deck. After a card, the pill offers the next one.
- Role next to socratic-tutor: cards teach the full correction and open mid-session, alongside the tutor (Sam weighed making them a recall-first study aid behind the tutor and kept them as is, 2026-12-09). Don't re-raise the overlap unless he does.
- Tutor mode (Sam, 2026-12-10, "a GUI for socratic tutor"): the pane is the learner's side of a whole socratic-tutor session. The agent stays the tutor and asks each turn with `cards tutor ask`, which blocks until the pane (or `cards tutor answer`) answers. `#/tutor/<slug>` shows pinned givens, the open question (free text by default, because multiple choice turns step-level tutoring into answer-level quizzing: VanLehn 2011, d 0.76 vs 0.31), a live skill map with evidence per level, and a dispute control (a negotiated open learner model). Turn pictures reuse card screens, validated by `beatErrors`. Works with any agent through CLI and files.
- The deck groups cards by `topic` (the tutoring session's topic, Sam's ask 2026-12-09), most recent topic first. `domain` is legacy and no longer shown.
- Due cards: their own "Due" group at the top of the deck, and socratic-tutor reviews them at the start of each session. No reminder hook (Sam, 2026-12-09). No "sure or guessed?" tap after a right answer either: it would add a tap to every review; revisit only if reviews feel too easy.
- Review a card's design at `#/card/<id>/all`; `evals/render.sh <dir>` screenshots every card and every tutoring session at 162, 440 and 900px (162 is a zoomed Rex pane) and flags overflow, page errors, drawing text under 9px and edge labels touching a node or another label; `evals/stress.sh <dir>` builds worst-case sessions to run it against.
- Tutor screen: question first, givens as a spec sheet between the question and the answer box, the skill map in a sticky right column from 860px (below the turn under that). Sending shows your answer in place at once and the status "Waiting for the tutor"; a new turn slides in like a new card; a level change glows green (up) or red (down) for 2.6s and is announced to screen readers; the tab title reads "● Your turn" while a question waits.
