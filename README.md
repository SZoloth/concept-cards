# concept-cards

![concept-cards: the ideas you get wrong, turned into cards that come back](https://raw.githubusercontent.com/SZoloth/concept-cards/main/docs/launch.png)

concept-cards is an agent skill and local app. When your tutoring agent catches an idea you have wrong, it turns that idea into a short interactive card and brings the card back days later to check that the right idea stuck.

It is a companion to Jane Street's [socratic-tutor](https://github.com/janestreet/agent_skills) skill and works without changing it. It runs on your machine: cards are JSON files in a local folder, and they open in a web app served from `127.0.0.1:4517`.

![A concept card, one screen at a time](https://raw.githubusercontent.com/SZoloth/concept-cards/main/docs/demo.gif)

## What a card does

A card targets one belief, such as "summer happens because Earth is closer to the sun". It plays one screen at a time:

1. Your own words, quoted.
2. Your belief drawn as a picture, which you flip to see what actually happens. Cards draw with 16 kinds of screen: columns, flow maps, curves, before-and-after, feedback loops, dot grids for chance, small physics drawings, a grid of things against properties, step-through code, and more.
3. A guess or prediction you commit to before the answer appears.
4. The right idea, said once.
5. A check question in a new situation. Each wrong answer names the belief behind it, so a miss tells you which wrong idea is still there.

Everything works from the keyboard: Enter moves on, 1 to 4 answers, m flips the picture, and ? lists the rest.

Cards come back on a spaced-review schedule ([FSRS](https://github.com/open-spaced-repetition/ts-fsrs)), at most five a day. Reviews rotate through the check question and up to three other versions of it, so the same question doesn't come back every review.

## Install

You need Node 20 or newer and an agent that supports `SKILL.md` skills, such as Claude Code or Codex.

**With the [skills CLI](https://github.com/vercel-labs/skills)**, install socratic-tutor and concept-cards:

```sh
npx skills add janestreet/agent_skills --skill socratic-tutor
npx skills add SZoloth/concept-cards
```

**Or as a Claude Code plugin:**

```
/plugin marketplace add SZoloth/concept-cards
/plugin install concept-cards@concept-cards
```

When `cards` isn't installed, the skill runs it through `npx`, pinned to the exact release the skill shipped with. To install it globally instead, run `npm install -g concept-cards`.

## Use it

Ask your agent to tutor you with both skills:

> Use socratic-tutor with concept-cards to teach me how HTTPS works. Review any due cards first.

When you fail two checks on the same idea, the agent makes a card and opens it. Naming concept-cards matters: socratic-tutor doesn't call it on its own. Agents often load it anyway from its description, but naming it makes sure.

You can also ask directly: "make a card for this", "what's due?".

### Tutor in the pane

concept-cards can also be the whole interface for a socratic-tutor session. Ask for it by name:

> Use socratic-tutor with concept-cards in the pane to teach me how HTTPS works.

The agent stays the tutor and asks each question in the pane. The scenario's facts (sizes, speeds, limits) sit right above the answer box, and you answer in a text box or pick an option. A live skill map shows each subskill's level and what earned it. If you think a level is wrong, say so there, and the tutor probes that subskill next. The session is saved as a log, so a new conversation, or a different agent, resumes where you stopped.

```sh
cards tutor state                 # your tutoring sessions
cards tutor open --topic "HTTPS"  # open one in the pane
```

```sh
cards open            # the deck, grouped by topic; due cards at the top
cards due             # today's reviews
cards list            # every card and when it's next due
cards stats           # wrong answers you've chosen on checks, most recent first
cards retire <id>     # remove a card that's wrong
cards add <file>      # add a card (the agent does this)
cards prompt          # the authoring guide the agent follows
```

`cards open` opens the card in your default browser. If you run your agent inside the Rex terminal app, it opens in a split pane beside the conversation instead.

To try the three demo cards without an agent, clone the repo and load them:

```sh
git clone https://github.com/SZoloth/concept-cards && cd concept-cards
npx -y concept-cards add examples/*.json
npx -y concept-cards open
```

## How cards are made

The agent writes a card as JSON against a fixed set of 16 screen types, from Claim, Split (where a total goes) and Flow (who sends what to whom) to Plot, Scene (a small drawing), Loop (a feedback cycle), Dots (counts for chance and risk) and Trace (stepping through code). The agent picks the screens and writes the content. It cannot write free-form UI, which keeps every card readable at a narrow pane width. `cards add` rejects a card that breaks the rules: every fact needs a source link, the check must test the belief that started the card, and formulas must work across the whole range of their slider.

## Your data

Your data lives in `~/.local/share/concept-cards/` (set `CONCEPT_CARDS_DIR` to move it). The review log is append-only, and the schedule is recomputed from it. Each tutoring session is an append-only log in `sessions/`, and the skill map is rebuilt from it the same way.

## Development

```sh
pnpm install
pnpm test
pnpm build            # the app into dist/, the CLI into bin/cards.mjs
bin/cards open        # run from source
```

## Credits

socratic-tutor is by Jane Street and MIT-licensed. This project is not affiliated with Jane Street. Rendering uses [json-render](https://github.com/vercel-labs/json-render), and scheduling uses [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs).

MIT license.
