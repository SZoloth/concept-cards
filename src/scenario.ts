// Where a card stops asking and may state its answer: the workday walk-through and a term's why wait for it. Zod-free: the validator and the app share it.
type Spec = { root: string; elements: Record<string, { type: string; props: Record<string, any>; children?: string[] } | undefined> };
type WithScenario = { spec: Spec; scenario?: { from?: string } };

/** Beats that still ask the learner to commit to an answer. A walk-through states the answer, so it waits for them. */
export const commits = (e: { type: string; props: Record<string, any> }) =>
  e.type === "Guess" || e.type === "Order" || e.type === "Matrix" || (e.type === "Split" && !!e.props.ask) || (e.type === "Choice" && e.props.role === "predict");

/** Where the card stops asking: the walk-through's named beat, else the Reframe when it follows every committing
 *  beat, else the check (open once answered). Anything that states the answer waits for this point. */
export function revealFrom(card: WithScenario): string | undefined {
  if (card.scenario?.from) return card.scenario.from;
  const kids = card.spec.elements[card.spec.root]?.children ?? [];
  const lastCommit = kids.reduce((at, k, n) => (card.spec.elements[k] && commits(card.spec.elements[k]!) ? n : at), -1);
  const reframe = kids.findIndex((k) => card.spec.elements[k]?.type === "Reframe");
  return reframe > lastCommit ? kids[reframe] : kids.at(-1);
}

/** Where the card's workday walk-through is first offered, when it has one. */
export const scenarioFrom = (card: WithScenario) => (card.scenario ? revealFrom(card) : undefined);

/** Whether the answer may show at beat `i` of the beats being played (`keys`); `answered` is that beat's state. */
export function revealed(card: WithScenario, keys: string[], i: number, answered: boolean): boolean {
  const from = revealFrom(card);
  if (!from) return true;
  const at = keys.indexOf(from);
  // A review plays only the check, so anything the card offers comes after the answer.
  if (at < 0) return i === keys.length - 1 && answered;
  return i > at || (i === at && (at < keys.length - 1 || answered));
}
