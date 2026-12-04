const assert = require("node:assert/strict");
const test = require("node:test");
require("../bilibili.js");
require("../github-page.js");
require("../youtube-page.js");
require("../site-content.js");
require("../ai-writing.js");
const writer = globalThis.LeafMoorWriting;

test("refresh updates writing evidence under an adopted draft and preserves the prior undo identity", () => {
  const item = {
    title: "Chosen title", description: "Chosen summary",
    aiWriting: {
      title: { source: "ai", origin: "page", original: "First title" },
      description: { source: "ai", origin: "page", original: "First summary" }
    },
    originalMetadata: { title: "New page title", description: "New page summary" }
  };
  assert.equal(writer.original(item, "title"), "First title");
  assert.equal(writer.evidence(item).title, "New page title");
  assert.equal(writer.evidence(item).description, "New page summary");
  assert.equal(writer.restoreValue(item, "description"), "New page summary");
  item.aiWriting.title.quickWrite = { previous: { source: "manual", value: "Previous handwritten title", edited: true } };
  assert.equal(writer.evidence(item).title, "New page title");
  assert.equal(writer.restore(item, ["title"], { quickWrite: true }).title, "Previous handwritten title");
  const manual = { ...item, title: "My note", titleEdited: true, aiWriting: { title: { source: "manual" } } };
  assert.equal(writer.evidence(manual).title, "My note");
});

test("legacy GitHub and YouTube descriptions are cleaned for reading and rewriting while manual edits stay intact", () => {
  for (const [url, raw, clean] of [
    ["https://github.com/example/notes", "Offline notes - example/notes", "Offline notes"],
    ["https://youtu.be/jNQXAC9IVRw", "123 views\n绘制光影\n01:20 调整曝光\nShow more", "绘制光影\n01:20 调整曝光"]
  ]) {
    const page = { url, description: raw };
    assert.equal(writer.description(page), clean);
    assert.equal(writer.evidence(page).description, clean);
    assert.equal(writer.description({ ...page, descriptionEdited: true }), raw);
    const rewritten = { ...page, description: "已采用的摘要", aiWriting: {
      description: { source: "ai", origin: "page", original: raw, revision: 1 }
    } };
    assert.equal(writer.description(rewritten), rewritten.description);
    assert.equal(writer.evidence(rewritten).description, clean);
    assert.equal(writer.original(rewritten, "description"), raw);
  }
});

test("Bilibili cleans legacy page summaries for display, rewriting and restore without changing manual text or undo identity", () => {
  const url = "https://m.bilibili.com/video/av12345?p=2";
  const clean = "用 Git 管理笔记，比较两种工作流。";
  const noisy = clean + "，视频播放量 2.3万、弹幕量 10、点赞数 300, 视频作者 示例，作者简介 示例，相关视频：无关内容";
  for (const page of [{ url, description: noisy }, { url, summary: noisy }]) {
    assert.equal(writer.description(page), clean);
    assert.equal(writer.snapshot(page).description, clean);
    assert.equal(writer.evidence(page).description, clean);
  }
  assert.equal(writer.description({ url, description: noisy, descriptionEdited: true }), noisy);
  assert.equal(writer.description({ url: "https://example.org/video/av12345", description: noisy }), noisy);
  const discussion = "如何分析播放量、弹幕量和点赞数？这里还会讨论相关推荐算法。";
  assert.equal(writer.description({ url, description: discussion }), discussion);
  const saved = { url, description: "先前拟写的摘要", aiWriting: {
    description: { source: "ai", origin: "page", original: noisy, revision: 1 }
  } };
  assert.equal(writer.description(saved), saved.description);
  assert.equal(writer.evidence(saved).description, clean);
  assert.equal(writer.original(saved, "description"), noisy);
  assert.equal(writer.restoreValue(saved, "description"), clean);
  assert.equal(writer.restore(saved, ["description"], { quickWrite: true }).description, clean);
});

