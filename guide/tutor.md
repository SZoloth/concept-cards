# Concept cards in a tutoring session

Read `cards guide` first: how `cards` runs, how a page opens and how to make a card.

## With socratic-tutor

This skill is a companion to the socratic-tutor skill and doesn't change it.

- **Honest answers:** after a right answer, the learner can press "I guessed" (key g), and take it back within the hour (a guess taken back leaves the flags). On a check whose answer was saved it schedules the card like a miss (back tomorrow); own words the grader calls wrong after a right pick do the same. The tutor sees each guess as a flag; `scheduled: false` means it didn't move the schedule. Read `cards stats` and the flags together.
- **Term cards:** a term the learner flagged or opened on purpose becomes a term card (id `term--<topic>--<term>`), derived from the glossaries you pinned and the cards' `terms`. They show up in `cards due` and `cards list` like any card and open with `cards open <id>`; don't write files for them. A term card comes before the cards that use it, and a miss on such a card makes the term due again.
- **At the start of a tutoring session**, before new material, run `cards due --topic "<the session's topic>" --json` and review those first. Then run `cards due --json` for what is left of today's limit (both lists count against it, so don't add them together). If any are due, say so in one line, then open them one at a time with `cards open <id>` (or `cards open --topic "<topic>"` for this topic's whole review, which stops when the topic is done) and wait for the learner to answer each before opening the next. A due card opens check-first and records the review itself, so don't repeat the question in chat. Treat a miss (see `cards stats`) as a failed check on that subskill.
- **When the learner fails two checks on the same idea, or a subskill level drops**, make a card (`cards guide`, "Make a card") with the session's topic, then go straight back to tutoring. Don't stop to discuss the card.
- **When a session resumes**, run `cards stats` and probe the most recent misconceptions first.

## Tutor mode: run socratic-tutor in the pane

Use it whenever socratic-tutor runs and `cards` works, unless the user asks to stay in chat. The pane becomes the learner's side of the session: it shows one question at a time with the scenario's givens beside the answer box, takes the answer, and keeps the skill map live. You stay the tutor: socratic-tutor's rules decide what to ask and how to grade. The session lives in a log (`sessions/<topic>.jsonl`), so any agent can pick it up later with no "save state" paste.

1. **Start or resume.** Run `cards tutor state` to list sessions. To resume one, run `cards tutor state --topic "<topic>"`: it prints the map, givens, open disputes and the last turns (`--json` has every turn). To start:
   ```sh
   cards tutor start '{"topic": "HTTPS", "target": 4, "skills": [
     {"id": "tls-handshake", "label": "TLS handshake", "branch": "Protocol"},
     {"id": "certificates", "label": "Certificates and trust", "branch": "Protocol"}]}'
   ```
   Ids are lowercase kebab-case (max 40 characters); labels max 60; `target` defaults to 4. Rerunning start restructures the map, and a subskill keeps its level if it keeps its id. Then run `cards tutor open --topic "<topic>"` (see "Opening a page" in `cards guide`).
2. **Pin the terms.** Before the diagnostic, pin the topic's core terms and models without asking about them (the deck asks which are unclear): `cards tutor terms --topic T '[{"term": "TLS handshake", "plain": "The opening messages that set up an encrypted connection.", "example": "Before a shop page loads, the browser and the server agree on keys."}]'` (`why`, `contrast` and `aliases` are optional; at most 12). The pane and every card in the topic underline them and explain them on hover. Before the topic's first card, the deck asks the learner which terms they couldn't explain to a friend, and gives a short primer on those. Calibrate before you test: a question that leans on a term the learner can't decode turns into a guess.
3. **Pin the givens.** Before a scenario question, pin its physical and numeric facts (mass, speed, noise, latency, counts) with `cards tutor givens --topic T '[{"label": "Mass", "value": "300 lb"}]'` (at most 8, each value up to 72 characters; under 48 stays on one line). They show as rows under the question. Say who the learner is, what they can't change, and every number the question leans on. Use the free rows for that before you squeeze a premise into the question. Learners can't reason about constraints they can't see.
4. **Ask one question per turn.** `cards tutor ask` shows the question in the pane, waits up to 540 seconds for the answer, and prints it as JSON. Give the tool call a 600000 ms timeout. If it exits 75, the learner is still thinking: run `cards tutor wait --topic T`, which prints the same JSON once they answer. If it exits 76, the learner pressed Ask tutor in the pane while the question was open: the JSON's `"asked"` lists the phrases (with their context). The question stays open. Reply with `cards tutor note --topic T "<text>"`, which shows under the question, then run `cards tutor wait --topic T` again. Each ask wakes you once. `wait` exits the same ways.
   ```sh
   cards tutor ask --topic "HTTPS" '{"kind": "text", "skill": "tls-handshake",
     "lead": "Close: the key exchange happens first.", "question": "What does the server prove with its certificate?",
     "show": {"type": "Flow", "props": {"title": "Opening a page", "values": false, "nodes": [{"id": "you", "label": "Browser"}, {"id": "server", "label": "Server"}],
       "edges": [{"from": "server", "to": "you", "value": 1, "label": "certificate"}]}}}'
   # → {"turn":"t-…","kind":"text","question":"…","text":"<their words>","via":"pane"}
   cards tutor ask --topic "HTTPS" '{"kind": "choice", "explain": true, "question": "Which comes first?",
     "options": ["Key exchange", "Certificate check", "Encrypted request"]}'
   # → {…,"options":[…],"option":2,"picked":"Certificate check","text":"<why>","via":"pane"}
   cards tutor ask --topic "HTTPS" '{"kind": "number", "question": "How many round trips?", "min": 0, "max": 5, "step": 1, "unit": "trips"}'
   # → {…,"value":2,"via":"pane"}
   cards tutor ask --topic "Game theory" '{"kind": "matrix-pick", "explain": true, "question": "Both shops choose at the same moment. Where do they end up?",
     "players": {"row": "You", "col": "Rival"}, "rows": ["Hold price", "Cut price"], "cols": ["Hold price", "Cut price"],
     "cells": [[["3", "3"], ["0", "5"]], [["5", "0"], ["1", "1"]]]}'
   # → {…,"cell":[1,1],"row":"Cut price","col":"Cut price","text":"<why>","via":"pane"}
   ```
   - **Kinds:** `text` is the default: leave `kind` out and you get one. Most Socratic questions need the learner's own words; multiple choice turns tutoring into a quiz. Use `choice` (2-5 option strings, plus `explain: true` to ask why) only to commit to a prediction, and `number` for a size guess. Use `matrix-pick` when two sides choose at once and the outcome depends on both: 2 or 3 moves a side, `cells[row][col]` = what the row player gets, then what the column player gets. The learner picks one outcome and says why (`explain: true` is required). Judge the why, not the cell: nothing grades it for you.
   - **`skill`:** the subskill id being tested; the pane shows its name above the question. An unknown id is refused with the list of valid ones.
   - **`lead`:** your short reaction to the last answer ("Not quite: why would X happen if Y?"), shown above the question. Feedback goes here, not in chat.
   - **`deeper`:** the long version of that feedback, when a sentence can't carry it: `{"title", "sections": [{"label", "body", "table"?}]}`. It stays closed beside the lead ("Go deeper"), so the question keeps the first screen. Use it for the mechanism step by step, a case worked by hand, or a counterexample. Put it on the turn after the answer, never on the question it would give away.
   - **`show`:** `{"type", "props"}` draws one picture from the card kit above the answer box. Use it on most turns: see "Draw the question" below.
   - **`method`:** before a question that asks for product judgment (metrics, prioritization, scoping, discovery, strategy, growth, tradeoffs, product sense), name a method from `cards methods` with `"method": "<id>"` or `--method <id>`. The pane shows its steps with the question. Give the method, never the answer. After the learner answers, say which step they used or skipped, and mention the method's trap if they fell into it.
   - **Ways out.** The pane has two buttons on every question. "Just tell me" closes it: the answer comes back with `"told": true` and nothing they typed. Explain at once with `cards tutor note` (it shows under that question) or `cards tutor reveal`. It isn't evidence for a level; test the idea later on a new case. "Flag question" leaves it open and wakes you with exit 76 and `"flagged": true`: something is wrong or missing. Amend it, or withdraw it and ask another. Don't defend it. An answer to a flagged wording doesn't count toward a level either.
   - **Fix a question that is still open.** `cards tutor amend --topic T '{"question": "…"}'` changes only the fields you pass (`null` removes one, such as `"show": null`), and the learner keeps what they typed. When the question itself is wrong, `cards tutor withdraw --topic T` takes it back: it leaves the pane, "You said" and "Earlier questions". Then ask again. Never record an answer the learner didn't give to close a bad turn; `withdraw <turn>` also removes one recorded that way. After an amend, run `wait` again if nothing is waiting. A `wait` on a withdrawn question exits 1 and says so.
   - **Options are counted from 1** everywhere you see them: in `option`, in `--option`, and in the pane.
   - **Terminal answers:** if the learner answers in the terminal instead, record it with `cards tutor answer --topic T "<their words>"` (add `--option N` for a choice, `--cell "Row/Column"` for a matrix-pick) so the log stays whole.
   - JSON arguments can also be a file path, or `-` for stdin.
   - **Writing:** a question is an instruction: one idea, 20 words at most, active voice. `ask` warns on stderr when a question runs long or uses a term nobody pinned.
5. **Read the flags.** When the learner tells the app something outside an answer, the next `ask` or `wait` output carries `"flags"`, and `cards tutor state` lists them: terms they couldn't explain in calibration, right answers they marked as a guess, phrases they highlighted and asked about, and ideas they explained in their own words (with the local grader's verdict when one is set up; otherwise judge the words yourself). Probe these before new material. A right answer marked as a guess is not evidence: don't raise a level on it; ask them to explain the mechanism in their own words.
6. **Record what you judge.** `cards tutor level --topic T <subskill> <0-5> --evidence "<what they showed>"` whenever a level changes, under socratic-tutor's rules. After the first level, a raise takes two answers in the pane to questions with that `skill`; an objection or a terminal answer doesn't count. When they showed it elsewhere, pass `--force "<reason>"`. `cards tutor focus --topic T <subskill>` marks the current focus. `cards tutor state` replaces the ASCII map socratic-tutor prints.
7. **Disputes.** The learner can disagree with a level in the pane; `state` lists open disputes. Probe that subskill next, then set its level. A new level closes the dispute.
8. **Cards.** Due-card reviews and card making work as described here and in `cards guide`. After `cards add`, link the card with `cards tutor card --topic T <id>`.

