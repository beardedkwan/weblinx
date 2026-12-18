function cloneInterfaceConfig(ifaceConfig) {
  const copy = {};
  Object.entries(ifaceConfig || {}).forEach(([iface, cfg]) => {
    copy[iface] = {
      ...cfg,
      tunnel: cfg?.tunnel ? { ...cfg.tunnel } : undefined
    };
  });
  return copy;
}

function createDefaultOspfState(node) {
  return {
    enabled: false,
    processId: null,
    routerId: null,
    networks: [] // { networkInt, prefix, cidr, area }
  };
}

function cloneOspfState(ospf) {
  if (!ospf) return createDefaultOspfState();
  return {
    enabled: Boolean(ospf.enabled),
    processId: ospf.processId ?? null,
    routerId: ospf.routerId ?? null,
    networks: (ospf.networks || []).map(n => ({ ...n }))
  };
}

function cloneStaticRoutes(routes) {
  return (routes || []).map(r => ({ ...r }));
}

function buildConfigSnapshot(node) {
  const c = node.consoleState;
  return {
    hostname: node.name,
    ip: node.ip || "",
    subnetMask: node.subnetMask || "",
    vlans: node.type === "switch" ? cloneVlansMap(c?.vlans) : undefined,
    ifaceConfig: cloneInterfaceConfig(c?.ifaceConfig || {}),
    ospf: node.type === "router" ? cloneOspfState(c?.ospf) : undefined,
    staticRoutes: node.type === "router" ? cloneStaticRoutes(c?.staticRoutes) : undefined
  };
}

function createConsoleState(node) {
  const defaultShutdown = node.type === "router";
  const ifaceConfig = {};
  (TYPE_META[node.type]?.interfaces || []).forEach(iface => {
    ifaceConfig[iface] = {
      ip: null,
      mask: null,
      dot1qVlan: null,
      description: "",
      shutdown: defaultShutdown,
      switchportMode: node.type === "switch" ? "dynamic auto" : null,
      accessVlan: node.type === "switch" ? 1 : null,
      trunkAllowedVlans: node.type === "switch" ? "1-4094" : null
    };
  });

  const vlans = node.type === "switch"
    ? { 1: { id: 1, name: "default", status: "active" } }
    : undefined;

  const ospf = node.type === "router" ? createDefaultOspfState(node) : undefined;
  const staticRoutes = node.type === "router" ? [] : undefined;

  const initialSnapshot = {
    hostname: node.name,
    ip: node.ip || "",
    subnetMask: node.subnetMask || "",
    vlans: node.type === "switch" ? cloneVlansMap(vlans) : undefined,
    ifaceConfig: cloneInterfaceConfig(ifaceConfig),
    ospf: node.type === "router" ? cloneOspfState(ospf) : undefined,
    staticRoutes: node.type === "router" ? cloneStaticRoutes(staticRoutes) : undefined
  };

  return {
    mode: "user", // "user" | "exec" | "config" | "interface" | "vlan" | "ospf"
    activeInterface: null,
    activeVlanId: null,
    history: [],
    historyIndex: -1,
    vlans,
    ifaceConfig,
    ospf,
    staticRoutes,
    startupConfig: initialSnapshot,
    unsavedChanges: false,
    logs: [
      `${TYPE_META[node.type]?.title || "Device"} console0 is now available.`,
      "Press RETURN to get started.",
      ""
    ]
  };
}

function hydrateConsoleState(node, savedConsole) {
  const base = createConsoleState(node);
  if (!savedConsole || typeof savedConsole !== "object") return base;

  const mergedIfaceConfig = cloneInterfaceConfig(base.ifaceConfig);
  Object.entries(savedConsole.ifaceConfig || {}).forEach(([iface, cfg]) => {
    mergedIfaceConfig[iface] = {
      ...mergedIfaceConfig[iface],
      ...cfg,
      tunnel: cfg?.tunnel ? { ...cfg.tunnel } : undefined
    };
  });

  return {
    ...base,
    mode: savedConsole.mode || "user",
    activeInterface: savedConsole.activeInterface ?? null,
    activeVlanId: savedConsole.activeVlanId ?? null,
    history: Array.isArray(savedConsole.history) ? [...savedConsole.history] : [],
    historyIndex: Number.isInteger(savedConsole.historyIndex) ? savedConsole.historyIndex : -1,
    vlans: node.type === "switch"
      ? (savedConsole.vlans ? cloneVlansMap(savedConsole.vlans) : base.vlans)
      : undefined,
    ifaceConfig: mergedIfaceConfig,
    ospf: node.type === "router" ? cloneOspfState(savedConsole.ospf) : undefined,
    staticRoutes: node.type === "router" ? cloneStaticRoutes(savedConsole.staticRoutes) : undefined,
    startupConfig: savedConsole.startupConfig || base.startupConfig,
    unsavedChanges: Boolean(savedConsole.unsavedChanges),
    logs: Array.isArray(savedConsole.logs) && savedConsole.logs.length > 0
      ? [...savedConsole.logs]
      : base.logs
  };
}

