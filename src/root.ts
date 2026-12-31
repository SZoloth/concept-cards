import { homedir } from "node:os";
import { join } from "node:path";

// No dependencies: --help names the data folder without loading the validator.
export const root = () => process.env.CONCEPT_CARDS_DIR ?? join(homedir(), ".local/share/concept-cards");
