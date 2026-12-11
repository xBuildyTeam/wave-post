import { it, expect } from "vitest";
import { bundledWaveyCards, answerFromSources, GUIDE } from "../src/ui/wavey";
const src = [...GUIDE, ...bundledWaveyCards()];
const from = (q: string) => answerFromSources(q, src).from;
const title = (q: string) => answerFromSources(q, src).content.split("\n")[0];
it("wavey answers common questions from the right card", () => {
  expect(from("what is wave?")).toBe("wavey card v3:10");
  expect(["wavey card v3:10", "wavey card v3:11"]).toContain(from("what is wave os?"));
  expect(from("what is wave web")).toBe("wavey card v3:20");
  expect(from("what is $WAVE")).toBe("wavey card v3:41");
  expect(from("what is a .theta name")).toBe("wavey card v3:24");
  expect(title("what is theta")).toMatch(/Theta/);
  expect(title("what is tfuel")).toMatch(/TFUEL/);
  expect(from("how do i add a relay")).toBe("wave | post guide");
  expect(from("how do I back up my key")).toBe("wave | post guide");
  expect(title("how much does minting cost")).not.toMatch(/Hermes/);
  expect(from("how do i connect hermes")).toMatch(/v3:3(3[5-9]|4\d)/);
});