function readSavedTopologies() {
  try {
    const raw = window.localStorage.getItem(TOPOLOGY_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (err) {
    console.warn("Failed to read saved topologies from localStorage:", err);
    return {};
  }
}

function writeSavedTopologies(map) {
  window.localStorage.setItem(TOPOLOGY_STORAGE_KEY, JSON.stringify(map));
}

function refreshSavedTopologySelect(selectedName = "") {
  const selectEl = dom.savedTopologySelect;
  if (!selectEl) return;
  const savedMap = readSavedTopologies();
  const names = Object.keys(savedMap).sort((a, b) => a.localeCompare(b));

  selectEl.innerHTML =
    `<option value="">Load saved topology...</option>` +
    names.map(name => `<option value="${escapeAttr(name)}">${escapeHtml(name)}</option>`).join("");

  if (selectedName && names.includes(selectedName)) {
    selectEl.value = selectedName;
  }
}

function serializeTopology() {
  ensureNotesState();
  return {
    version: 1,
    savedAt: new Date().toISOString(),
    nodes: state.nodes.map(n => ({
      id: n.id,
      type: n.type,
      name: n.name,
      x: n.x,
      y: n.y,
      ip: n.ip ?? "",
      subnetMask: n.subnetMask ?? "",
      consoleState: n.consoleState
        ? {
            mode: n.consoleState.mode,
            activeInterface: n.consoleState.activeInterface,
            activeVlanId: n.consoleState.activeVlanId,
            history: n.consoleState.history || [],
            historyIndex: n.consoleState.historyIndex ?? -1,
            vlans: n.type === "switch" ? cloneVlansMap(n.consoleState.vlans) : undefined,
            ifaceConfig: cloneInterfaceConfig(n.consoleState.ifaceConfig),
            ospf: n.type === "router" ? cloneOspfState(n.consoleState.ospf) : undefined,
            staticRoutes: n.type === "router" ? cloneStaticRoutes(n.consoleState.staticRoutes) : undefined,
            startupConfig: n.consoleState.startupConfig,
            unsavedChanges: Boolean(n.consoleState.unsavedChanges),
            logs: n.consoleState.logs || []
          }
        : undefined
    })),
    links: state.links.map(l => ({ ...l })),
    notes: state.notes.map(note => ({ ...note })),
    dialogPosition: state.dialogPosition ? { ...state.dialogPosition } : null
  };
}

function saveTopologyToStorage(name) {
  const cleanName = String(name || "").trim();
  if (!cleanName) {
    if (dom.statusText) dom.statusText.textContent = "Topology name cannot be empty.";
    return false;
  }
  try {
    const savedMap = readSavedTopologies();
    savedMap[cleanName] = serializeTopology();
    writeSavedTopologies(savedMap);
    refreshSavedTopologySelect(cleanName);
    if (dom.statusText) {
      dom.statusText.textContent = `Saved topology "${cleanName}" to localStorage.`;
    }
    return true;
  } catch (err) {
    if (dom.statusText) {
      dom.statusText.textContent = `Could not save topology: ${err?.message || "localStorage error"}.`;
    }
    return false;
  }
}

function applyTopologyPayload(payload, label = "Topology") {
  if (!payload || !Array.isArray(payload.nodes)) {
    if (dom.statusText) {
      dom.statusText.textContent = `Invalid topology data for "${label}".`;
    }
    return false;
  }

  const hydratedNodes = payload.nodes
    .filter(n => TYPE_META[n.type])
    .map(n => {
      const node = {
        id: n.id || ("n_" + Math.random().toString(36).slice(2, 8)),
        type: n.type,
        name: n.name || nextDeviceName(n.type),
        x: Number(n.x) || 120,
        y: Number(n.y) || 120
      };
      if (TYPE_META[n.type].hasIp) {
        node.ip = n.ip || "";
        node.subnetMask = n.subnetMask || "";
      }
      if (TYPE_META[n.type].hasConsole) {
        node.consoleState = hydrateConsoleState(node, n.consoleState);
      }
      return node;
    });

  const validNodeIds = new Set(hydratedNodes.map(n => n.id));
  const hydratedLinks = (Array.isArray(payload.links) ? payload.links : [])
    .filter(l => validNodeIds.has(l.from) && validNodeIds.has(l.to))
    .map(l => ({
      id: l.id || ("l_" + Math.random().toString(36).slice(2, 8)),
      from: l.from,
      fromIf: l.fromIf,
      to: l.to,
      toIf: l.toIf
    }));

  const hydratedNotes = (Array.isArray(payload.notes) ? payload.notes : []).map(note => ({
    id: note.id || ("note_" + Math.random().toString(36).slice(2, 8)),
    x: Number(note.x) || 40,
    y: Number(note.y) || 40,
    width: Math.max(90, Number(note.width) || 180),
    height: Math.max(54, Number(note.height) || 92),
    text: typeof note.text === "string" ? note.text : "Note"
  }));

  state.nodes = hydratedNodes;
  state.links = hydratedLinks;
  state.notes = hydratedNotes;
  state.selectedId = hydratedNodes[0]?.id || null;
  state.selectedIds = state.selectedId ? [state.selectedId] : [];
  state.selectedNoteId = null;
  state.pendingLinkFrom = null;
  state.pendingPingFrom = null;
  state.poppedOutConsoleNodeId = null;
  state.dialogPosition = payload.dialogPosition ? { ...payload.dialogPosition } : null;

  hideNoteContextMenu();
  closeCablePicker();
  document.getElementById("pingResultBanner")?.classList.add("hidden");
  render();

  if (dom.statusText) {
    dom.statusText.textContent =
      `Loaded "${label}" (${state.nodes.length} devices, ${state.links.length} links, ${state.notes.length} notes).`;
  }
  return true;
}

function loadTopologyFromStorage(name) {
  const cleanName = String(name || "").trim();
  if (!cleanName) {
    if (dom.statusText) dom.statusText.textContent = "Select a saved topology first.";
    return false;
  }
  const savedMap = readSavedTopologies();
  const payload = savedMap[cleanName];
  if (!payload || !Array.isArray(payload.nodes)) {
    if (dom.statusText) dom.statusText.textContent = `Saved topology "${cleanName}" was not found.`;
    refreshSavedTopologySelect();
    return false;
  }

  refreshSavedTopologySelect(cleanName);
  return applyTopologyPayload(payload, cleanName);
}

function deleteSavedTopology(name) {
  const cleanName = String(name || "").trim();
  if (!cleanName) {
    if (dom.statusText) dom.statusText.textContent = "Select a saved topology to delete.";
    return false;
  }
  try {
    const savedMap = readSavedTopologies();
    if (!(cleanName in savedMap)) {
      refreshSavedTopologySelect();
      return false;
    }
    delete savedMap[cleanName];
    writeSavedTopologies(savedMap);
    refreshSavedTopologySelect("");
    if (dom.statusText) {
      dom.statusText.textContent = `Deleted saved topology "${cleanName}".`;
    }
    return true;
  } catch (err) {
    if (dom.statusText) {
      dom.statusText.textContent = `Could not delete saved topology: ${err?.message || "localStorage error"}.`;
    }
    return false;
  }
}

function exportTopologyToJson(selectedName = "") {
  const savedMap = readSavedTopologies();
  const useSaved = Boolean(selectedName && savedMap[selectedName]);
  const snapshot = useSaved ? savedMap[selectedName] : serializeTopology();
  const baseName = useSaved ? selectedName : "weblinx-topology";
  const safeSlug = baseName.toLowerCase().replace(/[^a-z0-9-_]+/g, "-").replace(/^-|-$/g, "") || "weblinx-topology";

  const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
    type: "application/json;charset=utf-8"
  });
  const url = URL.createObjectURL(blob);

  const link = document.createElement("a");
  link.href = url;
  link.download = `${safeSlug}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  if (dom.statusText) {
    dom.statusText.textContent = `Exported "${baseName}" to ${safeSlug}.json.`;
  }
}

function importTopologyFromJsonText(rawText, fileName = "topology.json") {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    if (dom.statusText) {
      dom.statusText.textContent = `Could not parse ${fileName}: ${err?.message || "invalid JSON"}.`;
    }
    return false;
  }

  let payload = parsed;
  let label = fileName.replace(/\.json$/i, "") || "Imported Topology";

  if (!Array.isArray(parsed?.nodes) && parsed && typeof parsed === "object") {
    const firstKey = Object.keys(parsed).find(k => Array.isArray(parsed[k]?.nodes));
    if (firstKey) {
      payload = parsed[firstKey];
      label = firstKey;
    }
  }

  const applied = applyTopologyPayload(payload, label);
  if (applied) {
    try {
      const savedMap = readSavedTopologies();
      savedMap[label] = serializeTopology();
      writeSavedTopologies(savedMap);
      refreshSavedTopologySelect(label);
    } catch (_) {
      // Canvas remains loaded even if localStorage is unavailable or full
    }
  }
  return applied;
}

function getAllRouterInterfaceNames(node) {
  const base = TYPE_META[node?.type]?.interfaces || [];
  const extra = Object.keys(node?.consoleState?.ifaceConfig || {}).filter(
    name => !base.includes(name)
  );
  return [...base, ...extra];
}

function markRunningConfigModified(node) {
  if (!node.consoleState) return;
  node.consoleState.unsavedChanges = true;
}

function syncDeviceDomFromNode(node) {
  const nodeEl = dom.canvas?.querySelector(`.node[data-id="${node.id}"]`);
  if (!nodeEl) return;

  const labelEl = nodeEl.querySelector(".node-label");
  if (labelEl) labelEl.textContent = node.name;

  const meta = TYPE_META[node.type];
  if (meta?.hasIp) {
    const canvasIpText = typeof formatNodeCanvasIp === "function"
      ? formatNodeCanvasIp(node)
      : (node.ip || "");
    let ipEl = nodeEl.querySelector(".node-ip");
    if (canvasIpText) {
      if (!ipEl) {
        ipEl = document.createElement("div");
        ipEl.className = "node-ip";
        nodeEl.appendChild(ipEl);
      }
      ipEl.textContent = canvasIpText;
    } else if (ipEl) {
      ipEl.remove();
    }
  }
}

function isInterfaceDown(node, ifaceName) {
  if (!node || !node.consoleState || !ifaceName) return false;
  if (ifaceName.includes(".")) {
    const parentIf = ifaceName.split(".")[0];
    if (Boolean(node.consoleState.ifaceConfig[parentIf]?.shutdown)) {
      return true;
    }
  }
  return Boolean(node.consoleState.ifaceConfig[ifaceName]?.shutdown);
}

function getUsedInterfaces(nodeId) {
  const used = new Set();
  state.links.forEach(l => {
    if (l.from === nodeId && l.fromIf) used.add(l.fromIf);
    if (l.to === nodeId && l.toIf) used.add(l.toIf);
  });
  return used;
}

function getAvailableInterfaces(node) {
  const meta = TYPE_META[node.type];
  const used = getUsedInterfaces(node.id);
  const allNames = node.type === "router"
    ? getAllRouterInterfaceNames(node).filter(name => !/^tunnel\d+$/i.test(name))
    : meta.interfaces;
  return allNames.filter(iface => !used.has(iface));
}

function getNodeInterfaceBindings(nodeId) {
  const nodeMap = Object.fromEntries(state.nodes.map(n => [n.id, n]));
  const map = new Map();
  state.links.forEach(l => {
    if (l.from === nodeId && l.fromIf) {
      const peer = nodeMap[l.to];
      map.set(l.fromIf, peer ? `${peer.name} (${l.toIf})` : "Connected");
    }
    if (l.to === nodeId && l.toIf) {
      const peer = nodeMap[l.from];
      map.set(l.toIf, peer ? `${peer.name} (${l.fromIf})` : "Connected");
    }
  });
  return map;
}

function updateCounts() {
  dom.countsText.textContent =
    `${state.nodes.length} device${state.nodes.length === 1 ? "" : "s"} | ` +
    `${state.links.length} link${state.links.length === 1 ? "" : "s"}`;
}

function nextDeviceName(type) {
  const meta = TYPE_META[type];
  const count = state.nodes.filter(n => n.type === type).length + 1;
  return `${meta.prefix}-${count}`;
}

function addNode(type, x, y) {
  const meta = TYPE_META[type];
  const id = "n_" + Math.random().toString(36).slice(2, 8);
  const node = {
    id,
    type,
    name: nextDeviceName(type),
    x,
    y
  };
  if (meta.hasIp) {
    node.ip = "";
    node.subnetMask = "";
  }
  if (meta.hasConsole) {
    node.consoleState = createConsoleState(node);
  }
  state.nodes.push(node);
  state.selectedId = id;
  state.selectedIds = [id];
  state.selectedNoteId = null;
  hideNoteContextMenu();
  render();
  dom.statusText.textContent = `Added ${node.name} (${meta.title}).`;
}

function deleteNode(id) {
  state.nodes = state.nodes.filter(n => n.id !== id);
  state.links = state.links.filter(l => l.from !== id && l.to !== id);
  state.selectedIds = (state.selectedIds || []).filter(sid => sid !== id);
  if (state.selectedId === id) {
    state.selectedId = state.selectedIds[0] || null;
  }
  if (state.pendingLinkFrom === id) state.pendingLinkFrom = null;
  if (state.pendingPingFrom === id) state.pendingPingFrom = null;
  if (state.poppedOutConsoleNodeId === id) {
    state.poppedOutConsoleNodeId = null;
  }
  if (state.pendingCablePair && (state.pendingCablePair.fromId === id || state.pendingCablePair.toId === id)) {
    closeCablePicker();
  }
  render();
}

function ensureNotesState() {
  if (!Array.isArray(state.notes)) state.notes = [];
  if (!("selectedNoteId" in state)) state.selectedNoteId = null;
}

function ensureNoteContextMenu() {
  if (!dom.canvas) return null;
  let menu = document.getElementById("noteContextMenu");
  if (!menu) {
    menu = document.createElement("div");
    menu.id = "noteContextMenu";
    menu.className = "note-context-menu hidden";
    menu.setAttribute("role", "menu");
    menu.innerHTML = `
      <button id="noteContextDeleteBtn" class="note-context-item" type="button" role="menuitem">
        <span>Delete Note</span>
      </button>
    `;
    dom.canvas.appendChild(menu);

    menu.addEventListener("pointerdown", e => e.stopPropagation());
    menu.addEventListener("contextmenu", e => e.preventDefault());

    document.getElementById("noteContextDeleteBtn")?.addEventListener("click", e => {
      e.stopPropagation();
      const targetNoteId = menu.dataset.noteId || state.selectedNoteId;
      hideNoteContextMenu();
      if (targetNoteId) {
        deleteNote(targetNoteId);
      }
    });
  }
  return menu;
}

function hideNoteContextMenu() {
  const menu = document.getElementById("noteContextMenu");
  if (!menu) return;
  menu.classList.add("hidden");
  delete menu.dataset.noteId;
}

function openNoteContextMenu(noteId, clientX, clientY) {
  const menu = ensureNoteContextMenu();
  if (!menu || !dom.canvas) return;

  const canvasRect = dom.canvas.getBoundingClientRect();
  const menuW = 140;
  const menuH = 38;
  const left = Math.max(8, Math.min(canvasRect.width - menuW - 8, clientX - canvasRect.left));
  const top = Math.max(8, Math.min(canvasRect.height - menuH - 8, clientY - canvasRect.top));

  menu.dataset.noteId = noteId;
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.classList.remove("hidden");
}

function addNote(x = null, y = null, text = "", width = 180, height = 92) {
  ensureNotesState();
  hideNoteContextMenu();
  const rect = dom.canvas?.getBoundingClientRect();
  const minW = 56;
  const minH = 32;
  const maxW = Math.max(minW, width);
  const maxH = Math.max(minH, height);
  const offset = (state.notes.length % 6) * 18;
  const startX = x !== null
    ? x
    : Math.max(12, ((rect?.width || 800) * 0.5) - maxW * 0.5 + offset);
  const startY = y !== null
    ? y
    : Math.max(12, ((rect?.height || 500) * 0.25) + offset);

  const note = {
    id: "note_" + Math.random().toString(36).slice(2, 8),
    x: startX,
    y: startY,
    width: maxW,
    height: maxH,
    text: typeof text === "string" ? text : ""
  };
  state.notes.push(note);
  state.selectedNoteId = note.id;
  state.selectedLinkId = null;
  state.selectedId = null;
  state.selectedIds = [];
  renderSelectionClasses();
  renderNotesLayer();
  renderLinks();
  if (dom.statusText) {
    dom.statusText.textContent = "Added note. Drag to move, double-click text to edit, drag corner to resize, right-click for options.";
  }
  return note;
}

function deleteNote(noteId) {
  ensureNotesState();
  hideNoteContextMenu();
  state.notes = state.notes.filter(n => n.id !== noteId);
  if (state.selectedNoteId === noteId) {
    state.selectedNoteId = null;
  }
  renderNotesLayer();
  if (dom.statusText) {
    dom.statusText.textContent = "Deleted note.";
  }
}

function deleteLink(linkId) {
  if (!linkId) return false;
  const target = state.links.find(l => l.id === linkId);
  if (!target) return false;

  const fromNode = state.nodes.find(n => n.id === target.from);
  const toNode = state.nodes.find(n => n.id === target.to);

  state.links = state.links.filter(l => l.id !== linkId);
  if (state.selectedLinkId === linkId) {
    state.selectedLinkId = null;
  }

  hideLinkContextMenu();
  renderLinks();
  renderInspector();
  updateCounts();

  if (dom.statusText) {
    const leftLabel = fromNode ? `${fromNode.name} [${target.fromIf}]` : target.from;
    const rightLabel = toNode ? `${toNode.name} [${target.toIf}]` : target.to;
    dom.statusText.textContent = `Removed link ${leftLabel} -- ${rightLabel}.`;
  }
  return true;
}

function ensureLinkContextMenu() {
  if (!dom.canvas) return null;
  let menu = document.getElementById("linkContextMenu");
  if (!menu) {
    menu = document.createElement("div");
    menu.id = "linkContextMenu";
    menu.className = "note-context-menu hidden";
    menu.setAttribute("role", "menu");
    menu.style.zIndex = "30";
    menu.innerHTML = `
      <button id="linkContextDeleteBtn" class="note-context-item" type="button" role="menuitem">
        <span>Remove Link</span>
      </button>
    `;
    dom.canvas.appendChild(menu);

    menu.addEventListener("pointerdown", e => e.stopPropagation());
    menu.addEventListener("contextmenu", e => e.preventDefault());

    document.getElementById("linkContextDeleteBtn")?.addEventListener("click", e => {
      e.stopPropagation();
      const targetLinkId = menu.dataset.linkId || state.selectedLinkId;
      hideLinkContextMenu();
      if (targetLinkId) {
        deleteLink(targetLinkId);
      }
    });
  }
  return menu;
}

function hideLinkContextMenu() {
  const menu = document.getElementById("linkContextMenu");
  if (!menu) return;
  menu.classList.add("hidden");
  delete menu.dataset.linkId;
}

function openLinkContextMenu(linkId, clientX, clientY) {
  const menu = ensureLinkContextMenu();
  if (!menu || !dom.canvas) return;

  const canvasRect = dom.canvas.getBoundingClientRect();
  const menuW = 140;
  const menuH = 38;
  const left = Math.max(8, Math.min(canvasRect.width - menuW - 8, clientX - canvasRect.left));
  const top = Math.max(8, Math.min(canvasRect.height - menuH - 8, clientY - canvasRect.top));

  menu.dataset.linkId = linkId;
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.classList.remove("hidden");
}

function renderNotesLayer() {
  ensureNotesState();
  if (!dom.canvas) return;

  const minW = 56;
  const minH = 32;

  let layer = document.getElementById("topologyNotesLayer");
  if (!layer) {
    layer = document.createElement("div");
    layer.id = "topologyNotesLayer";
    dom.canvas.appendChild(layer);
  }

  ensureNoteContextMenu();
  layer.innerHTML = "";

  state.notes.forEach(note => {
    const isSelected = state.selectedNoteId === note.id;
    note.width = Math.max(minW, Number(note.width) || minW);
    note.height = Math.max(minH, Number(note.height) || minH);

    const box = document.createElement("div");
    box.className = "topology-note" + (isSelected ? " selected" : "");
    box.dataset.noteId = note.id;
    box.style.left = `${note.x}px`;
    box.style.top = `${note.y}px`;
    box.style.width = `${note.width}px`;
    box.style.height = `${note.height}px`;
    box.style.minWidth = `${minW}px`;
    box.style.minHeight = `${minH}px`;

    const textEl = document.createElement("div");
    textEl.className = "topology-note-text";
    textEl.dataset.placeholder = "Add a note...";

    let isEditing = false;

    function syncPlaceholderState() {
      const current = String(note.text || "");
      const isEmpty = current.trim().length === 0;
      textEl.classList.toggle("is-placeholder", isEmpty && !isEditing);
      if (isEmpty && !isEditing) {
        textEl.textContent = textEl.dataset.placeholder;
      } else if (!isEditing) {
        textEl.textContent = current;
      }
    }

    syncPlaceholderState();

    const resizeHandle = document.createElement("div");
    resizeHandle.className = "topology-note-resize";
    resizeHandle.title = "Drag to resize";

    function selectOnlyThisNote() {
      const alreadyOnlyThisNote =
        state.selectedNoteId === note.id &&
        state.selectedLinkId === null &&
        state.selectedId === null &&
        (!state.selectedIds || state.selectedIds.length === 0);

      state.selectedNoteId = note.id;
      state.selectedLinkId = null;
      state.selectedId = null;
      state.selectedIds = [];

      if (!alreadyOnlyThisNote) {
        renderSelectionClasses();
        renderInspector();
        layer.querySelectorAll(".topology-note").forEach(otherBox => {
          otherBox.classList.toggle("selected", otherBox.dataset.noteId === note.id);
        });
      }
    }

    box.addEventListener("contextmenu", e => {
      e.preventDefault();
      e.stopPropagation();
      selectOnlyThisNote();
      openNoteContextMenu(note.id, e.clientX, e.clientY);
    });

    box.addEventListener("pointerdown", e => {
      if (e.button !== 0 || e.target === resizeHandle) return;
      e.stopPropagation();
      hideNoteContextMenu();
      selectOnlyThisNote();

      if (isEditing) {
        return;
      }

      const startX = e.clientX;
      const startY = e.clientY;
      const origX = note.x;
      const origY = note.y;
      let hasCaptured = false;
      let didDrag = false;

      function onMove(ev) {
        if (isEditing) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!didDrag && Math.hypot(dx, dy) < 4) return;

        if (!didDrag) {
          didDrag = true;
          try {
            box.setPointerCapture(e.pointerId);
            hasCaptured = true;
          } catch (_) {}
        }

        const rect = dom.canvas.getBoundingClientRect();
        const maxX = Math.max(8, rect.width - note.width - 8);
        const maxY = Math.max(8, rect.height - note.height - 8);
        note.x = Math.max(8, Math.min(maxX, origX + dx));
        note.y = Math.max(8, Math.min(maxY, origY + dy));
        box.style.left = `${note.x}px`;
        box.style.top = `${note.y}px`;
      }

      function onUp(ev) {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        if (hasCaptured && box.hasPointerCapture(ev.pointerId)) {
          box.releasePointerCapture(ev.pointerId);
        }
      }

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });

    function startNoteEdit(e) {
      e.preventDefault();
      e.stopPropagation();
      hideNoteContextMenu();
      selectOnlyThisNote();
      if (isEditing) return;

      isEditing = true;
      textEl.contentEditable = "true";
      textEl.classList.remove("is-placeholder");
      textEl.textContent = String(note.text || "");
      textEl.style.cursor = "text";
      textEl.style.userSelect = "text";
      textEl.style.webkitUserSelect = "text";
      textEl.focus();

      const sel = window.getSelection();
      if (sel && typeof document.createRange === "function") {
        const range = document.createRange();
        range.selectNodeContents(textEl);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }

      function finishEdit() {
        if (!isEditing) return;
        isEditing = false;
        const rawText = textEl.innerText;
        note.text = rawText.trim().length === 0 ? "" : rawText;
        textEl.contentEditable = "false";
        textEl.style.cursor = "grab";
        textEl.style.userSelect = "none";
        textEl.style.webkitUserSelect = "none";
        textEl.removeEventListener("blur", finishEdit);
        textEl.removeEventListener("keydown", onKeyDown);
        syncPlaceholderState();
      }

      function onKeyDown(ev) {
        ev.stopPropagation();
        if (ev.key === "Escape") {
          textEl.blur();
        }
      }

      textEl.addEventListener("blur", finishEdit);
      textEl.addEventListener("keydown", onKeyDown);
    }

    box.addEventListener("dblclick", startNoteEdit);
    textEl.addEventListener("dblclick", startNoteEdit);

    resizeHandle.addEventListener("pointerdown", e => {
      if (e.button !== 0) return;
      e.stopPropagation();
      hideNoteContextMenu();
      selectOnlyThisNote();

      const startX = e.clientX;
      const startY = e.clientY;
      const origW = note.width;
      const origH = note.height;
      resizeHandle.setPointerCapture(e.pointerId);

      function onResizeMove(ev) {
        const rect = dom.canvas.getBoundingClientRect();
        const maxW = Math.max(minW, rect.width - note.x - 8);
        const maxH = Math.max(minH, rect.height - note.y - 8);
        note.width = Math.max(minW, Math.min(maxW, origW + (ev.clientX - startX)));
        note.height = Math.max(minH, Math.min(maxH, origH + (ev.clientY - startY)));
        box.style.width = `${note.width}px`;
        box.style.height = `${note.height}px`;
      }

      function onResizeUp(ev) {
        resizeHandle.removeEventListener("pointermove", onResizeMove);
        resizeHandle.removeEventListener("pointerup", onResizeUp);
        if (resizeHandle.hasPointerCapture(ev.pointerId)) {
          resizeHandle.releasePointerCapture(ev.pointerId);
        }
      }

      resizeHandle.addEventListener("pointermove", onResizeMove);
      resizeHandle.addEventListener("pointerup", onResizeUp);
    });

    box.appendChild(textEl);
    box.appendChild(resizeHandle);
    layer.appendChild(box);
  });
}

function openCablePicker(fromId, toId) {
  if (fromId === toId) return;
  const fromNode = state.nodes.find(n => n.id === fromId);
  const toNode = state.nodes.find(n => n.id === toId);
  if (!fromNode || !toNode) return;

  const fromAvail = getAvailableInterfaces(fromNode);
  const toAvail = getAvailableInterfaces(toNode);

  if (fromAvail.length === 0 || toAvail.length === 0) {
    dom.statusText.textContent =
      fromAvail.length === 0
        ? `No free interfaces available on ${fromNode.name}.`
        : `No free interfaces available on ${toNode.name}.`;
    return;
  }

  state.pendingCablePair = { fromId, toId };
  dom.fromInterfaceLabel.textContent = `${fromNode.name} Interface`;
  dom.toInterfaceLabel.textContent = `${toNode.name} Interface`;

  dom.fromInterfaceSelect.innerHTML = fromAvail
    .map(iface => `<option value="${escapeAttr(iface)}">${escapeHtml(iface)}</option>`)
    .join("");
  dom.toInterfaceSelect.innerHTML = toAvail
    .map(iface => `<option value="${escapeAttr(iface)}">${escapeHtml(iface)}</option>`)
    .join("");

  dom.cablePicker.classList.remove("hidden");
  dom.statusText.textContent = `Choose interfaces to link ${fromNode.name} and ${toNode.name}.`;
}

function closeCablePicker() {
  state.pendingCablePair = null;
  dom.cablePicker.classList.add("hidden");
}

function createLink(fromId, fromIf, toId, toIf) {
  const fromNode = state.nodes.find(n => n.id === fromId);
  const toNode = state.nodes.find(n => n.id === toId);
  if (!fromNode || !toNode) return;

  state.links.push({
    id: "l_" + Math.random().toString(36).slice(2, 8),
    from: fromId,
    fromIf,
    to: toId,
    toIf
  });

  renderLinks();
  renderInspector();
  updateCounts();
  dom.statusText.textContent = `Connected ${fromNode.name} [${fromIf}] -- ${toNode.name} [${toIf}].`;
}

function getSelectedNodeIds() {
  const ids = new Set(state.selectedIds || []);
  if (state.selectedId) ids.add(state.selectedId);
  return ids;
}

function isNodeSelected(id) {
  return getSelectedNodeIds().has(id);
}

function renderSelectionClasses() {
  const selectedSet = getSelectedNodeIds();
  dom.canvas.querySelectorAll(".node").forEach(el => {
    const id = el.dataset.id;
    const isSel = selectedSet.has(id) || id === state.selectedId;
    el.classList.toggle("selected", isSel);
    el.classList.toggle("multi-selected", isSel && selectedSet.size > 1);
    el.style.outline = isSel && selectedSet.size > 1 ? "2px solid #38bdf8" : "";
    el.style.outlineOffset = isSel && selectedSet.size > 1 ? "2px" : "";
    el.classList.toggle("cable-source", id === state.pendingLinkFrom);
    el.classList.toggle("ping-source", id === state.pendingPingFrom);
  });
}

function getPortBadgePosition(fromNode, toNode, indexOffset = 0, badgeWidth = 48) {
  const dx = toNode.x - fromNode.x;
  const dy = toNode.y - fromNode.y;
  const dist = Math.hypot(dx, dy) || 1;
  const ux = dx / dist;
  const uy = dy / dist;

  const halfCardW = 54 + badgeWidth * 0.45;
  const halfCardH = 38 + 10;
  const tx = Math.abs(ux) > 1e-4 ? halfCardW / Math.abs(ux) : Infinity;
  const ty = Math.abs(uy) > 1e-4 ? halfCardH / Math.abs(uy) : Infinity;
  const edgeDistance = Math.min(tx, ty) + indexOffset * 20;

  return {
    x: fromNode.x + ux * edgeDistance,
    y: fromNode.y + uy * edgeDistance
  };
}

function getPortBadgeWidth(label) {
  const textLen = String(label || "").length;
  return Math.max(48, textLen * 6.5 + 14);
}

function resolveTunnelPeer(routerNode, ifaceName, cfg) {
  if (!routerNode || routerNode.type !== "router" || !cfg?.tunnel) return null;
  if (isInterfaceDown(routerNode, ifaceName)) return null;
  const mode = (cfg.tunnel.mode || "gre ip").toLowerCase();
  if (mode && mode !== "gre ip") return null;
  const dst = cfg.tunnel.destination;
  if (!dst) return null;
  const peer = typeof findNodeByIp === "function" ? findNodeByIp(dst) : null;
  if (!peer || peer.type !== "router" || peer.id === routerNode.id) return null;
  return peer;
}

function getVirtualTunnelLinks() {
  const virtualLinks = [];
  const seenPairs = new Set();

  state.nodes.forEach(routerNode => {
    if (routerNode.type !== "router" || !routerNode.consoleState?.ifaceConfig) return;
    Object.entries(routerNode.consoleState.ifaceConfig).forEach(([ifaceName, cfg]) => {
      if (!/^tunnel\d+$/i.test(ifaceName) || !cfg?.tunnel) return;
      const peer = resolveTunnelPeer(routerNode, ifaceName, cfg);
      if (!peer) return;

      const pairKey = [routerNode.id, peer.id].sort().join("::") + "::" + ifaceName.toLowerCase();
      if (seenPairs.has(pairKey)) return;
      seenPairs.add(pairKey);

      const peerTunnelEntry = Object.entries(peer.consoleState?.ifaceConfig || {}).find(
        ([pIf, pCfg]) =>
          /^tunnel\d+$/i.test(pIf) &&
          !isInterfaceDown(peer, pIf) &&
          pCfg?.tunnel?.destination &&
          (typeof findNodeByIp === "function" ? findNodeByIp(pCfg.tunnel.destination)?.id === routerNode.id : false)
      );

      virtualLinks.push({
        id: `vt_${routerNode.id}_${ifaceName}`,
        from: routerNode.id,
        fromIf: ifaceName,
        to: peer.id,
        toIf: peerTunnelEntry ? peerTunnelEntry[0] : ifaceName,
        isTunnel: true
      });
    });
  });

  return virtualLinks;
}

function renderLinks() {
  const nodeMap = Object.fromEntries(state.nodes.map(n => [n.id, n]));
  const lineMarkup = [];
  const labelMarkup = [];
  const perNodeBadgeCount = new Map();

  function nextBadgeSlot(nodeId) {
    const count = perNodeBadgeCount.get(nodeId) || 0;
    perNodeBadgeCount.set(nodeId, count + 1);
    return count === 0 ? 0 : (count % 2 === 1 ? Math.ceil(count / 2) : -Math.ceil(count / 2));
  }

  const allLinks = [...state.links, ...getVirtualTunnelLinks()];

  allLinks.forEach(link => {
    const a = nodeMap[link.from];
    const b = nodeMap[link.to];
    if (!a || !b) return;

    const down = isInterfaceDown(a, link.fromIf) || isInterfaceDown(b, link.toIf);
    const lineClass = down
      ? "link-line link-down"
      : (link.isTunnel ? "link-line link-active link-tunnel" : "link-line link-active");
    const extraStyle = link.isTunnel ? ` stroke-dasharray="6 4"` : "";

    lineMarkup.push(
      `<line class="${lineClass}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"${extraStyle} />`
    );

    if (!link.isTunnel && link.id) {
      const isLinkSelected = state.selectedLinkId === link.id;
      if (isLinkSelected) {
        lineMarkup.push(
          `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#38bdf8" stroke-width="6" stroke-linecap="round" opacity="0.45" style="pointer-events: none;" />`
        );
      }
      lineMarkup.push(
        `<line class="link-hit-target" data-link-id="${escapeAttr(link.id)}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="transparent" stroke-width="12" style="pointer-events: stroke; cursor: pointer;" />`
      );
    }

    const widthA = getPortBadgeWidth(link.fromIf);
    const widthB = getPortBadgeWidth(link.toIf);
    const posA = getPortBadgePosition(a, b, nextBadgeSlot(a.id), widthA);
    const posB = getPortBadgePosition(b, a, nextBadgeSlot(b.id), widthB);

    labelMarkup.push(`
      <g>
        <rect class="link-port-bg" x="${posA.x - widthA / 2}" y="${posA.y - 8}" width="${widthA}" height="16" rx="4" />
        <text class="link-port-label" x="${posA.x}" y="${posA.y + 3}" text-anchor="middle">${escapeHtml(link.fromIf || "")}</text>
      </g>
      <g>
        <rect class="link-port-bg" x="${posB.x - widthB / 2}" y="${posB.y - 8}" width="${widthB}" height="16" rx="4" />
        <text class="link-port-label" x="${posB.x}" y="${posB.y + 3}" text-anchor="middle">${escapeHtml(link.toIf || "")}</text>
      </g>
    `);
  });

  dom.linksLayer.innerHTML = lineMarkup.join("");
  dom.linkLabelsLayer.innerHTML = labelMarkup.join("");

  ensureLinkContextMenu();
  dom.linksLayer.querySelectorAll(".link-hit-target").forEach(hitEl => {
    const linkId = hitEl.dataset.linkId;
    hitEl.addEventListener("pointerdown", e => {
      e.stopPropagation();
    });
    hitEl.addEventListener("click", e => {
      e.stopPropagation();
      hideNoteContextMenu();
      hideLinkContextMenu();

      if (state.selectedLinkId === linkId) {
        state.selectedLinkId = null;
        renderLinks();
        renderInspector();
        if (dom.statusText) {
          dom.statusText.textContent = "Link deselected.";
        }
        return;
      }

      state.selectedLinkId = linkId;
      state.selectedId = null;
      state.selectedIds = [];
      state.selectedNoteId = null;
      renderSelectionClasses();
      renderNotesLayer();
      renderLinks();
      renderInspector();
      if (dom.statusText) {
        dom.statusText.textContent = "Link selected. Press Delete/Backspace or right-click to remove.";
      }
    });
    hitEl.addEventListener("contextmenu", e => {
      e.preventDefault();
      e.stopPropagation();
      hideNoteContextMenu();
      state.selectedLinkId = linkId;
      state.selectedId = null;
      state.selectedIds = [];
      state.selectedNoteId = null;
      renderSelectionClasses();
      renderNotesLayer();
      renderLinks();
      renderInspector();
      openLinkContextMenu(linkId, e.clientX, e.clientY);
    });
  });
}

