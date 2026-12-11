// main.ts registers its shared state and helpers here at boot; actions.ts reads them. This keeps the minted
// sections one-way (actions never imports main), so each section is its own card.
export const app: Record<string, unknown> = {};
