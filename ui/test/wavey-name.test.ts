import { describe, it, expect } from "vitest";
import { bundledWaveyCards, answerFromSources, GUIDE } from "../src/ui/wavey";
const src = [...GUIDE, ...bundledWaveyCards()];
describe("Wavey answers name questions with edit profile", () => {
  for (const q of ["why does my name show as a code", "how do I change my name", "my name shows random letters", "how do i set my name", "publish my profile name"]) {
    it(q, () => expect(answerFromSources(q, src).content.toLowerCase()).toContain("edit profile"));
  }
});
