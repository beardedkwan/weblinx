function ensureMarqueeBox() {
  let box = document.getElementById("marqueeSelectionBox");
  if (!box && dom.canvas) {
    box = document.createElement("div");
    box.id = "marqueeSelectionBox";
    box.style.position = "absolute";
    box.style.display = "none";
    box.style.pointerEvents = "none";
    box.style.zIndex = "15";
    box.style.border = "1.5px dashed #38bdf8";
    box.style.background = "rgba(56, 189, 248, 0.14)";
    box.style.borderRadius = "4px";
    dom.canvas.appendChild(box);
  }
  return box;
}

function getNodesInMarqueeRect(left, top, right, bottom) {
  return state.nodes.filter(node => {
    const el = dom.canvas.querySelector(`.node[data-id="${node.id}"]`);
    if (el) {
      const canvasRect = dom.canvas.getBoundingClientRect();
      const nr = el.getBoundingClientRect();
      const nLeft = nr.left - canvasRect.left;
      const nTop = nr.top - canvasRect.top;
      const nRight = nr.right - canvasRect.left;
      const nBottom = nr.bottom - canvasRect.top;
      return nRight >= left && nLeft <= right && nBottom >= top && nTop <= bottom;
    }
    return node.x >= left && node.x <= right && node.y >= top && node.y <= bottom;
  });
}

dom.consoleDialog.addEventListener("pointerdown", e => {
  e.stopPropagation();
});

dom.consoleDialogHeader.addEventListener("pointerdown", e => {
  if (e.button !== 0 || e.target.closest("button")) return;
  e.stopPropagation();

  const canvasRect = dom.canvas.getBoundingClientRect();
  const dialogRect = dom.consoleDialog.getBoundingClientRect();
  const currentLeft = state.dialogPosition ? state.dialogPosition.left : dialogRect.left - canvasRect.left;
  const currentTop = state.dialogPosition ? state.dialogPosition.top : dialogRect.top - canvasRect.top;

  dom.consoleDialogHeader.setPointerCapture(e.pointerId);
  dom.consoleDialogHeader.classList.add("dragging");
  state.dialogDragState = {
    startX: e.clientX,
    startY: e.clientY,
    origLeft: currentLeft,
    origTop: currentTop,
    width: dialogRect.width,
    height: dialogRect.height
  };
});

dom.consoleDialogHeader.addEventListener("pointermove", e => {
  if (!state.dialogDragState) return;
  const rect = dom.canvas.getBoundingClientRect();
  const dx = e.clientX - state.dialogDragState.startX;
  const dy = e.clientY - state.dialogDragState.startY;

  const maxLeft = Math.max(8, rect.width - state.dialogDragState.width - 8);
  const maxTop = Math.max(8, rect.height - state.dialogDragState.height - 8);

  state.dialogPosition = {
    left: Math.max(8, Math.min(maxLeft, state.dialogDragState.origLeft + dx)),
    top: Math.max(8, Math.min(maxTop, state.dialogDragState.origTop + dy))
  };

  dom.consoleDialog.style.left = `${state.dialogPosition.left}px`;
  dom.consoleDialog.style.top = `${state.dialogPosition.top}px`;
  dom.consoleDialog.style.right = "auto";
});

dom.consoleDialogHeader.addEventListener("pointerup", e => {
  if (!state.dialogDragState) return;
  dom.consoleDialogHeader.classList.remove("dragging");
  if (dom.consoleDialogHeader.hasPointerCapture(e.pointerId)) {
    dom.consoleDialogHeader.releasePointerCapture(e.pointerId);
  }
  state.dialogDragState = null;
});

dom.dockConsoleBtn.addEventListener("click", () => {
  const targetId = state.poppedOutConsoleNodeId;
  state.poppedOutConsoleNodeId = null;
  if (targetId) {
    state.selectedId = targetId;
    state.selectedIds = [targetId];
    state.inspectorTab = "console";
  }
  renderInspector();
  renderConsoleDialog();
  document.getElementById("inspConsoleInput")?.focus();
});

dom.closeConsoleDialogBtn.addEventListener("click", () => {
  state.poppedOutConsoleNodeId = null;
  renderInspector();
  renderConsoleDialog();
});

dom.confirmCableBtn.addEventListener("click", () => {
  if (!state.pendingCablePair) return;
  const { fromId, toId } = state.pendingCablePair;
  const fromIf = dom.fromInterfaceSelect.value;
  const toIf = dom.toInterfaceSelect.value;
  closeCablePicker();
  createLink(fromId, fromIf, toId, toIf);
});

