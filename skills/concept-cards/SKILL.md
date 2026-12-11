---
name: concept-cards
description: "Run a socratic-tutor session in a pane beside the terminal (questions, givens and a live skill map), and turn a wrong mental model the user just showed into an interactive concept card (a few screens of pictures they act on, then a check question) and bring it back later for spaced review. Use alongside socratic-tutor: when the learner fails two checks on one idea, a skill level drops, or a tutoring session starts (review due cards first). Also when the user wants to be tutored in the pane, says 'make a card for this', 'card that', 'I keep getting X wrong', or asks what's due. Not for one-off explanations the user didn't ask to keep."
---

# Concept cards

A card targets one wrong mental model, not a topic. It plays one screen ("beat") at a time: the learner's own claim, then their belief drawn as a picture and flipped to what really happens, a guess they commit to before the reveal, the right idea said once, and a check question in a new situation whose wrong answers each name the belief behind them. The app records which wrong belief a miss came from and brings the card back days later (FSRS scheduling, at most 5 reviews a day), asking a different version of the check each time.

Everything goes through the `cards` CLI. If `cards` isn't on the PATH, run `npx -y concept-cards@0.4.0` in its place (for example `npx -y concept-cards@0.4.0 due`). Use exactly that version: it is the release this skill was written for, so a newer upload can't run unreviewed. Cards and the review log live in `~/.local/share/concept-cards/` (override with `CONCEPT_CARDS_DIR`). The app runs locally on `http://127.0.0.1:4517`; nothing leaves the machine.

## With socratic-tutor

This skill is a companion to the socratic-tutor skill and doesn't change it.

- **At the start of a tutoring session**, before new material, run `cards due --topic "<the session's topic>" --json` and `cards due --json`, and merge the two by card id, this topic's cards first. If any are due, say so in one line, then open them one at a time with `cards open <id>` and wait for the learner to answer each before opening the next. A due card opens check-first and records the review itself, so don't repeat the question in chat. Treat a miss (see `cards stats`) as a failed check on that subskill.
- **When the learner fails two checks on the same idea, or a subskill level drops**, make a card (below) with the session's topic, then go straight back to tutoring. Don't stop to discuss the card.
- **When a session resumes**, run `cards stats` and probe the most recent misconceptions first.

## Tutor mode: run socratic-tutor in the pane

Use it whenever socratic-tutor runs and `cards` works, unless the user asks to stay in chat. The pane becomes the learner's side of the session: it shows one question at a time with the scenario's givens beside the answer box, takes the answer, and keeps the skill map live. You stay the tutor: socratic-tutor's rules decide what to ask and how to grade. The session lives in a log (`sessions/<topic>.jsonl`), so any agent can pick it up later with no "save state" paste.

1. **Start or resume.** Run `cards tutor state` to list sessions. To resume one, run `cards tutor state --topic "<topic>"`: it prints the map, givens, open disputes and the last turns (`--json` has every turn). To start:
   ```sh
   cards tutor start '{"topic": "HTTPS", "target": 4, "skills": [
     {"id": "tls-handshake", "label": "TLS handshake", "branch": "Protocol"},
     {"id": "certificates", "label": "Certificates and trust", "branch": "Protocol"}]}'
   ```
   Ids are lowercase kebab-case (max 40 characters); labels max 60; `target` defaults to 4. Rerunning start restructures the map, and a subskill keeps its level if it keeps its id. Then run `cards tutor open --topic "<topic>"`.