## Teach first, then ask

A question on something the learner has never met is a guess, however well it is asked. At level 0 or 1, after the diagnostic, teach the idea in the pane before you test it. Never put the lesson in chat: the learner then has two places to look, and the pane shows a question about something it never explained.

- **`learn`** is a lesson, not a question: one drawing and 2-5 steps. Each step has a label and two or three full sentences on what just changed and why. The learner steps through it, plays with it, and presses "Ready for a question". The command prints `"seen"` and what they explored.
  ```sh
  cards tutor ask --topic "Systems" '{"kind": "learn", "skill": "delays", "question": "A fix that arrives late",
    "show": {"type": "Scrubber", "props": {"title": "A hot shower, turned up every 5 seconds", "param": {"label": "Seconds", "min": 0, "max": 40, "step": 5, "initial": 0, "format": "int"},
      "rows": [{"label": "Degrees asked for", "expr": "20 + x"}, {"label": "Degrees at the hand", "expr": "20 + max(0, x - 20)", "accent": true}], "format": "int"}},
    "beats": [
      {"label": "Turn it up", "body": "The water is 20 degrees and you want 38. You turn the tap, feel no change, and turn it again."},
      {"label": "Nothing yet", "body": "The pipe holds 20 seconds of cold water. Drag to 20: you have asked for 40 degrees and still feel 20. Each turn was sensible, because you could only judge by the water on your hand."},
      {"label": "It all lands", "body": "Now drag to 40. Every turn you made during the wait arrives, one after another. The water is past 38, and 20 more degrees are still in the pipe."}]}'
  ```
  A step can carry its own `show`. When the drawing is an Interactive, put it in the turn's `show`, and its script follows the steps (`cards.onStep`).
