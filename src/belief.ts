// Whose belief a card draws. A card made from a gap, or seeded from an article, opens on a belief the learner never
// stated, and saying "you said" there puts words in their mouth. Zod-free: the app imports it.
type Drawn = { evidence?: { quote: string }; spec: { elements: Record<string, { type: string; props: Record<string, any> } | undefined> } };

const plain = (s: string) => s.toLowerCase().replace(/['’]/g, "").replace(/[^\p{L}\p{N}$%]+/gu, " ").trim();

/** Whether the card's Claim is in the learner's own quoted words. An elision ("A … B") matches part by part.
 *  A tutor turn's picture has no Claim: its belief is the answer the learner just gave. */
export function ownBelief(card: Drawn): boolean {
  const claim = Object.values(card.spec.elements).find((e) => e?.type === "Claim");
  if (!claim) return true;
  const said = ` ${plain(card.evidence?.quote ?? "")} `;
  const parts = String(claim.props.quote).split(/…|\.{3}/).map(plain).filter(Boolean);
  return parts.length > 0 && parts.every((p) => said.includes(` ${p} `));
}
