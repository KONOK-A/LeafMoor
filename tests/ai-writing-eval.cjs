// Explicit paid acceptance only. No access to browser storage, bookmarks or user webpages.
// node tests/ai-writing-eval.cjs --live <report.json> [--retry <fixture-id>]
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const fakeIndexedDB = require("./helpers/ai-indexed-db");
const cases = require("./fixtures/ai-writing-cases.json");

const projects = [
  { id: "engine", name: "UE 学习", aiKeywords: ["Nanite", "Unreal Engine"], note: "虚幻引擎的编辑器与使用方法" },
  { id: "render", name: "Rendering", aiKeywords: ["motion vectors", "光线追踪"], note: "渲染算法、光照和图形调试" },
  { id: "git", name: "Git", aiKeywords: ["rebase", "git bisect"], note: "版本控制与提交历史" }
];

async function run(reportPath, retryId) {
  const key = process.env.LEAFMOOR_EVAL_KEY;
  if (!key) throw new Error("Missing LEAFMOOR_EVAL_KEY");
  const report = fs.existsSync(reportPath) ? JSON.parse(fs.readFileSync(reportPath, "utf8"))
    : { model: "deepseek-flash", limit: 10, attempts: [], results: {} };
  if (report.model !== "deepseek-flash" || report.limit !== 10 || !Array.isArray(report.attempts)) throw new Error("Invalid evaluation ledger");
  const persist = () => {
    fs.writeFileSync(reportPath + ".tmp", JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(reportPath + ".tmp", reportPath);
  };
  for (const entry of report.attempts) {
    if (!entry.result && report.results[entry.id]) entry.result = report.results[entry.id];
  }
  // Only this wrapper can reach the network. Reserve the attempt before sending, including unknown outcomes.
  let current = "connection";
  const fetcher = async (url, options) => {
    if (String(url) !== "https://api.deepseek.com/v1/chat/completions" || options.method !== "POST" ||
        options.redirect !== "error") throw new Error("Unexpected request");
    const body = JSON.parse(options.body);
    if (body.model !== report.model || body.max_tokens !== 512 || body.thinking?.type !== "disabled") throw new Error("Unexpected model settings");
    if (report.attempts.length >= 10 || (report.attempts.some(entry => entry.id === current) && current !== retryId)) {
      throw new Error("Request budget exhausted or already attempted");
    }
    const entry = { id: current, status: "outcome_unknown" };
    report.attempts.push(entry);
    persist();
    const response = await fetch(url, options);
    entry.status = response.status;
    const result = await response.clone().json().catch(() => null);
    if (result?.usage) {
      entry.inputTokens = result.usage.prompt_tokens;
      entry.outputTokens = result.usage.completion_tokens;
    }
    persist();
    return response;
  };

  const db = fakeIndexedDB();
  const ctx = vm.createContext({ indexedDB: db, crypto: webcrypto, URL, TextDecoder, AbortController, setTimeout, clearTimeout, fetch: fetcher });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../ai-model.js"), "utf8"), ctx);
  const api = ctx.LeafMoorAIModel;
  const settings = async (type, payload = {}) => {
    const r = await api.handleSettings({ type, ...payload });
    if (!r.ok) throw new Error(r.error);
    return r;
  };
  const { id } = await settings("AI_PROFILE_SAVE", { profile: { name: "Isolated evaluation", endpoint: "https://api.deepseek.com/v1", model: report.model, key } });
  if (!report.connectionPassed) {
    await settings("AI_PROFILE_TEST", { id, deepSeekEvaluation: true });
    report.connectionPassed = true;
    persist();
  } else {
    // This disposable test profile already passed the synthetic test recorded for this run.
    db.records.get("current").profiles.find(p => p.id === id).tested = true;
  }
  const { config } = await settings("AI_CONFIG_UPDATE", { config: { enabled: true, activeId: id, autoWrite: true, autoApply: true } });
  for (const fixture of cases) {
    current = fixture.id;
    if (retryId && retryId !== "connection" && retryId !== current) continue;
    if (report.attempts.some(entry => entry.id === current) && retryId !== current) continue;
    const item = { title: fixture.title, description: fixture.description || "", url: "https://docs.example.org/" + current };
    const local = api.prepare(item, fixture.manual ? [] : projects);
    try {
      const decision = await api.classify(config, item, local.candidates, fixture.body || "", undefined, {
        write: true, bodySource: fixture.body ? "public" : "metadata", deepSeekEvaluation: true
      });
      const moved = !!(decision.choice && decision.choice === local.evidenceId && decision.clear);
      report.results[current] = { title: decision.writing?.title, description: decision.writing?.description,
        choice: decision.choice, alternatives: decision.alternatives, autoMove: moved, assess: fixture.check };
    } catch (error) {
      report.results[current] = { error: error.message };
      persist();
      if (["AUTH_ERROR", "RATE_LIMIT", "HTTP_ERROR", "NETWORK_ERROR", "TIMEOUT"].includes(error.message)) throw error;
    }
    const attempt = report.attempts.findLast(entry => entry.id === current);
    if (attempt) attempt.result = report.results[current];
    persist();
  }
  console.log("Recorded", report.attempts.length, "requests;", Object.keys(report.results).length, "fixture results.");
}

const [, , mode, output, retryFlag, id] = process.argv;
if (mode !== "--live" || !output || (retryFlag && (retryFlag !== "--retry" || !["connection", ...cases.map(c => c.id)].includes(id)))) {
  console.error("Usage: --live <report.json> [--retry <fixture-id>]");
  process.exitCode = 1;
} else {
  run(path.resolve(output), id).catch(error => { console.error(error.message); process.exitCode = 1; });
}