function render() {
  ensureNotesState();
  ensurePingUiElements();
  const marqueeEl = document.getElementById("marqueeSelectionBox");
  dom.canvas.querySelectorAll(".node").forEach(el => el.remove());

  const selectedSet = getSelectedNodeIds();

  state.nodes.forEach(node => {
    const meta = TYPE_META[node.type];
    const el = document.createElement("div");
    const isSel = selectedSet.has(node.id) || node.id === state.selectedId;
    el.className =
      "node" +
      (isSel ? " selected" : "") +
      (isSel && selectedSet.size > 1 ? " multi-selected" : "") +
      (node.id === state.pendingLinkFrom ? " cable-source" : "") +
      (node.id === state.pendingPingFrom ? " ping-source" : "");
    if (isSel && selectedSet.size > 1) {
      el.style.outline = "2px solid #38bdf8";
      el.style.outlineOffset = "2px";
    }
    el.dataset.id = node.id;
    el.style.left = `${node.x}px`;
    el.style.top = `${node.y}px`;

    const canvasIpText = formatNodeCanvasIp(node);
    const ipLine = meta.hasIp && canvasIpText
      ? `<div class="node-ip">${escapeHtml(canvasIpText)}</div>`
      : "";

    el.innerHTML = `
      <span class="status-dot" title="Device Powered On"></span>
      <div class="node-icon" style="color: ${meta.color};">${meta.svg}</div>
      <div class="node-label">${escapeHtml(node.name)}</div>
      ${ipLine}
    `;

    el.addEventListener("pointerdown", e => {
      if (e.button !== 0) return;
      e.stopPropagation();
      state.selectedNoteId = null;
      hideNoteContextMenu();

      if (state.pingMode) {
        if (!meta.hasIp) {
          dom.statusText.textContent = `${node.name} is a ${meta.title} (Layer 2 only). Select a Router or User Endpoint to ping.`;
          return;
        }
        if (!state.pendingPingFrom) {
          state.pendingPingFrom = node.id;
          state.selectedId = node.id;
          state.selectedIds = [node.id];
          state.selectedLinkId = null;
          renderSelectionClasses();
          renderLinks();
          renderInspector();
          dom.statusText.textContent = `Ping source: ${node.name} (${formatNodeCanvasIp(node) || "no IP"}). Click a target Router or Endpoint.`;
        } else if (state.pendingPingFrom === node.id) {
          state.pendingPingFrom = null;
          renderSelectionClasses();
          dom.statusText.textContent = "Ping source selection cleared.";
        } else {
          const srcNode = state.nodes.find(n => n.id === state.pendingPingFrom);
          state.pendingPingFrom = null;
          if (srcNode) {
            runInteractivePing(srcNode, node);
          } else {
            exitPingMode();
          }
        }
        return;
      }

      if (state.cableMode) {
        if (state.pendingCablePair) return;
        if (!state.pendingLinkFrom) {
          state.pendingLinkFrom = node.id;
          state.selectedId = node.id;
          state.selectedIds = [node.id];
          state.selectedLinkId = null;
          renderSelectionClasses();
          renderLinks();
          renderInspector();
          dom.statusText.textContent = `Source selected: ${node.name}. Click a second device to choose interfaces.`;
        } else if (state.pendingLinkFrom === node.id) {
          state.pendingLinkFrom = null;
          renderSelectionClasses();
          dom.statusText.textContent = "Source selection cleared.";
        } else {
          const sourceId = state.pendingLinkFrom;
          state.pendingLinkFrom = null;
          renderSelectionClasses();
          openCablePicker(sourceId, node.id);
        }
        return;
      }

      const currentSelected = getSelectedNodeIds();
      const dragGroupIds = currentSelected.has(node.id)
        ? Array.from(currentSelected)
        : [node.id];

      state.selectedId = node.id;
      state.selectedIds = dragGroupIds;
      state.selectedLinkId = null;

      const groupMembers = state.nodes
        .filter(n => dragGroupIds.includes(n.id))
        .map(n => ({
          node: n,
          el: dom.canvas.querySelector(`.node[data-id="${n.id}"]`) || (n.id === node.id ? el : null),
          origX: n.x,
          origY: n.y
        }));

      groupMembers.forEach(m => m.el?.classList.add("dragging"));
      el.setPointerCapture(e.pointerId);

      state.dragState = {
        id: node.id,
        el,
        startX: e.clientX,
        startY: e.clientY,
        origX: node.x,
        origY: node.y,
        groupMembers,
        moved: false
      };
      renderSelectionClasses();
      renderNotesLayer();
      renderLinks();
      renderInspector();
    });

    el.addEventListener("pointermove", e => {
      if (!state.dragState || state.dragState.id !== node.id) return;
      const dx = e.clientX - state.dragState.startX;
      const dy = e.clientY - state.dragState.startY;
      if (Math.hypot(dx, dy) > 2) state.dragState.moved = true;

      const rect = dom.canvas.getBoundingClientRect();
      const minX = 64;
      const maxX = rect.width - 64;
      const minY = 52;
      const maxY = rect.height - 52;

      const members = state.dragState.groupMembers || [{
        node,
        el,
        origX: state.dragState.origX,
        origY: state.dragState.origY
      }];

      members.forEach(m => {
        m.node.x = Math.max(minX, Math.min(maxX, m.origX + dx));
        m.node.y = Math.max(minY, Math.min(maxY, m.origY + dy));
        if (m.el) {
          m.el.style.left = `${m.node.x}px`;
          m.el.style.top = `${m.node.y}px`;
        }
      });

      renderLinks();
    });

    el.addEventListener("pointerup", e => {
      if (!state.dragState || state.dragState.id !== node.id) return;
      const members = state.dragState.groupMembers || [];
      members.forEach(m => m.el?.classList.remove("dragging"));
      if (el.hasPointerCapture(e.pointerId)) {
        el.releasePointerCapture(e.pointerId);
      }
      if (state.dragState.moved) {
        if (members.length > 1) {
          dom.statusText.textContent = `Moved ${members.length} selected devices together.`;
        } else {
          dom.statusText.textContent = `Moved ${node.name} to (${Math.round(node.x)}, ${Math.round(node.y)}).`;
        }
      }
      state.dragState = null;
    });

    dom.canvas.appendChild(el);
  });

  if (marqueeEl) {
    dom.canvas.appendChild(marqueeEl);
  }

  renderNotesLayer();
  renderLinks();
  renderInspector();
  renderConsoleDialog();
  updateCounts();
}