test("writing keeps per-field sources and detects manual edit-and-revert", () => {
  const page = { title: "Original", description: "Site description" };
  const initial = writer.snapshot(page);
  const edited = { ...page, title: "Edited" };
  writer.recordManualEdits(page, edited);
  const reverted = { ...edited, title: "Original" };
  writer.recordManualEdits(edited, reverted);
  const result = writer.apply(reverted, { title: "Replacement", description: "Generated summary" }, initial);
  assert.equal(result.title, "Original");
  assert.equal(result.aiWriting.title.revision, 2);
  assert.equal(result.description, "Generated summary");
  assert.equal(writer.evidence(result).description, page.description);
  assert.ok(writer.protects(result, "description"));
  assert.equal(writer.restore(result, ["description"]).description, "Site description");
  assert.equal(writer.apply(result, { title: "Replacement" }, initial, { manual: true }), result);
});

test("an edited legacy field retains the pre-writing version and packs have no writing state", () => {
  const legacy = { title: "My manual title", titleEdited: true, summary: "Previous summary" };
  const draft = { title: "New title", description: "New summary" };
  const result = writer.apply(legacy, draft, writer.snapshot(legacy), { manual: true });
  assert.equal(result.aiWriting.title.origin, "previous");
  assert.equal(result.aiWriting.title.original, legacy.title);
  assert.equal(writer.evidence(result).description, "Previous summary");
  const pack = { ...legacy, kind: "tabs" };
  assert.equal(writer.apply(pack, draft, writer.snapshot(pack), { manual: true }), pack);
  assert.equal(writer.portable({ ...result, kind: "tabs" }), undefined);
});

test("unmodified historical descriptions can use a surviving summary in evidence, drafts and restore", () => {
  const summary = "The article describes a practical method for keeping a garden journal.";
  for (const description of [undefined, "", "  ", "暂无摘要", " No summary. "]) {
    const page = { title: "Garden journals", description, summary };
    const snapshot = writer.snapshot(page);
    assert.equal(snapshot.description, summary);
    assert.equal(writer.original(page, "description"), summary);
    assert.equal(writer.evidence(page).description, summary);
    assert.equal(page.description, description);

    const adopted = writer.apply(page, { description: "Start a garden journal by recording changes over time." }, snapshot, { manual: true });
    assert.equal(writer.original(adopted, "description"), summary);
    assert.equal(writer.evidence(adopted).description, summary);
    assert.equal(writer.restore(adopted, ["description"]).description, summary);
  }
});

test("current descriptions and explicit clears take precedence over historical summaries", () => {
  const summary = "The original feed still contains an old summary.";
  const legacyEdit = { title: "Edited before migration", summary, descriptionEdited: true };
  assert.equal(writer.snapshot(legacyEdit).description, summary);
  assert.equal(writer.evidence(legacyEdit).description, summary);
  const page = { title: "Earlier bookmark", description: "暂无摘要", summary };
  const current = { ...page, description: "The page has a newer description." };
  assert.equal(writer.snapshot(current).description, current.description);
  assert.equal(writer.evidence(current).description, current.description);

  const cleared = { ...page, descriptionEdited: true };
  writer.recordManualEdits(page, cleared);
  assert.equal(cleared.aiWriting.description.source, "manual");
  assert.equal(writer.snapshot(cleared).description, page.description);
  assert.equal(writer.evidence(cleared).description, page.description);
  assert.equal(writer.original(cleared, "description"), summary);

  const clearedValue = { ...page, description: "" };
  writer.recordManualEdits(page, clearedValue);
  assert.equal(writer.snapshot(clearedValue).description, "");
  assert.equal(writer.evidence(clearedValue).description, "");
  assert.equal(writer.original(clearedValue, "description"), summary);

  for (const source of ["manual", "ai", "restored"]) {
    const protectedPage = { ...page, description: "", aiWriting: { description: { original: "", source } } };
    assert.equal(writer.snapshot(protectedPage).description, "");
    assert.equal(writer.evidence(protectedPage).description, "");
  }
});