- **Leave a gap before a closed-book question.** Ask something with the lesson's idea still in view, then something else, and only then ask from memory. A list seen one turn ago is not known yet.
- **Ask for the consequence, not the label.** "Is this X or Y?" tests vocabulary, and the terms explain themselves on hover, so it doesn't even test that. Give the state in week 1 and the constraints. Ask what breaks by month 2 and why. Name the pattern in the next `lead`, once they have worked it out.
- **Keep what happens for afterwards.** Put the outcome in `reveal`: `{"text"?, "show"?}`. The pane never shows it by itself. After a wrong answer, probe: ask a narrower question. Once they have it, or after 2 or 3 tries, run `cards tutor reveal --topic T`. It takes the place of the question's picture, and stays one tap away on the next question. So the givens hold the start and never the result, and a Loop that shows the whole mechanism goes in `reveal.show`, not `show`.
  ```sh
  cards tutor givens --topic "Systems" '[{"label": "Week 0", "value": "App opens on day 7 fall 15%"}, {"label": "The fix", "value": "A push message to everyone, every day"}, {"label": "Week 1", "value": "Daily opens are up 25%"}]'
  cards tutor ask --topic "Systems" '{"question": "Predict month 2. What happens to daily opens, and what makes it happen?",
    "reveal": {"text": "People switch the messages off. Then even the useful ones stop reaching them, and opens fall below where they began.",
      "show": {"type": "Loop", "props": {"title": "What the daily push sets off", "nodes": [{"id": "drop", "label": "Opens fall"}, {"id": "push", "label": "Daily push"}, {"id": "off", "label": "Push is off"}],
        "edges": [{"from": "drop", "to": "push", "label": "send more"}, {"from": "push", "to": "off", "label": "annoys people"}, {"from": "off", "to": "drop", "label": "nobody hears"}]}}}}'
  ```
