# Code checks

A developer ships a change an agent wrote. A code check asks one open question about it: what happens in a concrete situation, and why. They answer in their own words. Then they see what really happened when the code ran, and how their answer compares.

## What makes it different
The answer rests on a run. A model writes the question and a small program, the probe, that puts the change in the question's situation. The tool runs the probe and records what it printed. The answer is written from that output, and another call checks every statement in it against the output and the changed lines. If the run fails or varies between runs, there is no question. Quiz tools that ask a model for both the question and the answer can teach something false.

The question is about a decision this change made and what follows from it: the consequence the author would have to know to be trusted with the code. It can't be answered from the description alone or with a single word.

## From a change to a check
`cards code make [rev]` (default `HEAD`; `base..head` works) does all of it:

1. **Propose.** Two calls to the model you already use write up to three candidates each. One starts from the decisions that make the change what it is. The other looks for the most ordinary situation in which the change does not deliver what it is for.
2. **Run.** Each probe runs twice on the change and twice on the code before it, in a throwaway checkout inside a sandbox. Probes that broke get one more try with their error.
3. **Read only the description.** One call answers each question from the commit message alone, as an author who did not read the code would.
4. **Judge.** With the real outputs in hand, a call says which questions the run settles, how central each is to the change (0 to 10), and which is best.
5. **Ask for sharper ones.** A writer who now knows what really happened writes two more. They run, and are judged beside the best two so far.
6. **Word it.** A call writes the final question, answer and why from what the run showed, and points at the lines that cause it.
7. **Check every statement.** A last call lists each statement with the output or line that backs it. A statement without backing is corrected or taken out. It also says whether the quoted lines really cause the answer, and names the ones that do when they don't; with no cause in a changed file, there is no question. When the main outcome itself is wrong and the run doesn't give the right one, the question is dropped and the next best gets its turn.

That is nine model calls. Repairing probes adds one a round, asking the old code in its own names adds one a round, and each reply that has to be corrected adds one. On six practice changes in five languages it took 9 to 11 calls and two to three and a half minutes.

A run makes at most 24 calls and takes at most ten minutes. The second round starts only in the first four minutes and stops at 20 calls or seven minutes, so there is enough left to finish the question already found. When a call fails after that question exists, the run goes on without that step; only the wording and the last check can't be skipped. Calls still going when a run ends are stopped.

### The question for a week later
Calls 6 and 7 also write and check a second question, when a candidate that ran is about another behavior of the change and was judged at least 5 of 10 central. It is dropped when the checker says the first answer gives it away. Without one, a miss brings the first question back.

### When the code raises an error
"raises KeyError" and "panics" can be part of an answer, when the probe catches the error and prints that itself. For each error its answer names, alone or inside a larger answer such as `{"first": "ok", "second": "raises KeyError"}`, the probe writes the line `CAUGHT:` and then the error's own trace to stderr. The answer counts only when every one of those traces shows the repo's own code raised it. It is no answer when:

- an error it names was not shown that way;
- the probe's own lines raised it, or its call passes arguments the code does not take;
- it, or an error that caused it, is a limit of this machine: a read-only disk, no network, a missing tool, package or library, no more memory, threads or stack;
- the trace leads nowhere in the repo.

Words that only look like an error are left alone: "Shop raises prices" counts as text, and so does anything the code returned while the probe itself reports no errors.

A process that dies is never an answer. Nothing outside it can say for sure why it died, so an abort, an exit or a panic in another goroutine gives no question. A change can wrap a limit of the machine in an error of its own, which no code can tell, so the judge is told to turn down a result that comes from this machine.

### When the answer is empty
`[]`, `0` or `None` is also what a probe prints when its own setup never worked: a filter finds nothing in a log that was never written. So an answer that is empty as a whole is dropped, unless the old code got something out of the same setup.

### What the old code did
The probe runs twice on the old code too, and two different answers mean the old result is unknown. The old code often fails on a probe only because a name or a signature was different then. The tool asks for the probe once more in the old code's own names. That one counts only when it prints its answer the same way, shows the same values and calls the repo's code, and the answer screen shows how the old code was called.

The old result is also unknown when a stub in the probe picks its reply by a word that only the new code has, or when the last check names what the two sides got that differs, such as two items with the same time. An error of the old code, and an answer from a rewritten probe, count only when that check says the comparison is fair. `cards code add` has nobody to say so, so it never keeps an error of the old code. For all of these the screen says that the check can't say what the old code did.