test("runtime undo fingerprints stay local and quick undo advances an unlocked field revision", () => {
  const page = { title: "Original", aiRevision: 4 };
  const initial = writer.snapshot(page);
  const written = writer.apply(page, { title: "Generated" }, initial);
  written.aiWriting.title.quickWrite = { batchId: "one", appliedAt: 1, fingerprint: "local-only" };
  assert.equal(writer.quickWriteId(written), "one");
  assert.deepEqual(writer.portable(written), { title: { original: page.title, origin: "page", source: "ai" } });

  const undone = writer.restore(written, ["title"], { quickWrite: true });
  assert.equal(undone.title, page.title);
  assert.equal(undone.aiRevision, page.aiRevision);
  assert.equal(writer.quickWriteId(undone), undefined);
  assert.equal(writer.portable(undone), undefined);
  assert.equal(writer.protects(undone, "title"), false);
  assert.ok(writer.snapshot(undone).titleRevision > writer.snapshot(written).titleRevision);
  assert.equal(writer.apply(undone, { title: "New generated title" }, initial), undone);

  const kept = writer.restore(written, ["title"]);
  assert.equal(writer.protects(kept, "title"), true);
  assert.equal(writer.quickWriteId(kept), undefined);

  const replaced = { ...written, url: "https://example.com/new-identity" };
  writer.recordManualEdits(written, replaced);
  assert.equal(writer.quickWriteId(replaced), undefined);
  assert.equal(writer.quickWriteId(written), "one");
});

test("an explicitly allowed quick write replaces handwritten and earlier AI fields", () => {
  const page = { title: "Page title", description: "Page description", aiRevision: 7 };
  const adopted = writer.apply(page, { description: "An earlier AI draft" }, writer.snapshot(page), { manual: true });
  const firstEdit = { ...adopted, title: "First handwritten title" };
  writer.recordManualEdits(adopted, firstEdit);
  const edited = { ...firstEdit, title: "Current handwritten title" };
  writer.recordManualEdits(firstEdit, edited);
  const before = writer.snapshot(edited);
  const draft = { title: "Quick title", description: "Quick description" };

  assert.equal(writer.apply(edited, draft, before), edited);
  const defaults = writer.apply(edited, draft, before, { quickWrite: true, overwriteHandwritten: "true" });
  assert.equal(defaults.title, edited.title);
  assert.equal(defaults.description, draft.description);
  const written = writer.apply(edited, draft, before, { quickWrite: true, overwriteHandwritten: true });
  assert.equal(written.title, draft.title);
  assert.equal(written.description, draft.description);
  assert.equal(written.aiWriting.description.source, "ai");
  assert.equal(writer.original(written, "description"), page.description);
  assert.equal(written.aiRevision, edited.aiRevision);
  assert.equal(writer.original(written, "title"), page.title);
  assert.equal(writer.handwritten(edited, "title"), true);
  assert.equal(writer.handwritten(edited, "description"), false);
  assert.equal(writer.quickWritable(edited, "title"), false);
  assert.equal(writer.quickWritable(edited, "title", true), true);
  assert.equal(writer.quickWritable(edited, "description"), true);
  assert.deepEqual(writer.quickWritePrevious(edited, "description"), {
    value: edited.description, source: "ai", edited: false
  });

  const previous = writer.quickWritePrevious(edited, "title");
  assert.deepEqual(previous, { value: edited.title, source: "manual", edited: true });
  written.aiWriting.title.quickWrite = { batchId: "override", appliedAt: 1, fingerprint: "local-only", previous };
  assert.equal(writer.evidence(written).title, writer.evidence(edited).title);
  assert.equal(writer.evidence(written).description, writer.evidence(edited).description);
  assert.deepEqual(writer.portable(written).title, { original: page.title, origin: "page", source: "ai" });
  assert.equal(writer.restore(written, ["title"]).title, page.title);

  const undone = writer.restore(written, ["title"], { quickWrite: true });
  assert.equal(undone.title, edited.title);
  assert.equal(undone.description, written.description);
  assert.equal(undone.aiWriting.description, written.aiWriting.description);
  assert.equal(undone.aiRevision, edited.aiRevision);
  assert.equal(undone.titleEdited, edited.titleEdited);
  assert.equal(writer.handwritten(undone, "title"), true);
  assert.deepEqual(undone.aiWriting.title, {
    original: page.title, origin: "page", source: "manual", revision: before.titleRevision + 2
  });
  assert.equal(writer.restore(undone, ["title"]).title, page.title);
  assert.equal(writer.quickWriteId(undone), undefined);
  assert.equal(writer.quickWritable(undone, "title"), false);
  assert.equal(writer.apply(undone, draft, writer.snapshot(undone)), undone);
  assert.equal(writer.apply(undone, draft, before, { quickWrite: true, overwriteHandwritten: true }), undone);

  const editedAgain = { ...written, title: "A later manual edit" };
  writer.recordManualEdits(written, editedAgain);
  assert.equal(writer.quickWriteReceipt(editedAgain, "title"), undefined);
  assert.equal(writer.evidence(editedAgain).title, editedAgain.title);
  assert.equal(writer.original(editedAgain, "title"), page.title);
});

