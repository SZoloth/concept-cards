---
name: concept-cards
description: "Run a socratic-tutor session in a pane beside the terminal (questions, givens and a live skill map), and turn a wrong mental model the user just showed into an interactive concept card (a few screens of pictures they act on, then a check question) and bring it back later for spaced review. Use alongside socratic-tutor: when the learner fails two checks on one idea, a skill level drops, or a tutoring session starts (review due cards first). Also when the user wants to be tutored in the pane, says 'make a card for this', 'card that', 'I keep getting X wrong', or asks what's due. Not for one-off explanations the user didn't ask to keep."
---

# Concept cards

Everything goes through the `cards` CLI, which carries its own guide. Run `cards guide` and follow it before anything else. It says when to run `cards guide tutor` (a tutoring session, due cards, the learner's flags) and `cards guide detector` (before you make a card).

If `cards` isn't on the PATH, or `cards guide` says it's an unknown command (an older install), run `npx -y concept-cards@0.8.0` in its place for every call (for example `npx -y concept-cards@0.8.0 guide`). Use exactly that version: it is the release this skill was written for, so a newer upload can't run unreviewed.
