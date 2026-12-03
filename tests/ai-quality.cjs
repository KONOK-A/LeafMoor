// node tests/ai-quality.cjs            Offline, scripted answers exercise the gates.
// node tests/ai-quality.cjs --live     Explicit opt-in. One synthetic connection test plus one call per case.
// Set LEAFMOOR_EVAL_ENDPOINT, LEAFMOOR_EVAL_MODEL and optionally LEAFMOOR_EVAL_KEY for --live.
// All examples are hand-labelled fixtures. No user profile or collection is opened.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const fakeIndexedDB = require("./helpers/ai-indexed-db");
const { projects, cases } = require("./fixtures/ai-topics.json");

async function evaluate(live) {
  let example;
  const fetcher = live ? fetch : async (_url, init) => {
    const { messages } = JSON.parse(init.body);
    const { candidates } = JSON.parse(messages[1].content);
    const name = example ? projects.find(p => p.id === example.mock)?.name : "Recipes";
    const choice = candidates.find(p => p.name === name)?.alias ?? null;
    const answer = { choice, alternatives: [], clear: choice !== null, reason: "Synthetic decision" };
    return Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }] });
  };
  const context = vm.createContext({
    indexedDB: fakeIndexedDB(), crypto: webcrypto, URL, AbortController, TextDecoder, setTimeout, clearTimeout, fetch: fetcher
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../ai-model.js"), "utf8"), context);
  const api = context.LeafMoorAIModel;
  const profile = live
    ? { name: "Evaluation", endpoint: process.env.LEAFMOOR_EVAL_ENDPOINT, model: process.env.LEAFMOOR_EVAL_MODEL, key: process.env.LEAFMOOR_EVAL_KEY }
    : { name: "Fixture", endpoint: "https://model.example.org/v1", model: "mock" };
  if (!profile.endpoint || !profile.model) throw new Error("Set LEAFMOOR_EVAL_ENDPOINT and LEAFMOOR_EVAL_MODEL before opting into live requests.");
  const request = async (type, payload) => {
    const result = await api.handleSettings({ type, ...payload });
    if (!result.ok) throw new Error(result.error);
    return result;
  };
  const { id } = await request("AI_PROFILE_SAVE", { profile });
  await request("AI_PROFILE_TEST", { id });
  const { config } = await request("AI_CONFIG_UPDATE", { config: { enabled: true, activeId: id } });
  const metrics = { cases: cases.length, suggested: 0, correctSuggestions: 0, autoMoved: 0, wrongAutoMoves: 0, keptForReview: 0, noMatch: 0, errors: 0 };
  for (example of cases) {
    const item = { title: example.title, description: example.description, url: "https://docs.example.org/article/" + example.id };
    const { candidates, evidenceId } = api.prepare(item, projects);
    let answer;
    try { answer = await api.classify(config, item, candidates, ""); }
    catch { metrics.errors++; metrics.keptForReview++; continue; }
    if (answer.choice) {
      metrics.suggested++;
      if (example.expected.includes(answer.choice)) metrics.correctSuggestions++;
    } else metrics.noMatch++;
    if (answer.clear && answer.choice && answer.choice === evidenceId) {
      metrics.autoMoved++;
      if (!example.expected.includes(answer.choice)) metrics.wrongAutoMoves++;
    } else metrics.keptForReview++;
  }
  return metrics;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const live = args.length === 1 && args[0] === "--live";
  assert.ok(!args.length || live, "Use no arguments for the offline replay or --live to test a configured endpoint.");
  evaluate(live).then(metrics => {
    console.log(JSON.stringify({ mode: live ? "live-labelled-fixtures" : "mock-replay", ...metrics }, null, 2));
    if (metrics.errors || metrics.wrongAutoMoves) process.exitCode = 1;
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = evaluate;
