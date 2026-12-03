(() => {
  const separator = document.getElementById("railResize");
  const shell = separator?.closest(".shell");
  if (!shell) return;

  const storageKey = "leafMoorLibraryRailWidth";
  const style = getComputedStyle(shell);
  const min = parseFloat(style.getPropertyValue("--rail-min"));
  const max = parseFloat(style.getPropertyValue("--rail-max"));
  const mainMin = parseFloat(style.getPropertyValue("--rail-main-min"));
  const compact = matchMedia("(max-width: 620px)");
  let preferred = null;
  let availableMax;
  let defaultWidth;
  let current;
  let applied;
  let drag = null;
  let frame = 0;

  try {
    const saved = Number(localStorage.getItem(storageKey));
    if (Number.isInteger(saved) && saved >= min && saved <= max) preferred = saved;
  } catch {
    // 宽度调整仍可在当前页使用。
  }

  const limit = width => Math.min(availableMax, Math.max(min, Math.round(width)));

  function paint(width) {
    if (width !== applied) {
      if (width === null) shell.style.removeProperty("--rail-preferred");
      else shell.style.setProperty("--rail-preferred", `${width}px`);
      applied = width;
    }
    current = limit(width ?? defaultWidth);
    separator.setAttribute("aria-valuenow", String(current));
    separator.setAttribute("aria-valuetext", `${current} px`);
  }

  function save(width) {
    preferred = width;
    paint(preferred);
    try {
      if (width === null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, String(width));
    } catch {
      // 浏览器禁止本地持久化时，保留本页状态。
    }
  }

  function refreshLimits() {
    availableMax = Math.max(min, Math.min(max, shell.clientWidth - mainMin));
    defaultWidth = parseFloat(getComputedStyle(shell).getPropertyValue("--rail-default"));
    separator.setAttribute("aria-valuemin", String(min));
    separator.setAttribute("aria-valuemax", String(availableMax));
    paint(preferred);
  }

  function finishDrag() {
    const id = drag.pointerId;
    drag = null;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    separator.classList.remove("is-resizing");
    if (separator.hasPointerCapture(id)) separator.releasePointerCapture(id);
  }

  function cancelDrag() {
    if (!drag) return;
    finishDrag();
    paint(preferred);
  }

  refreshLimits();
  separator.classList.add("is-ready");

  separator.addEventListener("pointerdown", event => {
    if (drag || compact.matches || !event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    separator.focus({ preventScroll: true });
    separator.setPointerCapture(event.pointerId);
    drag = { pointerId: event.pointerId, startX: event.clientX, width: current, next: current };
    separator.classList.add("is-resizing");
  });

  function dragWidth(clientX) {
    return limit(drag.width + clientX - drag.startX);
  }

  separator.addEventListener("pointermove", event => {
    if (event.pointerId !== drag?.pointerId) return;
    drag.next = dragWidth(event.clientX);
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!drag || drag.next === current) return;
      paint(drag.next);
    });
  });

  separator.addEventListener("pointerup", event => {
    if (event.pointerId !== drag?.pointerId) return;
    const startWidth = drag.width;
    const width = dragWidth(event.clientX);
    finishDrag();
    if (width !== startWidth) save(width);
    else paint(preferred);
  });

  const cancelPointer = event => {
    if (event.pointerId === drag?.pointerId) cancelDrag();
  };
  separator.addEventListener("pointercancel", cancelPointer);
  separator.addEventListener("lostpointercapture", cancelPointer);
  separator.addEventListener("dblclick", () => save(null));
  separator.addEventListener("keydown", event => {
    if (compact.matches || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape" && drag) {
      event.preventDefault();
      event.stopPropagation();
      cancelDrag();
      return;
    }
    if (drag) return;
    const step = event.shiftKey ? 48 : 16;
    let target;
    switch (event.key) {
      case "ArrowLeft": target = current - step; break;
      case "ArrowRight": target = current + step; break;
      case "Home": target = min; break;
      case "End": target = availableMax; break;
      case "Enter": target = null; break;
      default: return;
    }
    event.preventDefault();
    const width = target === null ? null : limit(target);
    if (width === null || width !== current) save(width);
  });
  window.addEventListener("blur", cancelDrag);
  window.addEventListener("resize", () => {
    cancelDrag();
    refreshLimits();
  });
})();