test("quick undo restores a legacy summary and exact whitespace in handwritten descriptions", () => {
  const textValues = [undefined, "", "  \r\n First line \r\nSecond line\t "];
  for (const description of textValues) {
    const page = { title: "A page", description, summary: "Old handwritten summary", descriptionEdited: true };
    const before = writer.snapshot(page);
    assert.equal(before.description, description ?? page.summary);
    assert.equal(writer.handwritten(page, "description"), true);
    const written = writer.apply(page, { description: "Quick summary" }, before, { quickWrite: true, overwriteHandwritten: true });
    assert.equal(written.description, "Quick summary");
    const previous = writer.quickWritePrevious(page, "description");
    assert.equal(previous.value, before.description);
    written.aiWriting.description.quickWrite = { batchId: "override", appliedAt: 1, fingerprint: "local-only", previous };
    assert.equal(writer.evidence(written).description, before.description);

    const undone = writer.restore(written, ["description"], { quickWrite: true });
    assert.equal(undone.description, before.description);
    assert.equal(undone.summary, page.summary);
    assert.equal(undone.descriptionEdited, true);
    assert.equal(writer.quickWritable(undone, "description"), false);
    assert.equal(writer.original(undone, "description"), before.description);
    assert.equal(undone.aiWriting.description.origin, "previous");
    assert.equal(undone.aiWriting.description.revision, 2);
  }
});

test("quick writing recognizes a restored legacy handwrite and keeps restored page text protected", () => {
  const page = { title: "Legacy handwrite", titleEdited: true, description: "Page description" };
  const firstDraft = { title: "AI title", description: "AI description" };
  const drafted = writer.apply(page, firstDraft, writer.snapshot(page), { manual: true });
  const restored = writer.restore(drafted, ["title", "description"]);
  const before = writer.snapshot(restored);
  assert.equal(writer.handwritten(restored, "title"), true);
  assert.equal(writer.quickWritable(restored, "title"), false);
  assert.equal(writer.handwritten(restored, "description"), false);
  assert.equal(writer.quickWritable(restored, "description", true), false);

  const rewritten = writer.apply(restored, firstDraft, before, { quickWrite: true, overwriteHandwritten: true });
  assert.equal(rewritten.title, firstDraft.title);
  assert.equal(rewritten.description, restored.description);
  const previous = writer.quickWritePrevious(restored, "title");
  assert.deepEqual(previous, { value: page.title, source: "restored", edited: false });
  rewritten.aiWriting.title.quickWrite = { batchId: "override", appliedAt: 1, fingerprint: "local-only", previous };
  const undone = writer.restore(rewritten, ["title"], { quickWrite: true });
  assert.equal(undone.title, page.title);
  assert.equal(undone.titleEdited, false);
  assert.deepEqual(undone.aiWriting.title, {
    original: page.title, origin: "previous", source: "restored", revision: before.titleRevision + 2
  });
  assert.equal(writer.quickWritable(undone, "title"), false);
  assert.equal(writer.quickWritable(undone, "title", true), true);

  const pack = { ...page, kind: "tabs" };
  assert.equal(writer.handwritten(pack, "title"), false);
  assert.equal(writer.quickWritable(pack, "title", true), false);
  assert.equal(writer.quickWritePrevious(pack, "title"), undefined);
});