function seedTopology() {
  const w = dom.canvas.clientWidth || 800;
  const h = dom.canvas.clientHeight || 500;
  const cx = w * 0.5;
  const cy = h * 0.48;

  state.nodes = [
    { id: "n1", type: "router", name: "Router-1", ip: "", subnetMask: "", x: cx - 180, y: cy - 60 },
    { id: "n2", type: "switch", name: "Switch-1", x: cx + 20, y: cy + 20 },
    { id: "n3", type: "endpoint", name: "User-PC-1", ip: "", subnetMask: "", x: cx + 200, y: cy - 60 }
  ];
  state.nodes.forEach(n => {
    if (TYPE_META[n.type]?.hasConsole) {
      n.consoleState = createConsoleState(n);
    }
  });

  state.links = [
    { id: "l1", from: "n1", fromIf: "Gig0/0", to: "n2", toIf: "Fa0/1" },
    { id: "l2", from: "n2", fromIf: "Fa0/2", to: "n3", toIf: "Eth0" }
  ];
  state.notes = [];
  state.selectedId = "n1";
  state.selectedIds = ["n1"];
  state.selectedNoteId = null;
  state.selectedLinkId = null;
  state.inspectorTab = "config";
  state.poppedOutConsoleNodeId = null;
  state.pendingPingFrom = null;
  state.dialogPosition = null;
  hideNoteContextMenu();
  hideLinkContextMenu();
  closeCablePicker();
  state.pendingLinkFrom = null;
  document.getElementById("pingResultBanner")?.classList.add("hidden");
  render();
}

