# concept-cards

Turns a misconception into an interactive card with a quiz, shown in a Rex pane and scheduled with FSRS.

- `skills/concept-cards/` is the agent skill (symlinked to `~/.agents/skills/concept-cards`). `skills/concept-cards/detector.md` is the detection rubric.
- `src/` is the core: `card.ts` parses and validates card files (the only trust boundary), `catalog.ts` is the json-render component catalog, `store.ts` is the file store, `schedule.ts` replays `reviews.jsonl` through FSRS, `server.ts` serves the app and the review endpoint, `cli.ts` is `cards`.
- `app/` is the React app. Components live in `app/registry.tsx` and use only the semantic color tokens in `app/styles.css`.
- Data: `~/.local/share/concept-cards/` (`cards/*.json`, `reviews.jsonl`). Override with `CONCEPT_CARDS_DIR`; port with `CONCEPT_CARDS_PORT` (default 4517).

Rules:
- Cards are written only through `cards add`. The app writes only reviews.
- Schedule state is never stored; it is derived from the review log.
- Adding a card primitive means a catalog entry, a registry component, validation in `card.ts` if it has cross-field rules, and a test.

Checks: `pnpm test`, `pnpm typecheck`, `pnpm build`, `pnpm exec tsx evals/detector.ts` (needs the `claude` CLI; bar is 7/10 on `fixtures/private/golden.json`, which is gitignored because it holds real transcript excerpts; `EVAL_MODE=handoff` gives the detector the tutor's expected answer).

## Release

Built for public release as a companion to Jane Street's socratic-tutor (janestreet/agent_skills, MIT; it takes no PRs, so nothing here edits it). `pnpm build` makes the app (dist/) and a single-file CLI (bin/cards.mjs, no TypeScript loader); `pnpm pack` ships bin/cards.mjs, dist, skills, examples, README, LICENSE. Also a Claude Code plugin (.claude-plugin/) and a skills-CLI layout (skills/concept-cards/). examples/ holds only public demo cards; never put a real user's card or quote there or in test fixtures. Public copy: github.com/SZoloth/concept-cards and npm `concept-cards`, published 2026-12-09 from a fresh history, because this repo's history holds private card material. Never push this repo there; export the tree (`git archive`) into the public clone. Bump the version in package.json and the pinned `npx -y concept-cards@<version>` in the skill together (a test checks it).

## Design

A card is 4-7 beats, one per screen (Sam chose this over a single scrolling card and over a flow-map-only card, 2026-12-09). The first version, a scrolling page of text with a quiz attached, was rejected as "terrible".

- Draw the idea. Each beat is one picture or one act; prose only in Claim, Reframe and captions, under hard length caps in `src/catalog.ts`.
- Belief first, then reality: Split and Flow open on "Your model" (the learner's belief drawn) and flip to "What happens".
- Commit before reveal: Guess, predict Choices, Split's ask and Order gate Continue until the learner acts.
- Color: pass-through quantities are neutral greys, the part that matters is the accent, ok/miss only for feedback.
- Type is fluid (`--text-*` clamps in `app/styles.css`), reaching full size (headline 23px/600, body 15px) by ~440px; gutters use `--gutter`. Panes go as narrow as 162px. Flow maps keep a 300px floor and scroll sideways below it. Motion: beats rise 200ms ease-out; quantities animate 500ms; flow dots move at a steady 1.8s; count-ups 700ms; all respect reduced motion.
- Role next to socratic-tutor: cards teach the full correction and open mid-session, alongside the tutor (Sam weighed making them a recall-first study aid behind the tutor and kept them as is, 2026-12-09). Don't re-raise the overlap unless he does.
- The deck groups cards by `topic` (the tutoring session's topic, Sam's ask 2026-12-09), most recent topic first. `domain` is legacy and no longer shown.
- Due cards: a highlighted panel at the top of the deck, and socratic-tutor reviews them at the start of each session. No reminder hook (Sam, 2026-12-09). No "sure or guessed?" tap after a right answer either: it would add a tap to every review; revisit only if reviews feel too easy.
- Review a card's design at `#/card/<id>/all`; `evals/render.sh <dir>` screenshots every card at 162, 440 and 900px (162 is a zoomed Rex pane) and flags overflow or page errors.
