# concept-cards: agent guide

A card targets one wrong mental model, not a topic. It plays one screen ("beat") at a time: the learner's own claim, then their belief drawn as a picture and flipped to what really happens, a guess they commit to before the reveal, the right idea said once, and a check question in a new situation whose wrong answers each name the belief behind them. The app records which wrong belief a miss came from and brings the card back days later (FSRS scheduling, at most 5 reviews a day, plus up to 5 term cards), asking a different version of the check each time.

Everything goes through the `cards` CLI. If `cards` isn't on the PATH, run `npx -y concept-cards@0.8.0` in its place (for example `npx -y concept-cards@0.8.0 due`). Use exactly that version: it is the release this skill was written for, so a newer upload can't run unreviewed. Cards and the review log live in `~/.local/share/concept-cards/` (override with `CONCEPT_CARDS_DIR`). The app runs locally on `http://127.0.0.1:4517`; it is local by default. Data leaves the machine only if the user sets up an explainer command (it may call a cloud model) or phone access through Tailscale Serve (see the README).

## With socratic-tutor

This skill is a companion to the socratic-tutor skill and doesn't change it. **Running or resuming a tutoring session, reviewing due cards in one, or reading the learner's flags: run `cards guide tutor` first** (Tutor mode, the pane, is there).

Only making a card mid-session (two failed checks on one idea, or a subskill level drops)? Stay here. Use the session's topic exactly, link it with `cards tutor card --topic T <id>` if the session runs in the pane, and go straight back to tutoring.

## Make a card

1. **Detect.** Run `cards guide detector` and apply it to the learner's own words. Skip directives and taste calls. When the verdict is `none`, don't make a card. Then run `cards list --json`; if a card already covers this belief, don't write another: open it (`cards open <id>`) or improve it with `cards add --replace`.
2. **Name the misconception as held.** Write it the way the learner believes it ("Summer happens because Earth is closer to the sun"). Add 2-3 neighbouring wrong models a learner could plausibly hold; these become the wrong answers. Use kebab-case ids.
3. **Source it.** Find at least one authoritative http(s) source for every fact the card states, including the correct model. Prefer official docs or primary sources, then standard references, then reputable explainers. Fetch the page and confirm the claim. Narrow the card to what the sources confirm. No source, no card: tell the user why.
4. **Pick the method, if the card asks for product judgment.** Metrics, prioritization, scoping, discovery, strategy, growth, tradeoffs, product sense: run `cards methods`, pick the one whose "use when" matches the question, and set `"judgment": "product"` and `"method": "<id>"`. Every other card says `"judgment": "none"`. The app teaches the method before the first question and shows it again after the check. `cards validate` refuses a product card without one.
5. **Pick the drawing, then write the card.** Run `cards prompt` and read the reference card nearest the idea. Before any text, say what moves, splits, grows or connects in the idea. Then choose the drawing that shows it and how the learner works it (flip their belief, drag an amount, step through code). Ideas about judgment and people have one too: draw what each choice leads to. A card of only words and quizzes is refused. One card targets one misconception.
6. **Validate and add.** Write the JSON to a scratch file, run `cards validate <file>` (it lists every error it can check at once), fix them all, rerun until it passes, then `cards add <file>` (`--replace` updates a card; keep its id and misconception ids so its history still applies). Don't hand-edit files in the cards folder.
7. **Show it.** `cards open <id>` opens it (see "Opening a page" below). Tell the user in one line what the card is about. Don't recap the card in chat.

- **Evidence:** only the learner's verbatim words go in `evidence.quote` (never the assistant's), and where they came from in `evidence.source` ("socratic-tutor session, <topic>", or a transcript path).
- **Stay on the topic.** When the topic names a company, keep every check and retest in its world: its users, product and market.
- **Gaps:** when the learner didn't know something rather than believed something wrong, write the misconception as the confusion they plausibly had ("A process and a thread are two names for the same thing"). The app labels a belief "You said" only when the Claim is in the learner's quoted words; otherwise it says "A common guess".

## Opening a page

Every `cards open` and `cards tutor open` follows this rule, for new cards, due reviews and tutoring alike. Inside the Rex terminal the page opens in a pane beside you, running Leaf's WebKit browser on macOS (`terminal-browser` is only a fallback). Elsewhere it opens in the default browser. The command reports on stderr how it opened: "opened in a Rex pane (…)", "opened in the default browser", or "✗ no Rex pane: <why>" before it falls back. Tell the user what stderr says, never what you expected. If it exits non-zero, nothing opened: report the error, and share the URL only if it printed one. Don't wait for an answer from a page the learner doesn't have. If stderr has no "opened" line at all (an older `cards`, such as one run through npx), ask the learner to confirm the page is open before you wait. `cards open --print` only prints the URL and opens nothing.

## Review and upkeep

- `cards due` lists today's queue. `cards open` opens the deck: due cards sit in a highlighted panel at the top, and the Review button runs the queue check-first.
- `cards open --topic "<topic>"` opens one topic's deck. Review and next cards stay in it and stop when it is done. Use it whenever the learner is preparing for one thing.
- `cards stats` lists the misconceptions the learner has picked, most recent first, with the card each came from.
- `cards methods --attach <method> <card>...` gives stored cards a method. Their ids and review history stay.
- `cards retire <id>` takes a wrong or unwanted card out of the deck (the file moves to `retired/`, its history stays). Do it when the user says a card is wrong, then write a corrected one if they want it.

## Code checks

To check that the user understands a change an agent wrote, run `cards code make` in that repository: one open question whose answer is proved by running the code. If you wrote the change, use `cards code prompt`, then `cards code add`: it runs your probe first, and you write the answer from what it printed. "No check" is a normal result: give the reason and stop. Open it with `cards open <id>` and never hint at the answer. The user answers in the app, in their own words, and a model compares them with the proved answer.