test("explicitly saving the same handwrite advances only that field's revision", () => {
  const page = { title: "Page title", description: "Page description" };
  const edited = { ...page, title: "Handwritten title" };
  writer.recordManualEdits(page, edited);
  const before = writer.snapshot(edited);
  const move = { projectId: "reading", status: "reading" };
  const moved = { ...edited, ...move };
  writer.recordManualEdits(edited, moved, move);
  assert.equal(writer.snapshot(moved).titleRevision, before.titleRevision);

  const sameHandwrite = { title: moved.title, titleEdited: true };
  const saved = { ...moved, ...sameHandwrite };
  writer.recordManualEdits(moved, saved, sameHandwrite);
  const after = writer.snapshot(saved);
  assert.equal(after.titleRevision, before.titleRevision + 1);
  assert.equal(after.descriptionRevision, before.descriptionRevision);
  assert.equal(writer.original(saved, "title"), page.title);
  assert.equal(writer.apply(saved, { title: "Quick title" }, before, { quickWrite: true, overwriteHandwritten: true }), saved);
});

test("changes to a bookmark identity invalidate older snapshots without changing legacy field data", () => {
  const page = { url: "https://example.com/one", title: "Page title", summary: "Legacy handwrite", descriptionEdited: true };
  const before = writer.snapshot(page);
  const replaced = { ...page, url: "https://example.com/two" };
  writer.recordManualEdits(page, replaced);
  const returned = { ...replaced, url: page.url };
  writer.recordManualEdits(replaced, returned);
  const firstIdentity = writer.snapshot(replaced).identityRevision;
  const { identityRevision, ...after } = writer.snapshot(returned);
  assert.equal(typeof firstIdentity, "string");
  assert.equal(typeof identityRevision, "string");
  assert.notEqual(identityRevision, firstIdentity);
  assert.deepEqual(after, before);
  assert.equal(writer.description(returned), page.summary);
  assert.equal(writer.portable(returned), undefined);
  const draft = { description: "Quick description" };
  assert.equal(writer.apply(returned, draft, before, { quickWrite: true, overwriteHandwritten: true }), returned);
  assert.equal(writer.apply(returned, draft, writer.snapshot(returned), { quickWrite: true, overwriteHandwritten: true }).description,
    draft.description);
});

test("changing a legacy edit flag advances its revision and keeps its stored summary readable", () => {
  const page = { title: "Page title", summary: "Legacy summary", descriptionEdited: true };
  const before = writer.snapshot(page);

  const unlocked = { ...page, descriptionEdited: false };
  writer.recordManualEdits(page, unlocked, { descriptionEdited: false });
  assert.equal(writer.quickWritable(unlocked, "description"), true);
  assert.equal(writer.snapshot(unlocked).descriptionRevision, before.descriptionRevision + 1);
  assert.equal(writer.description(unlocked), page.summary);
  assert.equal(writer.apply(unlocked, { description: "New summary" }, before), unlocked);

  const locked = { ...unlocked, descriptionEdited: true };
  writer.recordManualEdits(unlocked, locked, { descriptionEdited: true });
  assert.equal(writer.description(locked), page.summary);
  assert.equal(writer.snapshot(locked).descriptionRevision, before.descriptionRevision + 2);
  assert.equal(writer.quickWritable(locked, "description"), false);
  assert.equal(writer.quickWritePrevious(locked, "description").value, page.summary);

  const withPlaceholder = { ...page, description: "No summary." };
  const reenabledFallback = { ...withPlaceholder, descriptionEdited: false };
  writer.recordManualEdits(withPlaceholder, reenabledFallback, { descriptionEdited: false });
  assert.equal(writer.description(reenabledFallback), page.summary);
  assert.equal(writer.quickWritable(reenabledFallback, "description"), true);
});