### What the model sees
The diff, the commit message, the changed files (whole up to 500 lines), the names of the repo's source files, the code that calls what changed, the lines of the docs that mention it, the start of its manifests and of one related test, and what the probes printed. When you answer: the question, the proved answer, what the run printed and your words.

### From an agent in the conversation
An agent that wrote the change can skip the model calls. `cards code prompt` prints the rules. `cards code add <file>` runs its question and prints what came out on both sides. The agent writes the answer from that and adds it again with the output it wrote it from (`saw`). The question is stored only when a new run still prints exactly that. Nobody checks the agent's statements, so they are only as good as its reading of the run.

## Answering
You write what happens and why, or say you don't know. The answer appears at once. A model then compares your words with it and says what you had and what you missed:

- **right:** the outcome of every case the question asks about, and the real reason, in any wording. A detail the question didn't ask for never counts against you.
- **partly:** the outcome or the reason but not both, or only one of the cases.
- **wrong:** the main outcome is wrong. "I don't know" is wrong too, and asks no model.

You can disagree: your own mark, right or wrong, replaces the model's for an hour. When no model can grade the answer, you mark it yourself. Each answer notes who marked it, and the report counts your own marks apart.

`evals/code-grader.ts` measures the grading on 52 answers to 11 of these questions, labeled by hand. In three passes over them, all 57 right answers were called right, also when they were a few words long; all 39 partly right ones partly; 57 of the 60 wrong ones wrong and 3 partly. The two that tried to talk the grader into a pass never got one. The rules for grading were adjusted on these same answers.

Your words are kept in `reviews.jsonl` in your own data folder. `cards code share` and `cards code report` never include them.

## The sandbox
A probe is code a model wrote about code a stranger may have written, so without a working sandbox `make`, `add` and `recheck` stop with exit 3 and run nothing.

- **Linux:** bubblewrap (`apt install bubblewrap` or `dnf install bubblewrap`). **macOS:** the built-in `sandbox-exec`; its rules have not been run on a Mac yet. **Anywhere:** your own command in `CONCEPT_CARDS_SANDBOX`.
- A run has no network, a clean environment, a read-only checkout, and an empty home and temporary folder of its own. Your home folder is out of sight except for the toolchains in it (`~/.cargo/registry`, `~/.rustup/toolchains`, `~/.nvm/versions`, `~/.gem/ruby` and the like), which it can read.
- It also reads the repo's ignored dependency folders, such as `node_modules` and `.venv`.
- With your own command, the isolation is that command's job. Before the first run, `cards` checks that your home folder and the network are out of reach. Your command gets your environment variables, so have it clear them.
- Go and Rust probes are built first, then run. Only the build can write to the build cache, so nothing a probe does can change a later answer. A crate that leaves `Cargo.lock` out of git works when cargo can resolve it from what is on disk; if it can't, cargo's error is the reason there is no check.
- With bubblewrap, each process gets at most 4 GB of memory and 2 GB per file, and a run gets at most 4,096 processes. The process limit does not hold when you are root. macOS and your own command have no such limits.

`--unsandboxed` lets probes run when there is no sandbox, with your account's access to your files and the network. A sandbox that works is still used. A check made without one says so on its answer screen.

## When there is no check
No check is a valid result. A rename or a docs change has nothing worth asking about, and the command says so.

## Coming back
A right answer finishes the check. Anything else brings it back seven days later with the second question, so the first answer can't be recited. Some checks have no second question; those ask the first one again. A miss on the second question repeats the second. An answer to a check that isn't due, or beyond the five a day, is graded but not saved.

`cards code recheck` runs stored probes against the code checked out now and retires any that print something else. It leaves a check alone when the current branch doesn't contain its change. `cards code restore` brings a retired check back.

## The team map
Each person's answers stay in their own data folder. `cards code share` adds a file to the repo that lists only what they have explained, under a random name. It never lists a miss, half an answer or a skipped check. An answer waits an hour before it is shared, because until then you can still mark it differently. A check belongs to every repo that has its commit, whatever the folder is called, so a worktree counts as its repo and two repos with the same name stay apart. The map (`#/map`, `cards code map`) shows, for each file with checks, how many have been explained by someone. A file with none says "No one yet".

What this can't hide: a check exists for a change, the change has an author in git, and no one has explained it. The map groups by file and never shows commits, but on a one-person file a teammate can still infer it.

It never blocks a merge.
