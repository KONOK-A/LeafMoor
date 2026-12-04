// Resolve the current material once before dispatching a model request.
(() => {
  const EMPTY = Object.freeze({ text: "", source: "metadata" });
  const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
  const inflight = new Map();
  const warmQueue = new Map();
  let warming = false;
  let lastCapture = 0;

  const body = () => globalThis.LeafMoorAIBody;
  const model = () => globalThis.LeafMoorAIModel;
  const cache = () => globalThis.LeafMoorMaterialCache;
  const pageContent = () => globalThis.LeafMoorPageContent;

  function eligible(item, config) {
    return Boolean(item && config && !config.unavailable && !item.incognito && !item.aiExcluded &&
      item.kind !== "tabs" && /^https?:\/\//i.test(item.url || "") && !model().blocked(item, config));
  }

  function materialKind(item, captions) {
    if (captions) return "video";
    const text = String(item.title || "").toLowerCase() + " " + item.url.toLowerCase();
    if (/(?:截图|操作界面|screenshot)/i.test(text)) return "screenshot";
    if (/(?:架构图|流程图|线框|diagram|flowchart|wireframe)/i.test(text)) return "diagram";
    if (/(?:美术|设计|插画|artstation\.com|behance\.net|dribbble\.com|illustration|design)/i.test(text)) return "design";
    if (globalThis.LeafMoorCaptions?.identity(item.url)) return "video";
    return "image";
  }

  function shouldUseImages(item, text, kind, forced = false) {
    if (forced) return true;
    const length = (String(item.description ?? item.summary ?? "") + " " + text).trim().length;
    if (kind === "diagram" || kind === "design" || kind === "screenshot") return length < 2200;
    const photoPost = /\/photo\//i.test(item.url);
    return photoPost || length < (kind === "video" ? 140 : 420);
  }

  function dataSize(data) {
    if (typeof data !== "string" || !data.startsWith("data:image/jpeg;base64,") ||
      data.length > (1024 * 1024 * 4 / 3 + 26)) return Infinity;
    return Math.ceil((data.length - "data:image/jpeg;base64,".length) * 3 / 4);
  }

  function imagePermitted(host, config) {
    return typeof host === "string" && !model().blocked({ url: "https://" + host + "/" }, config);
  }

  function restrictImages(entries, config) {
    const allowed = [];
    let remaining = MAX_IMAGE_BYTES;
    for (const entry of entries || []) {
      const size = dataSize(entry.data);
      if (size > remaining || !imagePermitted(entry.host, config)) continue;
      allowed.push(entry);
      remaining -= size;
      if (allowed.length === 3) break;
    }
    return allowed;
  }

  async function imagesFor(item, reference, config, signal, candidateUrls, allowPublic) {
    const live = reference ? await body().tabImages(item, reference, config, signal, true) : [];
    if (signal.aborted) return [];
    const candidates = [...live, ...candidateUrls.slice(0, 8).map(url => ({ url }))];
    // A saved stock preview may be stale or belong to another X post.
    if (item.image && !item.imageEdited && !globalThis.LeafMoorX?.id(item.url)) candidates.push({ url: item.image });

    const seen = new Set();
    const images = [];
    let remaining = MAX_IMAGE_BYTES;
    let attempts = 0;
    for (const candidate of candidates) {
      if (signal.aborted || images.length === 3 || remaining < 32768) break;
      const url = pageContent().imageUrl(candidate.url, item.url);
      if (!url) continue;
      const { host } = new URL(url);
      if (!imagePermitted(host, config)) continue;
      const key = pageContent().imageKey(url);
      if (seen.has(key)) continue;
      let data = candidate.data;
      const maxBytes = Math.min(1024 * 1024, remaining);
      if (dataSize(data) > maxBytes && allowPublic && attempts < 4) {
        attempts++;
        data = await body().publicImage(url, maxBytes, signal);
      }
      const size = dataSize(data);
      if (size > maxBytes || images.some(existing => existing.data === data)) continue;
      seen.add(key);
      images.push({ data, host });
      remaining -= size;
    }
    return images;
  }

  function cachedCaption(track, expected) {
    return expected && expected === track?.identity && Array.isArray(track.cues) && track.cues.length > 0 ? track : null;
  }

  function cachedText(saved, allowLocal, allowPublic) {
    if (!saved?.text) return EMPTY;
    const publicText = saved.source === "public" || saved.source === "publicSnapshot";
    return (publicText ? allowPublic : allowLocal)
      ? { text: saved.text, source: publicText ? saved.source : "snapshot", ...(saved.xPost && { xPost: saved.xPost }) }
      : EMPTY;
  }

  async function acquire(item, tabRef, config, signal, options) {
    lastCapture = Math.max(Date.now(), lastCapture + 1);
    const capturedAt = lastCapture;
    const generation = options.generation ?? 0;
    const old = await cache()?.get(item, generation);
    if (signal.aborted) return EMPTY;
    const local = model().liveBodyAllowed(item, config);
    const localText = local && (!options.classificationOnly || model().bodyAllowed(item, config));
    const publicText = !options.classificationOnly && (options.allowPublicFetch ?? config.autoWrite);
    const captionIdentity = globalThis.LeafMoorCaptions?.identity(item.url);
    const canCaption = local && Boolean(captionIdentity);
    const oldCaptions = canCaption ? cachedCaption(old?.captions, captionIdentity) : null;
    let captions = oldCaptions;
    let material = options.captionsOnly ? EMPTY : cachedText(old, localText, publicText);
    if (!options.captionsOnly && options.classificationOnly && localText && !material.text) {
      const post = item.xPost && globalThis.LeafMoorX?.normalize(item.xPost, item.url);
      const githubText = globalThis.LeafMoorSites?.savedGitHubText(item);
      if (post) material = { text: globalThis.LeafMoorX.text(post), source: "snapshot" };
      else if (githubText) material = { text: githubText, source: "snapshot" };
    }
    let fetched;
    const canVision = local && !options.captionsOnly && Boolean(options.refresh || model().visionReady?.(config));
    let imageCache = canVision ? restrictImages(old?.images, config) : [];
    const initialKind = materialKind(item, captions);
    const wantsImages = canVision && (!captions || options.forceVision || options.refresh) &&
      shouldUseImages(item, material.text, initialKind, options.forceVision || options.refresh);
    const needsCaption = canCaption && (captions?.coverage !== "full" || options.refresh);
    const needsLive = needsCaption ||
      (!options.captionsOnly && localText && (!material.text || options.manual || options.refresh)) ||
      (wantsImages && (!imageCache.length || options.refresh || options.forceVision));
    const reference = tabRef === undefined && needsLive ? await body().findOpen(item, signal, config) : tabRef;
    if (signal.aborted) return EMPTY;

    if (needsCaption && tabRef !== null) {
      // A player can be ready while the general body reader still sees a loading tab.
      // Let the caption adapter verify the video and document itself. Explicit null stays offline.
      const track = cachedCaption(await globalThis.LeafMoorCaptions.collect(item, reference ?? undefined, signal, config)
        .catch(() => null), captionIdentity);
      if (track && (track.coverage === "full" || oldCaptions?.coverage !== "full")) captions = track;
    }
    const refreshText = localText && reference && !options.classificationOnly && options.manual;
    if (!signal.aborted && !options.captionsOnly && (!material.text || options.refresh || refreshText)) {
      if (options.classificationOnly) {
        if (localText && reference) fetched = { text: await body().extract(item, reference, signal, config), source: "live" };
      } else {
        // An explicit refresh needs fresh evidence even if an older snapshot exists.
        const target = options.refresh
          ? { ...item, xPost: undefined, githubText: undefined, description: "", summary: "" }
          : item;
        fetched = await body().forWriting(target, reference ?? null, config, signal, {
          manual: true, allowPublicFetch: publicText, includeImages: wantsImages
        });
      }
      if (fetched?.text) {
        material = { text: fetched.text, source: fetched.source, ...(fetched.xPost && { xPost: fetched.xPost }) };
      }
    }
    const kind = materialKind(item, captions);
    const useImages = canVision && (!captions || options.forceVision || options.refresh) &&
      shouldUseImages(item, material.text, kind, options.forceVision || options.refresh);
    let newImages;
    if (useImages && (!imageCache.length || options.refresh || options.forceVision) && !signal.aborted) {
      const candidateUrls = [...(fetched?.imageCandidates || []), ...((options.metadata ?? reference?.metadata)?.imageCandidates || [])];
      const latest = await imagesFor(item, reference, config, signal, candidateUrls,
        Boolean(publicText || reference));
      if (latest.length) {
        imageCache = latest;
        newImages = latest;
      }
    }
    if (signal.aborted) return EMPTY;
    const result = {
      ...material, materialKind: captions || useImages ? kind : "article",
      ...(options.refresh && { fresh: {
        text: Boolean(fetched?.text && ["live", "public"].includes(fetched.source)),
        images: Boolean(newImages?.length), captions: Boolean(captions && captions !== oldCaptions)
      } }),
      ...(captions && { captions, captionText: globalThis.LeafMoorCaptions.sample(captions, 8000) }),
      ...(useImages && imageCache.length && { images: imageCache.map(image => image.data) }),
      ...(useImages && !imageCache.length && { imageFallback: true })
    };
    if ((fetched?.text || captions !== oldCaptions || newImages) && !signal.aborted) {
      const retained = {
        ...(fetched?.text && material), ...(captions !== oldCaptions && { captions }),
        ...(newImages && { images: newImages })
      };
      await cache()?.put(item, generation, retained, signal, capturedAt).catch(() => {});
    }
    return signal.aborted ? EMPTY : result;
  }

  function waitForMaterial(active, signal) {
    if (!signal) {
      active.warm = true;
      return active.promise;
    }
    active.subscribers++;
    return new Promise(resolve => {
      let settled = false;
      const complete = value => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", cancel);
        if (--active.subscribers === 0 && !active.warm && !active.done) active.controller.abort();
        resolve(value);
      };
      const cancel = () => complete(EMPTY);
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
      else active.promise.then(complete);
    });
  }

  function collect(item, tabRef, config, signal, options = {}) {
    if (signal?.aborted || !eligible(item, config)) return Promise.resolve(EMPTY);
    const key = JSON.stringify([item.id, item.url, item.savedAt, item.aiWriting?.identityRevision || 0,
      options.generation ?? 0, config.revision,
      options.manual === true, options.allowPublicFetch, options.refresh === true, options.forceVision === true,
      options.captionsOnly === true, options.classificationOnly === true, tabRef?.documentId, tabRef === null]);
    let active = inflight.get(key);
    if (!active || active.controller.signal.aborted) {
      const controller = new AbortController();
      active = { itemId: item.id, controller, subscribers: 0 };
      active.promise = acquire(item, tabRef, config, controller.signal, options).catch(() => EMPTY).finally(() => {
        active.done = true;
        if (inflight.get(key) === active) inflight.delete(key);
      });
      inflight.set(key, active);
    }
    return waitForMaterial(active, signal);
  }

  async function drainWarmQueue() {
    if (warming) return;
    warming = true;
    try {
      for (const [id, entry] of warmQueue) {
        const config = await model().getConfig();
        if (warmQueue.get(id) !== entry) continue;
        warmQueue.delete(id);
        const { item, reference, metadata, generation } = entry;
        if (!config.enabled || !eligible(item, config) ||
          (!globalThis.LeafMoorCaptions?.identity(item.url) && !model().visionReady?.(config))) continue;
        await collect(item, reference, config, undefined, { metadata, generation, allowPublicFetch: false });
      }
    } finally {
      warming = false;
    }
  }

  function warm(item, reference, metadata, generation) {
    if (!item?.id || !reference || warmQueue.size >= 24) return;
    warmQueue.set(item.id, { item, reference, metadata, generation });
    void drainWarmQueue().catch(() => {});
  }

  function invalidate(itemIds) {
    const ids = new Set(itemIds);
    for (const id of ids) warmQueue.delete(id);
    for (const active of inflight.values()) if (ids.has(active.itemId)) active.controller.abort();
    return cache()?.invalidate([...ids]);
  }

  function clear() {
    warmQueue.clear();
    for (const active of inflight.values()) active.controller.abort();
    return cache()?.clear();
  }

  globalThis.LeafMoorMaterials = {
    collect, warm, invalidate, clear,
    cached: (item, generation = 0) => cache()?.get(item, generation),
    prune: () => cache()?.prune()
  };
})();