dom.cancelCableBtn.addEventListener("click", () => {
  closeCablePicker();
  dom.statusText.textContent = "Cable connection cancelled.";
});

dom.cablePicker.addEventListener("pointerdown", e => {
  e.stopPropagation();
});

document.querySelectorAll(".device-card").forEach(card => {
  card.addEventListener("dragstart", e => {
    e.dataTransfer.setData("text/plain", card.dataset.type);
  });

  card.addEventListener("click", () => {
    const rect = dom.canvas.getBoundingClientRect();
    const jitterX = (Math.random() - 0.5) * 120;
    const jitterY = (Math.random() - 0.5) * 100;
    addNode(card.dataset.type, rect.width * 0.5 + jitterX, rect.height * 0.5 + jitterY);
  });
});

dom.canvas.addEventListener("dragover", e => {
  e.preventDefault();
});

dom.canvas.addEventListener("drop", e => {
  e.preventDefault();
  const type = e.dataTransfer.getData("text/plain");
  if (!TYPE_META[type]) return;
  const rect = dom.canvas.getBoundingClientRect();
  addNode(type, e.clientX - rect.left, e.clientY - rect.top);
});

dom.canvas.addEventListener("pointerdown", e => {
  hideNoteContextMenu();
  hideLinkContextMenu();
  if (e.button !== 0 || e.target.closest(".node") || e.target.closest(".topology-note")) return;

  const hadSelectedLink = Boolean(state.selectedLinkId);
  state.pendingLinkFrom = null;
  state.pendingPingFrom = null;
  state.selectedNoteId = null;
  state.selectedLinkId = null;
  hideLinkContextMenu();

  if (state.cableMode || state.pingMode) {
    state.selectedId = null;
    state.selectedIds = [];
    renderSelectionClasses();
    renderNotesLayer();
    if (hadSelectedLink) renderLinks();
    renderInspector();
    return;
  }

  const canvasRect = dom.canvas.getBoundingClientRect();
  const startX = e.clientX - canvasRect.left;
  const startY = e.clientY - canvasRect.top;
  const box = ensureMarqueeBox();

  dom.canvas.setPointerCapture(e.pointerId);
  state.marqueeState = {
    pointerId: e.pointerId,
    startX,
    startY,
    currX: startX,
    currY: startY,
    active: false,
    box
  };
});

dom.canvas.addEventListener("pointermove", e => {
  const m = state.marqueeState;
  if (!m || m.pointerId !== e.pointerId) return;

  const canvasRect = dom.canvas.getBoundingClientRect();
  m.currX = Math.max(0, Math.min(canvasRect.width, e.clientX - canvasRect.left));
  m.currY = Math.max(0, Math.min(canvasRect.height, e.clientY - canvasRect.top));

  if (!m.active && Math.hypot(m.currX - m.startX, m.currY - m.startY) > 4) {
    m.active = true;
  }

  if (m.active && m.box) {
    const left = Math.min(m.startX, m.currX);
    const top = Math.min(m.startY, m.currY);
    const width = Math.abs(m.currX - m.startX);
    const height = Math.abs(m.currY - m.startY);
    m.box.style.display = "block";
    m.box.style.left = `${left}px`;
    m.box.style.top = `${top}px`;
    m.box.style.width = `${width}px`;
    m.box.style.height = `${height}px`;
  }
});

function finishMarqueePointer(e) {
  const m = state.marqueeState;
  if (!m || m.pointerId !== e.pointerId) return;

  if (dom.canvas.hasPointerCapture(e.pointerId)) {
    dom.canvas.releasePointerCapture(e.pointerId);
  }

  if (m.box) {
    m.box.style.display = "none";
    m.box.style.width = "0px";
    m.box.style.height = "0px";
  }

  if (m.active) {
    const left = Math.min(m.startX, m.currX);
    const top = Math.min(m.startY, m.currY);
    const right = Math.max(m.startX, m.currX);
    const bottom = Math.max(m.startY, m.currY);
    const matched = getNodesInMarqueeRect(left, top, right, bottom);
    const ids = matched.map(n => n.id);
    state.selectedIds = ids;
    state.selectedId = ids.length > 0 ? ids[ids.length - 1] : null;
    state.selectedNoteId = null;
    state.selectedLinkId = null;
    renderSelectionClasses();
    renderNotesLayer();
    renderLinks();
    renderInspector();
    dom.statusText.textContent = ids.length > 0
      ? `Selected ${ids.length} device${ids.length === 1 ? "" : "s"}. Drag any selected device to move them together.`
      : "No devices inside selection box.";
  } else {
    state.selectedId = null;
    state.selectedIds = [];
    state.selectedNoteId = null;
    state.selectedLinkId = null;
    renderSelectionClasses();
    renderNotesLayer();
    renderLinks();
    renderInspector();
  }

  state.marqueeState = null;
}