test("AI writes retain the immediately preceding text despite later updates to the webpage original", async () => {
  const page = { id: "a", url: "https://example.com/read", title: "Original", description: "Initial page summary" };
  const edited = { ...page, title: "  My handwritten title  ", titleEdited: true };
  writer.recordManualEdits(page, edited, { title: edited.title, titleEdited: true });
  const draft = { title: "New title", description: "New summary" };
  const editedByAI = writer.apply(edited, draft, writer.snapshot(edited), { manual: true });
  assert.deepEqual(await writer.recordAIWrite(edited, editedByAI, 7, "draft-op", ["title", "description"]), ["title", "description"]);
  const refreshed = { ...editedByAI, originalMetadata: { title: "Updated origin", description: "Updated page summary" } };
  assert.deepEqual(await writer.undoFields(refreshed, 7, "draft-op"), ["title", "description"]);
  assert.deepEqual(await writer.undoFields(refreshed, 8, "draft-op"), []);
  assert.equal(writer.restore(refreshed, ["description"]).description, "Updated page summary");
  const latest = { ...refreshed, title: "Keep this later edit", titleEdited: true };
  writer.recordManualEdits(refreshed, latest, { title: latest.title, titleEdited: true });
  assert.deepEqual(await writer.undoFields(latest, 7, "draft-op"), ["description"]);
  const undone = writer.restore(refreshed, ["title", "description"], { quickWrite: true });
  assert.equal(undone.title, edited.title);
  assert.equal(undone.titleEdited, true);
  assert.equal(undone.description, page.description);
  assert.deepEqual(await writer.undoFields(undone, 7, "draft-op"), []);
});

test("portable AI undo contains plain previous values, with fresh receipts for the restored identity", async () => {
  const page = { id: "a", url: "https://example.com/read", title: "Original", description: "Publisher summary" };
  const first = writer.apply(page, { title: "First AI title" }, writer.snapshot(page), { manual: true });
  await writer.recordAIWrite(page, first, 7, "first", ["title"]);
  const second = writer.apply(first, { title: "Second AI title" }, writer.snapshot(first), { manual: true });
  await writer.recordAIWrite(first, second, 7, "second", ["title"]);
  assert.deepEqual(await writer.undoFields(second, 7, "first"), []);
  const portable = await writer.portableUndo(second, 7);
  assert.deepEqual(portable, {
    title: {
      operationId: "second", appliedAt: second.aiWriting.title.quickWrite.appliedAt,
      previous: { value: first.title, source: "ai", edited: false }
    }
  });
  assert.deepEqual(await writer.portableUndo(second, 8), {});
  const imported = { ...second, id: "different", aiWriting: { ...writer.portable(second), identityRevision: "new identity" } };
  assert.equal(await writer.restorePortableReceipt(imported, 12, "title", portable.title, "new operation"), true);
  assert.deepEqual(await writer.undoFields(imported, 12, "second"), []);
  assert.deepEqual(await writer.undoFields(imported, 12, "new operation"), ["title"]);
  const undone = writer.restore(imported, ["title"], { quickWrite: true });
  assert.equal(undone.title, first.title);
  assert.equal(writer.original(undone, "title"), page.title);
  assert.equal(writer.quickWriteId(undone), undefined);
  const malformed = { operationId: "bad", previous: { value: "bad", source: "other", edited: true } };
  assert.equal(await writer.restorePortableReceipt(imported, 12, "title", malformed, "new"), false);
});
