# concept-cards

![concept-cards: the ideas you get wrong, turned into cards that come back](https://raw.githubusercontent.com/SZoloth/concept-cards/main/docs/launch.png)

concept-cards is an agent skill and local app. When your tutoring agent catches an idea you have wrong, it turns that idea into a short interactive card and brings the card back days later to check that the right idea stuck.

It is a companion to Jane Street's [socratic-tutor](https://github.com/janestreet/agent_skills) skill and works without changing it. It runs on your machine: cards are JSON files in a local folder, and they open in a web app served from `127.0.0.1:4517`.

![A concept card, one screen at a time](https://raw.githubusercontent.com/SZoloth/concept-cards/main/docs/demo.gif)

## What a card does

A card targets one belief, such as "summer happens because Earth is closer to the sun". It plays one screen at a time:

1. Your own words, quoted.
2. Your belief drawn as a picture, which you flip to see what actually happens. Cards draw with 18 kinds of screen: columns, flow maps, curves, before-and-after, two cases side by side, feedback loops, dot grids for chance, small physics drawings, a grid of things against properties, step-through code, and more.
3. A guess or prediction you commit to before the answer appears.
4. The right idea, said once.
5. A check question in a new situation. Each wrong answer names the belief behind it, so a miss tells you which wrong idea is still there.

Most drawings come from a fixed kit. When an idea only shows itself over time, such as a warehouse that swings between empty and overflowing, the agent can program a small simulator for that card. It runs in a sandbox with no network and no access to the app. A card can also carry a "Go deeper" section with the long explanation and an example worked by hand; it stays closed until you open it.

Cards don't assume you know their jargon. Each domain term on a card (an acronym, a product name, a trade phrase) is underlined, and it explains itself on hover or tap: what it means in plain words, a concrete example, and why it matters on this card. Before a topic's first card, the deck asks which of its terms you couldn't explain to a friend and gives a short primer on those. Select any other phrase to ask for an explanation, an example, or why it matters, or to send it to your tutor.

A term you flagged, or opened on purpose (a click, a tap or Enter on it), becomes a term card in that topic. It shows the term in a sentence where one of your cards uses it and asks what it means there, with other terms' meanings from the same topic as the wrong answers. Term cards come before the cards that use them, and missing a card that uses a term brings that term card back the same day. They come from the glossaries, so there are no extra files.

A right answer can be a lucky guess. Press g ("I guessed") after one: on a check, the card comes back tomorrow instead of in three days, and the tutor hears about it.

A card can also walk through one concrete workday for its idea ("A Tuesday at a sensor company": who does what at 9:00, 9:30, 11:00). It opens in a drawer from the bottom, but only once it can't give an answer away.

After "I guessed", or on a check marked for it, the card asks you to say the idea in your own words. If you've set up a local model (below), it checks them against the card and says what you got and what you missed. Either way your tutor sees them.

Everything works from the keyboard: Enter moves on, 1 to 4 answers, g marks a guess, i lists the card's terms, m flips the picture, t opens the workday walk-through, and ? lists the rest.

Cards come back on a spaced-review schedule ([FSRS](https://github.com/open-spaced-repetition/ts-fsrs)), at most five a day, plus up to five quick term cards. Reviews rotate through the check question and up to three other versions of it, so the same question doesn't come back every review.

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

The skill is a pointer: the agent guide ships inside the tool, and `cards guide` prints it. When `cards` isn't installed, the skill runs it through `npx`, pinned to the exact release the skill shipped with. To install it globally instead, run `npm install -g concept-cards`.

## Use it

Ask your agent to tutor you with both skills:

> Use socratic-tutor with concept-cards to teach me how HTTPS works. Review any due cards first.

When you fail two checks on the same idea, the agent makes a card and opens it. Naming concept-cards matters: socratic-tutor doesn't call it on its own. Agents often load it anyway from its description, but naming it makes sure.

You can also ask directly: "make a card for this", "what's due?".

### The feed

Open `#/feed` in the app, or press `f` on the deck, to scroll your cards like a social feed. Each post opens on a card's check. Cards due for review come most often, mixed with up to three new cards a round and practice on cards you already know. Practice answers don't change your schedule. After you answer, the post shows the card's picture, and the rest of the card sits to the right. Snap mode shows one post per screen, for a phone. Timeline is a scrolling list.

The server listens only on your own machine. To use the feed on your phone, run `tailscale serve --bg --https=4517 http://127.0.0.1:4517`, open your machine's Tailscale address on port 4517, and add the page to your Home Screen. The app has no login, so any device on your tailnet that can reach that port gets the whole app, not just the feed: your cards, your tutoring sessions, and every action the app can take. If you share your tailnet, limit port 4517 to your own devices with Tailscale access rules first.

### Tutor in the pane

concept-cards can also be the whole interface for a socratic-tutor session. Ask for it by name:

> Use socratic-tutor with concept-cards in the pane to teach me how HTTPS works.

The agent stays the tutor and asks each question in the pane. The scenario's facts (sizes, speeds, limits) sit right above the answer box, and you answer in a text box or pick an option. A live skill map shows each subskill's level and what earned it. If you think a level is wrong, say so there, and the tutor probes that subskill next. Highlight a phrase in the question and press Ask tutor, and the tutor answers right away, under the question, without waiting for your answer. The session is saved as a log, so a new conversation, or a different agent, resumes where you stopped.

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

`cards open` opens the card in your default browser. If you run your agent inside the Rex terminal app, it opens in a split pane beside the conversation instead, using Leaf's WebKit browser (Terminal Browser is a fallback). Opening the same kind of page again from the same conversation replaces its Leaf pane. It prints how it opened on stderr, and exits non-zero when nothing opened.

To try the demo cards without an agent, load the ones that come with the package:

```sh
npx -y concept-cards@latest add --examples
npx -y concept-cards@latest open
```

## How cards are made

The agent writes a card as JSON against 18 screen types, from Claim, Split (where a total goes) and Flow (who sends what to whom) to Plot, Compare (two cases you flip between), Scene (a small drawing), Loop (a feedback cycle), Dots (counts for chance and risk) and Trace (stepping through code). The agent picks the screens and writes the content. For an idea none of them can show, it can program one small drawing per card, which runs in a sandbox with no network and no access to the app. `cards add` rejects a card that breaks the rules: every fact needs a source link, the check must test the belief that started the card, formulas must work across the whole range of their slider, and every domain term needs a glossary entry. Cards follow a writing standard based on Simplified Technical English (ASD-STE100): short sentences, one idea each, active voice, and one word for one meaning. `cards validate` rejects the worst breaks and warns on the rest.

## Your data

Your data lives in `~/.local/share/concept-cards/` (set `CONCEPT_CARDS_DIR` to move it). The review log is append-only, and the schedule is recomputed from it. Each tutoring session is an append-only log in `sessions/`, and the skill map is rebuilt from it the same way. `signals.jsonl` records what you tell the app outside an answer: terms you flagged before a deck, right answers you marked as guesses, phrases you asked about, and ideas you put in your own words.

Selecting a phrase that no glossary covers can ask a model to explain it, but only one you set up. Put a command in `config.json` in the data folder, such as `{"explain": ["ollama", "run", "llama3.2"]}`, or set `CONCEPT_CARDS_EXPLAIN`. The command reads the prompt on stdin and prints the answer. Without one, nothing leaves your machine, and only glossary terms explain. The same command checks answers you write in your own words; without it, they go to your tutor unchecked.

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