- **Read what they tried.** When a turn's drawing has controls, the answer carries `"explored"`: each move with its value and second, and where they left it. A learner who never moved the control that matters needs a different next question from one who tried it and drew the wrong conclusion.

`ask` and `amend` refuse a question that breaks one of these: exit 2, the reason on stderr, and nothing on the learner's screen. Rewrite it and ask again. If the check is wrong for this question, pass `--force "<reason>"`; the reason stays in the log. Don't force a question to save time.

## Draw the question

The pane exists to show things. Give a turn a `show` whenever its question has parts, an order, an amount, code or a place. Most do. Skip it when there is nothing to draw, such as "say that in your own words", and on a quick follow-up about what is already on screen. `ask` warns on stderr after three new questions in a row with no picture; a follow-up of 12 words or fewer on the same `skill` doesn't count.

- **Draw structure, a flow or a change. Never draw the givens again.** A static Compare of facts the givens already list makes the learner read them twice. `ask` warns when it sees one.
- **Draw the situation, never the answer.** The learner reads the picture before they answer. Leave out `model` (its flip shows what really happens) and any caption that states the point. Stop a Trace one step before the line you ask about.
- **Let them try it.** When an amount changes, send a slider (Scrubber, or `param` on a Plot, Split or Scene) and ask what they notice.
- **After a wrong answer, draw their answer.** Put what they said in `model` and the real thing in the main props. They flip between the two. Then ask why the two differ.

Choices: who sends what to whom, or what happens in which order → Flow. An amount that responds to another → Scrubber or Plot. Code → Trace. A cycle → Loop. Chance → Dots. Space → Scene. Shares of a whole → Split. Two cases → Compare. An amount that builds up or swings over time because of what it did before → Interactive, a drawing you program (`cards prompt`, "Writing an Interactive"); keep it under 300px tall, and prefer the others when they can show it. Also allowed: Delta, Steps, Code. Run `cards prompt` once before the first picture: it lists every prop and its limits. A Flow takes one edge per pair of nodes, so a message sent twice is one edge labeled "deal 81, twice". Give every node a real edge, or it lands out of place.

A Flow for "The bank charges the card, but its reply is lost. What should the shop do next?":

```json
{"type": "Flow", "props": {"title": "One order, one lost reply", "values": false, "focus": "shop",
  "nodes": [{"id": "buyer", "label": "Buyer"}, {"id": "shop", "label": "Shop"}, {"id": "bank", "label": "Bank", "note": "charged $40"}],
  "edges": [{"from": "buyer", "to": "shop", "value": 1, "label": "order 81"}, {"from": "shop", "to": "bank", "value": 1, "label": "charge $40"}]}}
```

After they answer "Charge again, the bank never got it", the next turn adds what they said to the same props, and the real edges show what happened:

```json
{"type": "Flow", "props": {"title": "How far did the charge get?", "values": false, "focus": "bank",
  "nodes": [{"id": "shop", "label": "Shop"}, {"id": "net", "label": "Network"}, {"id": "bank", "label": "Bank", "note": "charged $40"}],
  "edges": [{"from": "shop", "to": "net", "value": 1, "label": "charge $40"}, {"from": "net", "to": "bank", "value": 1, "label": "delivered"}],
  "model": {"focus": "net", "note": "lost here", "edges": [{"from": "shop", "to": "net", "label": "charge $40"}]}}}
```

A small simulator for "Drag to try 6. A thousand clients failed at the same moment. When do they all come back?":

```json
{"type": "Scrubber", "props": {"title": "Wait before each retry", "param": {"label": "Try", "min": 1, "max": 8, "step": 1, "initial": 1, "format": "int"},
  "rows": [{"label": "Seconds each client waits", "expr": "2 ^ (x - 1)", "accent": true}], "format": "int"}}
```

A Trace that stops before the answer, for "Line 3 runs next. What is in `a` after it?":

```json
{"type": "Trace", "props": {"title": "Two names", "code": "a = [1, 2]\nb = a\nb.append(3)",
  "steps": [{"line": 1, "vars": [{"name": "a", "value": "[1, 2]"}]}, {"line": 2, "vars": [{"name": "a", "value": "[1, 2]"}, {"name": "b", "value": "[1, 2]"}]}]}}
```