dom.canvas.addEventListener("pointerup", finishMarqueePointer);
dom.canvas.addEventListener("pointercancel", finishMarqueePointer);

dom.cableModeBtn.addEventListener("click", () => {
  hideNoteContextMenu();
  state.cableMode = !state.cableMode;
  state.pendingLinkFrom = null;
  if (state.cableMode) {
    state.pingMode = false;
    state.pendingPingFrom = null;
    document.getElementById("pingModeBtn")?.classList.remove("active");
  }
  closeCablePicker();
  dom.cableModeBtn.classList.toggle("active", state.cableMode);
  renderSelectionClasses();
  dom.statusText.textContent = state.cableMode
    ? "Cable mode active: click two devices to pick interfaces and connect."
    : "Ready - Drag nodes to move them around the workspace.";
});

dom.addNoteBtn?.addEventListener("click", () => {
  addNote();
});

dom.saveTopologyBtn?.addEventListener("click", () => {
  hideNoteContextMenu();
  const currentSelection = dom.savedTopologySelect?.value || "";
  const suggested = currentSelection || `Topology-${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  const name = window.prompt("Save topology as:", suggested);
  if (name !== null) {
    saveTopologyToStorage(name);
  }
});

dom.loadTopologyBtn?.addEventListener("click", () => {
  hideNoteContextMenu();
  const name = dom.savedTopologySelect?.value || "";
  loadTopologyFromStorage(name);
});

dom.savedTopologySelect?.addEventListener("change", () => {
  const name = dom.savedTopologySelect?.value || "";
  if (name) {
    loadTopologyFromStorage(name);
  }
});

dom.deleteSavedTopologyBtn?.addEventListener("click", () => {
  hideNoteContextMenu();
  const name = dom.savedTopologySelect?.value || "";
  if (!name) {
    dom.statusText.textContent = "Select a saved topology to delete.";
    return;
  }
  if (window.confirm(`Delete saved topology "${name}"?`)) {
    deleteSavedTopology(name);
  }
});

const exportJsonBtn = document.getElementById("exportJsonBtn");
const importJsonBtn = document.getElementById("importJsonBtn");
const importJsonInput = document.getElementById("importJsonInput");

exportJsonBtn?.addEventListener("click", () => {
  hideNoteContextMenu();
  const selectedName = dom.savedTopologySelect?.value || "";
  exportTopologyToJson(selectedName);
});

importJsonBtn?.addEventListener("click", () => {
  hideNoteContextMenu();
  if (!importJsonInput) return;
  importJsonInput.value = "";
  importJsonInput.click();
});

importJsonInput?.addEventListener("change", async e => {
  const file = e.target.files?.[0];
  if (!file) return;
  const text = await file.text();
  importTopologyFromJsonText(text, file.name);
});

document.addEventListener("pointerdown", e => {
  if (!e.target.closest("#noteContextMenu") && !e.target.closest(".topology-note")) {
    hideNoteContextMenu();
  }
  if (!e.target.closest("#linkContextMenu") && !e.target.closest(".link-hit-target")) {
    hideLinkContextMenu();
  }
});

document.addEventListener("keydown", e => {
  if (e.key === "Escape") {
    hideNoteContextMenu();
    hideLinkContextMenu();
    return;
  }
  if (e.key !== "Delete" && e.key !== "Backspace") return;
  const active = document.activeElement;
  if (
    active &&
    (active.tagName === "INPUT" ||
      active.tagName === "TEXTAREA" ||
      active.tagName === "SELECT" ||
      active.isContentEditable)
  ) {
    return;
  }
  if (state.selectedNoteId) {
    e.preventDefault();
    deleteNote(state.selectedNoteId);
  }
  if (state.selectedLinkId) {
    e.preventDefault();
    deleteLink(state.selectedLinkId);
  }
});

document.getElementById("resetLayoutBtn").addEventListener("click", seedTopology);

document.getElementById("clearCanvasBtn").addEventListener("click", () => {
  clearCanvas("Canvas cleared.");
});

window.addEventListener("resize", renderLinks);

refreshSavedTopologySelect();
clearCanvas("Ready - Start with a clear canvas or load/reset a topology.");