function clearCanvas(statusMessage = "Canvas cleared.") {
  state.nodes = [];
  state.links = [];
  state.notes = [];
  state.selectedId = null;
  state.selectedIds = [];
  state.selectedNoteId = null;
  state.selectedLinkId = null;
  state.pendingLinkFrom = null;
  state.pendingPingFrom = null;
  state.poppedOutConsoleNodeId = null;
  state.dialogPosition = null;
  hideNoteContextMenu();
  hideLinkContextMenu();
  document.getElementById("pingResultBanner")?.classList.add("hidden");
  closeCablePicker();
  render();
  if (dom.statusText) {
    dom.statusText.textContent = statusMessage;
  }
}

function deleteLink(linkId) {
  if (!linkId) return false;
  const target = state.links.find(l => l.id === linkId);
  if (!target) return false;

  const fromNode = state.nodes.find(n => n.id === target.from);
  const toNode = state.nodes.find(n => n.id === target.to);

  state.links = state.links.filter(l => l.id !== linkId);
  if (state.selectedLinkId === linkId) {
    state.selectedLinkId = null;
  }

  hideLinkContextMenu();
  renderLinks();
  renderInspector();
  updateCounts();

  if (dom.statusText) {
    const leftLabel = fromNode ? `${fromNode.name} [${target.fromIf}]` : target.from;
    const rightLabel = toNode ? `${toNode.name} [${target.toIf}]` : target.to;
    dom.statusText.textContent = `Removed link ${leftLabel} -- ${rightLabel}.`;
  }
  return true;
}

