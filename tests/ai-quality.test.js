const assert = require("node:assert/strict");
const test = require("node:test");
const evaluate = require("./ai-quality.cjs");

test("bilingual labelled replay keeps ambiguous and misleading model choices for review", async () => {
  const result = await evaluate(false);
  assert.equal(result.cases, 12);
  assert.equal(result.autoMoved, 6);
  assert.equal(result.keptForReview, 6);
  assert.equal(result.wrongAutoMoves, 0);
  assert.equal(result.errors, 0);
  assert.ok(result.correctSuggestions < result.suggested, "the replay includes incorrect top choices");
});
