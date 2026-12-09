---
name: concept-cards
description: "Turn a wrong mental model the user just showed into an interactive concept card (a few screens of pictures they act on, then a check question) and bring it back later for spaced review. Use alongside socratic-tutor: when the learner fails two checks on one idea, a skill level drops, or a tutoring session starts (review due cards first). Also when the user says 'make a card for this', 'card that', 'I keep getting X wrong', or asks what's due. Not for one-off explanations the user didn't ask to keep."
---

# Concept cards

A card targets one wrong mental model, not a topic. It plays one screen ("beat") at a time: the learner's own claim, then their belief drawn as a picture and flipped to what really happens, a guess they commit to before the reveal, the right idea said once, and a check question in a new situation whose wrong answers each name the belief behind them. The app records which wrong belief a miss came from and brings the card back days later (FSRS scheduling, at most 5 reviews a day), asking a different version of the check each time.

Everything goes through the `cards` CLI. If `cards` isn't on the PATH, run `npx -y concept-cards@0.1.0` in its place (for example `npx -y concept-cards@0.1.0 due`). Use exactly that version: it is the release this skill was written for, so a newer upload can't run unreviewed. Cards and the review log live in `~/.local/share/concept-cards/` (override with `CONCEPT_CARDS_DIR`). The app runs locally on `http://127.0.0.1:4517`; nothing leaves the machine.

## With socratic-tutor

This skill is a companion to the socratic-tutor skill and doesn't change it.

- **At the start of a tutoring session**, before new material, run `cards due --topic "<the session's topic>" --json` and `cards due --json`, and merge the two by card id, this topic's cards first. If any are due, say so in one line, then open them one at a time with `cards open <id>` and wait for the learner to answer each before opening the next. A due card opens check-first and records the review itself, so don't repeat the question in chat. Treat a miss (see `cards stats`) as a failed check on that subskill.
- **When the learner fails two checks on the same idea, or a subskill level drops**, make a card (below) with the session's topic, then go straight back to tutoring. Don't stop to discuss the card.
- **When a session resumes**, run `cards stats` and probe the most recent misconceptions first.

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
