import { it, expect } from "vitest";
import { bundledWaveyCards, answerFromSources, GUIDE } from "../src/ui/wavey";
it("wavey answers common questions from its cards", () => {
  const src = [...GUIDE, ...bundledWaveyCards()];
  expect(answerFromSources("what is wave?", src).from).toBe("wavey card v3:10");
  expect(answerFromSources("what is theta", src).content).toMatch(/Theta/);
  expect(answerFromSources("what is tfuel", src).content).toMatch(/TFUEL/);
  expect(answerFromSources("how do i add a relay", src).from).toBe("wave | post guide");
});