2. **Pin the givens.** Before a scenario question, pin its physical and numeric facts (mass, speed, noise, latency, counts) with `cards tutor givens --topic T '[{"label": "Mass", "value": "300 lb"}]'` (at most 8). They show as a spec sheet beside the answer box. Learners can't reason about constraints they can't see.
3. **Ask one question per turn.** `cards tutor ask` shows the question in the pane, waits up to 540 seconds for the answer, and prints it as JSON. Give the tool call a 600000 ms timeout. If it exits 75, the learner is still thinking: run `cards tutor wait --topic T`, which prints the same JSON once they answer.
   ```sh
   cards tutor ask --topic "HTTPS" '{"kind": "text", "skill": "tls-handshake",
     "lead": "Close: the key exchange happens first.", "question": "What does the server prove with its certificate?"}'
   # → {"turn":"t-…","kind":"text","question":"…","text":"<their words>","via":"pane"}
   cards tutor ask --topic "HTTPS" '{"kind": "choice", "explain": true, "question": "Which comes first?",
     "options": ["Key exchange", "Certificate check", "Encrypted request"]}'
   # → {…,"options":[…],"option":2,"picked":"Certificate check","text":"<why>","via":"pane"}
   cards tutor ask --topic "HTTPS" '{"kind": "number", "question": "How many round trips?", "min": 0, "max": 5, "step": 1, "unit": "trips"}'
   # → {…,"value":2,"via":"pane"}
   ```
   - **Kinds:** `text` is the default. Most Socratic questions need the learner's own words; multiple choice turns tutoring into a quiz. Use `choice` (2-5 option strings, plus `explain: true` to ask why) only to commit to a prediction, and `number` for a size guess.
   - **`skill`:** the subskill id being tested; the pane shows its name above the question. An unknown id is refused with the list of valid ones.
   - **`lead`:** your short reaction to the last answer ("Not quite: why would X happen if Y?"), shown above the question. Feedback goes here, not in chat.
   - **`show`:** `{"type", "props"}` draws one picture from the card kit (Split, Flow, Plot, Delta, Scene, Loop, Dots, Trace, Code, Steps, Scrubber). Check the props with `cards prompt`.
   - **Options are counted from 1** everywhere you see them: in `option`, in `--option`, and in the pane.
   - **Terminal answers:** if the learner answers in the terminal instead, record it with `cards tutor answer --topic T "<their words>"` (add `--option N` for a choice) so the log stays whole.
   - JSON arguments can also be a file path, or `-` for stdin.
4. **Record what you judge.** `cards tutor level --topic T <subskill> <0-5> --evidence "<what they showed>"` whenever a level changes, under socratic-tutor's rules. `cards tutor focus --topic T <subskill>` marks the current focus. `cards tutor state` replaces the ASCII map socratic-tutor prints.
5. **Disputes.** The learner can disagree with a level in the pane; `state` lists open disputes. Probe that subskill next, then set its level. A new level closes the dispute.
6. **Cards.** Due-card reviews and card making work as above. After `cards add`, link the card with `cards tutor card --topic T <id>`.

## Make a card

1. **Detect.** Read `detector.md` in this folder and apply it to the learner's own words. Skip directives and taste calls. When the verdict is `none`, don't make a card. Then run `cards list --json`; if a card already covers this belief, don't write another: open it (`cards open <id>`) or improve it with `cards add --replace`.
2. **Name the misconception as held.** Write it the way the learner believes it ("Summer happens because Earth is closer to the sun"). Add 2-3 neighbouring wrong models a learner could plausibly hold; these become the wrong answers. Use kebab-case ids.
3. **Source it.** Find at least one authoritative http(s) source for every fact the card states, including the correct model. Prefer official docs or primary sources, then standard references, then reputable explainers. Fetch the page and confirm the claim. Narrow the card to what the sources confirm. No source, no card: tell the user why.
4. **Write the beats.** Run `cards prompt` and read the reference card it names. A card is 4-7 screens. Draw the idea instead of explaining it; when a beat is mostly words, pick a different primitive. Write two retests: the same idea in two more new situations, for later reviews.
5. **Validate and add.** Write the JSON to a scratch file, run `cards validate <file>`, fix every error, then `cards add <file>` (`--replace` updates a card; keep its id and misconception ids so its history still applies). Don't hand-edit files in the cards folder.
6. **Show it.** `cards open <id>` opens it: in a split pane inside the Rex terminal, otherwise in the default browser. Tell the user in one line what the card is about. Don't recap the card in chat.

- **Evidence:** only the learner's verbatim words go in `evidence.quote` (never the assistant's), and where they came from in `evidence.source` ("socratic-tutor session, <topic>", or a transcript path).
- **Topic:** set `topic` on every card; the app groups cards by it. From a tutoring session, use the session's topic exactly. Otherwise name what the session was working on, and reuse an existing topic from `cards list` when the card belongs there.
- **Gaps:** when the learner didn't know something rather than believed something wrong, write the misconception as the confusion they plausibly had ("A process and a thread are two names for the same thing").

## Review and upkeep

- `cards due` lists today's queue. `cards open` opens the deck: due cards sit in a highlighted panel at the top, and the Review button runs the queue check-first.
- `cards stats` lists the misconceptions the learner has picked, most recent first, with the card each came from.
- `cards retire <id>` takes a wrong or unwanted card out of the deck (the file moves to `retired/`, its history stays). Do it when the user says a card is wrong, then write a corrected one if they want it.
