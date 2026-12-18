const TOPOLOGY_STORAGE_KEY = "weblinx_saved_topologies_v1";

const TYPE_META = {
  router: {
    title: "Router",
    prefix: "R",
    color: "#38bdf8",
    hasIp: true,
    hasConsole: true,
    interfaces: ["Gig0/0", "Gig0/1", "Gig0/2", "Gig0/3"],
    svg: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v10M7 12h10M8.5 8.5l7 7M15.5 8.5l-7 7" />
    </svg>`
  },
    switch: {
    title: "Basic Switch",
    prefix: "SW",
    color: "#22c55e",
    hasIp: false,
    hasConsole: true,
    interfaces: ["Fa0/1", "Fa0/2", "Fa0/3", "Fa0/4", "Fa0/5", "Fa0/6", "Gi0/1", "Gi0/2"],
    svg: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <rect x="3" y="7" width="18" height="10" rx="2" />
      <path d="M7 12h2M11 12h2M15 12h2" />
    </svg>`
  },
  endpoint: {
    title: "User Endpoint",
    prefix: "PC",
    color: "#f59e0b",
    hasIp: true,
    hasConsole: false,
    interfaces: ["Eth0", "Eth1"],
    svg: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </svg>`
  }
};

const state = {
  nodes: [],
  links: [],
  notes: [],
  selectedId: null,
  selectedIds: [],
  selectedNoteId: null,
  selectedLinkId: null,
  inspectorTab: "config", // "config" | "console"
  poppedOutConsoleNodeId: null,
  dialogPosition: null, // { left, top }
  dialogDragState: null,
  cableMode: false,
  pingMode: false,
  pendingLinkFrom: null,
  pendingPingFrom: null,
  pendingCablePair: null, // { fromId, toId }
  dragState: null,
  marqueeState: null
};

const dom = {
  canvas: document.getElementById("canvas"),
  linksLayer: document.getElementById("linksLayer"),
  linkLabelsLayer: document.getElementById("linkLabelsLayer"),
  inspectorContent: document.getElementById("inspectorContent"),
  cableModeBtn: document.getElementById("cableModeBtn"),
  addNoteBtn: document.getElementById("addNoteBtn"),
  saveTopologyBtn: document.getElementById("saveTopologyBtn"),
  savedTopologySelect: document.getElementById("savedTopologySelect"),
  loadTopologyBtn: document.getElementById("loadTopologyBtn"),
  deleteSavedTopologyBtn: document.getElementById("deleteSavedTopologyBtn"),
  cablePicker: document.getElementById("cablePicker"),
  fromInterfaceLabel: document.getElementById("fromInterfaceLabel"),
  toInterfaceLabel: document.getElementById("toInterfaceLabel"),
  fromInterfaceSelect: document.getElementById("fromInterfaceSelect"),
  toInterfaceSelect: document.getElementById("toInterfaceSelect"),
  confirmCableBtn: document.getElementById("confirmCableBtn"),
  cancelCableBtn: document.getElementById("cancelCableBtn"),
  consoleDialog: document.getElementById("consoleDialog"),
  consoleDialogHeader: document.getElementById("consoleDialogHeader"),
  consoleDialogTitle: document.getElementById("consoleDialogTitle"),
  consoleDialogBody: document.getElementById("consoleDialogBody"),
  dockConsoleBtn: document.getElementById("dockConsoleBtn"),
  closeConsoleDialogBtn: document.getElementById("closeConsoleDialogBtn"),
  statusText: document.getElementById("statusText"),
  countsText: document.getElementById("countsText")
};

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/'/g, "&#39;");
}