function ensureLinkContextMenu() {
  if (!dom.canvas) return null;
  let menu = document.getElementById("linkContextMenu");
  if (!menu) {
    menu = document.createElement("div");
    menu.id = "linkContextMenu";
    menu.className = "note-context-menu hidden";
    menu.setAttribute("role", "menu");
    menu.style.zIndex = "30";
    menu.innerHTML = `
      <button id="linkContextDeleteBtn" class="note-context-item" type="button" role="menuitem">
        <span>Remove Link</span>
      </button>
    `;
    dom.canvas.appendChild(menu);

    menu.addEventListener("pointerdown", e => e.stopPropagation());
    menu.addEventListener("contextmenu", e => e.preventDefault());

    document.getElementById("linkContextDeleteBtn")?.addEventListener("click", e => {
      e.stopPropagation();
      const targetLinkId = menu.dataset.linkId || state.selectedLinkId;
      hideLinkContextMenu();
      if (targetLinkId) {
        deleteLink(targetLinkId);
      }
    });
  }
  return menu;
}

function hideLinkContextMenu() {
  const menu = document.getElementById("linkContextMenu");
  if (!menu) return;
  menu.classList.add("hidden");
  delete menu.dataset.linkId;
}

function openLinkContextMenu(linkId, clientX, clientY) {
  const menu = ensureLinkContextMenu();
  if (!menu || !dom.canvas) return;

  const canvasRect = dom.canvas.getBoundingClientRect();
  const menuW = 140;
  const menuH = 38;
  const left = Math.max(8, Math.min(canvasRect.width - menuW - 8, clientX - canvasRect.left));
  const top = Math.max(8, Math.min(canvasRect.height - menuH - 8, clientY - canvasRect.top));

  menu.dataset.linkId = linkId;
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  menu.classList.remove("hidden");
}