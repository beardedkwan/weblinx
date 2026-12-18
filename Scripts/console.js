function formatConfigLines(node, snapshot) {
  const meta = TYPE_META[node.type];
  const lines = [
    "!",
    `hostname ${snapshot.hostname}`,
    "!"
  ];

  if (node.type === "switch" && snapshot.vlans) {
    Object.values(snapshot.vlans)
      .sort((a, b) => a.id - b.id)
      .forEach(v => {
        if (v.id === 1) return;
        lines.push(`vlan ${v.id}`);
        if (v.name) lines.push(` name ${v.name}`);
      });
    lines.push("!");
  }

  const ifaceNames = node.type === "router"
    ? Object.keys(snapshot.ifaceConfig || {})
    : (meta?.interfaces || []);

  ifaceNames.forEach(iface => {
    const cfg = snapshot.ifaceConfig[iface] || {};
    lines.push(`interface ${iface}`);
    if (cfg.description) {
      lines.push(` description ${cfg.description}`);
    }
    if (node.type === "router" && cfg.dot1qVlan) {
      lines.push(` encapsulation dot1q ${cfg.dot1qVlan}`);
    }
    if (node.type === "router" && cfg.ip && cfg.mask) {
      lines.push(` ip address ${cfg.ip} ${cfg.mask}`);
    }
    if (node.type === "router" && /^tunnel\d+$/i.test(iface) && cfg.tunnel) {
      if (cfg.tunnel.source) {
        lines.push(` tunnel source ${cfg.tunnel.source}`);
      }
      if (cfg.tunnel.destination) {
        lines.push(` tunnel destination ${cfg.tunnel.destination}`);
      }
      if (cfg.tunnel.mode) {
        lines.push(` tunnel mode ${cfg.tunnel.mode}`);
      }
    }
    if (node.type === "switch") {
      if (cfg.switchportMode === "access") {
        lines.push(" switchport mode access");
        if (cfg.accessVlan && cfg.accessVlan !== 1) {
          lines.push(` switchport access vlan ${cfg.accessVlan}`);
        }
      } else if (cfg.switchportMode === "trunk") {
        lines.push(" switchport mode trunk");
        if (cfg.trunkAllowedVlans && cfg.trunkAllowedVlans !== "1-4094") {
          lines.push(` switchport trunk allowed vlan ${cfg.trunkAllowedVlans}`);
        }
      }
    }
    lines.push(cfg.shutdown ? " shutdown" : " no shutdown");
    lines.push("!");
  });

  if (node.type === "router" && snapshot.ospf?.enabled) {
    lines.push(`router ospf ${snapshot.ospf.processId || 1}`);
    if (snapshot.ospf.routerId) {
      lines.push(` router-id ${snapshot.ospf.routerId}`);
    }
    (snapshot.ospf.networks || []).forEach(net => {
      lines.push(` network ${net.networkAddress} ${net.wildcardMask} area ${net.area}`);
    });
    lines.push("!");
  }

  if (node.type === "router" && (snapshot.staticRoutes || []).length > 0) {
    snapshot.staticRoutes.forEach(rt => {
      const adSuffix = rt.distance && rt.distance !== 1 ? ` ${rt.distance}` : "";
      lines.push(`ip route ${rt.networkAddress} ${rt.mask} ${rt.target}${adSuffix}`);
    });
    lines.push("!");
  }

  return lines;
}

function getPromptString(node) {
  const c = node.consoleState;
  if (!c) return `[${node.name}]`;
  if (c.mode === "exec") return `${node.name}#`;
  if (c.mode === "config") return `${node.name}(config)#`;
  if (c.mode === "interface") return `${node.name}(config-if)#`;
  if (c.mode === "vlan") return `${node.name}(config-vlan)#`;
  if (c.mode === "ospf") return `${node.name}(config-router)#`;
  return `[${node.name}]`;
}

function appendConsoleLine(node, text, cls = "") {
  if (!node.consoleState) return;
  node.consoleState.logs.push({ text, cls });
}

function formatConsoleLogs(node) {
  const logs = node.consoleState?.logs || [];
  return logs
    .map(entry => {
      if (typeof entry === "string") return `<div>${escapeHtml(entry)}</div>`;
      const cls = entry.cls ? ` class="${entry.cls}"` : "";
      return `<div${cls}>${escapeHtml(entry.text)}</div>`;
    })
    .join("");
}

function getSyncBadgeMarkup(node) {
  const unsaved = Boolean(node.consoleState?.unsavedChanges);
  const cls = unsaved ? "console-sync-badge unsaved" : "console-sync-badge";
  const label = unsaved ? "unsaved run-config" : "startup synced";
  return `<span class="${cls}">${label}</span>`;
}

function focusConsoleInput(prefix) {
  const targetInput = document.getElementById(`${prefix}ConsoleInput`);
  if (!targetInput) return;
  targetInput.focus({ preventScroll: true });
  const len = targetInput.value.length;
  if (typeof targetInput.setSelectionRange === "function") {
    targetInput.setSelectionRange(len, len);
  }
}

function buildConsoleMarkup(node, prefix) {
  const promptStr = getPromptString(node);
  const roleHint =
    node.type === "switch"
      ? ", vlan ID, name VLAN_NAME, no name, description TEXT, switchport mode access|trunk, switchport access vlan ID, switchport trunk allowed vlan LIST, show vlan brief, show interfaces switchport"
      : ", interface Tunnel0, tunnel source SRC, tunnel destination DST, tunnel mode gre ip, ip route NET MASK NH_OR_IF, show ip route, router ospf PID, show ip int brief";

  return `
    <div class="console-box" id="${prefix}ConsoleBox">
      <div class="console-output" id="${prefix}ConsoleOutput">${formatConsoleLogs(node)}</div>
      <div class="console-input-row">
        <span class="console-prompt" id="${prefix}ConsolePrompt">${escapeHtml(promptStr)}</span>
        <input class="console-input" id="${prefix}ConsoleInput" type="text" autocomplete="off" spellcheck="false" placeholder="Type command (enable, conf t, int Tunnel0, ip route ..., ping IP, do wr, ?)..." />
      </div>
    </div>
    <div class="console-hint">
      Test/Save/Show: <code>ping &lt;ip&gt;</code>, <code>do ping &lt;ip&gt;</code>, <code>do wr</code>, <code>copy run start</code>, <code>wr</code>, <code>write erase</code>, <code>show run</code>, <code>show start</code>, <code>reload</code>${roleHint}.
    </div>
  `;
}

function bindConsoleEvents(node, prefix, onStateChange) {
  const boxEl = document.getElementById(`${prefix}ConsoleBox`);
  const outEl = document.getElementById(`${prefix}ConsoleOutput`);
  const inEl = document.getElementById(`${prefix}ConsoleInput`);
  const promptEl = document.getElementById(`${prefix}ConsolePrompt`);

  if (outEl) {
    outEl.scrollTop = outEl.scrollHeight;
  }

  boxEl?.addEventListener("click", () => {
    const sel = window.getSelection();
    if (sel && sel.toString().length > 0) return;
    focusConsoleInput(prefix);
  });

  inEl?.addEventListener("pointerdown", e => e.stopPropagation());

  inEl?.addEventListener("keydown", e => {
    const c = node.consoleState;
    if (!c) return;

    if (e.key === "Enter") {
      e.preventDefault();
      const cmd = inEl.value;
      inEl.value = "";
      executeIosCommand(node, cmd);
      if (outEl) {
        outEl.innerHTML = formatConsoleLogs(node);
        outEl.scrollTop = outEl.scrollHeight;
      }
      if (promptEl) {
        promptEl.textContent = getPromptString(node);
      }
      if (typeof onStateChange === "function") {
        onStateChange();
      }
      focusConsoleInput(prefix);
      requestAnimationFrame(() => focusConsoleInput(prefix));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (c.history.length > 0) {
        c.historyIndex = Math.max(0, c.historyIndex - 1);
        inEl.value = c.history[c.historyIndex] || "";
        focusConsoleInput(prefix);
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (c.history.length > 0) {
        c.historyIndex = Math.min(c.history.length, c.historyIndex + 1);
        inEl.value = c.history[c.historyIndex] || "";
        focusConsoleInput(prefix);
      }
    } else if (e.key === "Tab") {
      e.preventDefault();
      const current = inEl.value.trim().toLowerCase();
      const candidates = [
        "enable",
        "disable",
        "configure terminal",
        "ip route ",
        "no ip route ",
        "tunnel source ",
        "no tunnel source",
        "tunnel destination ",
        "no tunnel destination",
        "tunnel mode gre ip",
        "no tunnel mode",
        "router ospf ",
        "no router ospf ",
        "network ",
        "router-id ",
        "description ",
        "no description",
        "encapsulation dot1q ",
        "no encapsulation dot1q",
        "vlan ",
        "no vlan ",
        "name ",
        "no name",
        "ping ",
        "do ping ",
        "copy running-config startup-config",
        "copy run start",
        "write memory",
        "write erase",
        "do write memory",
        "do copy run start",
        "do show running-config",
        "do show startup-config",
        "do show ip route",
        "do show vlan brief",
        "do show interfaces switchport",
        "do show interfaces",
        "do show ip interface brief",
        "do show ip int brief",
        "do show ip ospf",
        "show running-config",
        "show startup-config",
        "show ip route",
        "show vlan brief",
        "show interfaces switchport",
        "show interfaces",
        "show ip interface brief",
        "show ip int brief",
        "show ip ospf",
        "switchport mode access",
        "switchport mode trunk",
        "no switchport mode",
        "switchport access vlan ",
        "no switchport access vlan",
        "switchport trunk allowed vlan ",
        "no switchport trunk allowed vlan",
        "interface ",
        "hostname ",
        "ip address ",
        "no ip address",
        "no shutdown",
        "shutdown",
        "reload",
        "exit",
        "end"
      ];
      const match = candidates.find(item => item.startsWith(current) && current.length > 0);
      if (match) {
        inEl.value = match;
        focusConsoleInput(prefix);
      }
    }
  });
}

function refreshConsoleHeaderAndSyncBadges(node) {
  const meta = TYPE_META[node.type];
  dom.consoleDialogTitle.textContent = `${meta.title} Console - ${node.name}`;
  const dialogBadge = dom.consoleDialog.querySelector(".console-sync-badge");
  if (dialogBadge) {
    dialogBadge.outerHTML = getSyncBadgeMarkup(node);
  }
  if (state.selectedId === node.id) {
    if (state.inspectorTab === "console") {
      const titleEl = dom.inspectorContent.querySelector(".inspector-title");
      if (titleEl) titleEl.textContent = `${meta.title} - ${node.name}`;
      const inspBadge = dom.inspectorContent.querySelector(".console-sync-badge");
      if (inspBadge) {
        inspBadge.outerHTML = getSyncBadgeMarkup(node);
      }
      const inspOut = document.getElementById("inspConsoleOutput");
      const inspPrompt = document.getElementById("inspConsolePrompt");
      if (inspOut) {
        inspOut.innerHTML = formatConsoleLogs(node);
        inspOut.scrollTop = inspOut.scrollHeight;
      }
      if (inspPrompt) {
        inspPrompt.textContent = getPromptString(node);
      }
    } else {
      renderInspector();
    }
  }
}

function renderConsoleDialog() {
  const node = state.nodes.find(n => n.id === state.poppedOutConsoleNodeId && TYPE_META[n.type]?.hasConsole);
  if (!node) {
    dom.consoleDialog.classList.add("hidden");
    return;
  }

  const meta = TYPE_META[node.type];
  dom.consoleDialog.classList.remove("hidden");
  dom.consoleDialogTitle.textContent = `${meta.title} Console - ${node.name}`;

  let badgeEl = dom.consoleDialogHeader.querySelector(".console-sync-badge");
  if (!badgeEl) {
    badgeEl = document.createElement("span");
    dom.consoleDialogHeader.querySelector(".console-dialog-title-wrap")?.appendChild(badgeEl);
  }
  badgeEl.outerHTML = getSyncBadgeMarkup(node);

  if (state.dialogPosition) {
    dom.consoleDialog.style.left = `${state.dialogPosition.left}px`;
    dom.consoleDialog.style.top = `${state.dialogPosition.top}px`;
    dom.consoleDialog.style.right = "auto";
  } else {
    dom.consoleDialog.style.left = "";
    dom.consoleDialog.style.top = "48px";
    dom.consoleDialog.style.right = "28px";
  }

  dom.consoleDialogBody.innerHTML = buildConsoleMarkup(node, "dialog");
  bindConsoleEvents(node, "dialog", () => refreshConsoleHeaderAndSyncBadges(node));
}

function findNodeByIp(targetIp) {
  const cleaned = String(targetIp || "").split("/")[0].trim();
  return state.nodes.find(n => {
    if (!TYPE_META[n.type]?.hasIp) return false;
    if (n.type === "router" && n.consoleState?.ifaceConfig) {
      const matchedIf = Object.entries(n.consoleState.ifaceConfig).find(
        ([ifaceName, cfg]) => cfg && !isInterfaceDown(n, ifaceName) && String(cfg.ip || "").split("/")[0].trim() === cleaned
      );
      if (matchedIf) return true;
    }
    const primary = getDevicePrimarySubnet(n);
    if (primary && primary.ip === cleaned) return true;
    if (n.type !== "router" && String(n.ip || "").split("/")[0].trim() === cleaned) return true;
    return false;
  }) || null;
}

function executePingCommand(node, targetArg) {
  const rawTarget = (targetArg || "").trim();
  const targetIp = rawTarget.split("/")[0].trim();
  if (!targetIp) {
    appendConsoleLine(node, "% Incomplete command. Usage: ping <ipv4-address>", "console-line-err");
    return;
  }
  if (!isValidIpv4(targetIp)) {
    appendConsoleLine(node, `% Invalid IP address '${rawTarget}'.`, "console-line-err");
    return;
  }

  appendConsoleLine(node, "Type escape sequence to abort.");
  appendConsoleLine(node, `Sending 5, 100-byte ICMP Echos to ${targetIp}, timeout is 2 seconds:`);

  const targetNode = findNodeByIp(targetIp);
  if (!targetNode) {
    appendConsoleLine(node, ".....");
    appendConsoleLine(node, "Success rate is 0 percent (0/5)");
    return;
  }

  const result = evaluateReachability(node, targetNode, targetIp);
  if (result.reachable) {
    appendConsoleLine(node, "!!!!!");
    appendConsoleLine(node, "Success rate is 100 percent (5/5), round-trip min/avg/max = 1/2/4 ms");
  } else {
    appendConsoleLine(node, "U.U.U");
    appendConsoleLine(node, "Success rate is 0 percent (0/5)");
  }
}

function saveRunningToStartup(node, cmdLabel) {
  const c = node.consoleState;
  c.startupConfig = buildConfigSnapshot(node);
  c.unsavedChanges = false;
  appendConsoleLine(node, "Building configuration...");
  appendConsoleLine(node, `[OK] (${cmdLabel} -> startup-config saved to NVRAM)`);
}

function restoreStartupToRunning(node) {
  const c = node.consoleState;
  const start = c.startupConfig;

  if (!start) {
    const defaultShutdown = node.type === "router";
    node.name = `${TYPE_META[node.type].prefix}-1`;
    if (TYPE_META[node.type].hasIp) {
      node.ip = "";
      node.subnetMask = "";
    }
    if (node.type === "switch") {
      c.vlans = { 1: { id: 1, name: "default", status: "active" } };
    }
    if (node.type === "router") {
      c.ospf = createDefaultOspfState(node);
      c.staticRoutes = [];
    }
    c.ifaceConfig = {};
    (TYPE_META[node.type].interfaces || []).forEach(iface => {
      c.ifaceConfig[iface] = {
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
    c.unsavedChanges = false;
    c.mode = "user";
    c.activeInterface = null;
    c.activeVlanId = null;
    syncDeviceDomFromNode(node);
    renderLinks();
    appendConsoleLine(node, "No startup-config found in NVRAM. Booted with default settings.");
    return;
  }

  node.name = start.hostname;
  if (TYPE_META[node.type].hasIp) {
    node.ip = start.ip || "";
    node.subnetMask = start.subnetMask || "";
  }
  if (node.type === "switch") {
    c.vlans = cloneVlansMap(start.vlans);
  }
  if (node.type === "router") {
    c.ospf = cloneOspfState(start.ospf);
    c.staticRoutes = cloneStaticRoutes(start.staticRoutes);
  }
  c.ifaceConfig = cloneInterfaceConfig(start.ifaceConfig);
  c.unsavedChanges = false;
  c.mode = "user";
  c.activeInterface = null;
  c.activeVlanId = null;
  syncDeviceDomFromNode(node);
  renderLinks();
  appendConsoleLine(node, "System configuration loaded from startup-config.");
}

function isSaveCommand(lower) {
  return [
    "copy running-config startup-config",
    "copy run start",
    "copy running startup",
    "copy run startup",
    "cop r s",
    "cop run start",
    "write memory",
    "write mem",
    "write m",
    "write",
    "wr m",
    "wr"
  ].includes(lower);
}

function isEraseStartupCommand(lower) {
  return [
    "write erase",
    "wr erase",
    "erase startup-config",
    "erase start",
    "er start"
  ].includes(lower);
}

function parseVlanNameArg(rawArg) {
  const trimmed = String(rawArg || "").trim();
  if (!trimmed) return "";
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function normalizeInterfaceName(rawQuery) {
  return String(rawQuery || "")
    .trim()
    .toLowerCase()
    .replace(/^gigabitethernet(?=\d)/, "gig")
    .replace(/^gi(?=\d)/, "gig")
    .replace(/^g(?=\d)/, "gig")
    .replace(/^fastethernet(?=\d)/, "fa")
    .replace(/^fa(?=\d)/, "fa")
    .replace(/^f(?=\d)/, "fa")
    .replace(/^ethernet(?=\d)/, "eth")
    .replace(/^e(?=\d)/, "eth")
    .replace(/^tunnel(?=\d)/, "tunnel")
    .replace(/^tu(?=\d)/, "tunnel");
}

function resolveRouterInterfaceTarget(node, rawIf) {
  const meta = TYPE_META[node.type];
  if (!meta) return null;
  const trimmed = String(rawIf || "").trim();
  if (!trimmed) return null;

  const existingAll = getAllRouterInterfaceNames(node);
  const norm = normalizeInterfaceName(trimmed);

  const exactExisting = existingAll.find(i => i.toLowerCase() === norm);
  if (exactExisting) {
    return { ifaceName: exactExisting, isSubinterface: exactExisting.includes("."), created: false };
  }

  const tunnelMatch = norm.match(/^tunnel(\d+)$/);
  if (tunnelMatch) {
    const tNum = Number(tunnelMatch[1]);
    if (!Number.isInteger(tNum) || tNum < 0 || tNum > 2147483647) {
      return null;
    }
    return {
      ifaceName: `Tunnel${tNum}`,
      tunnelId: tNum,
      isTunnel: true,
      isSubinterface: false,
      created: true
    };
  }

  const subMatch = norm.match(/^(gig\d+\/\d+|fa\d+\/\d+)\.(\d+)$/);
  if (subMatch) {
    const parentIf = subMatch[1];
    const subNum = Number(subMatch[2]);
    const validParent = meta.interfaces.find(i => i.toLowerCase() === parentIf);
    if (!validParent || !Number.isInteger(subNum) || subNum < 1 || subNum > 4094) {
      return null;
    }
    const subName = `${validParent}.${subNum}`;
    return {
      ifaceName: subName,
      parentIf: validParent,
      subId: subNum,
      isSubinterface: true,
      created: true
    };
  }

  return null;
}

function parseWildcardToPrefix(wildcardStr) {
  const wInt = ipv4ToInt(wildcardStr);
  if (wInt === null) return null;
  const maskInt = (~wInt) >>> 0;
  const maskStr = intToIpv4(maskInt);
  return maskToPrefix(maskStr);
}

function parseStaticRouteArgs(node, rawArgs) {
  const parts = String(rawArgs || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length < 3) return null;

  const netIp = parts[0];
  const maskStr = parts[1];
  const targetRaw = parts[2];
  const distRaw = parts[3];

  const netInfo = getNetworkInfo(netIp, maskStr);
  if (!netInfo) return null;

  let distance = 1;
  if (distRaw !== undefined) {
    if (!/^\d+$/.test(distRaw)) return null;
    distance = Number(distRaw);
    if (!Number.isInteger(distance) || distance < 1 || distance > 255) return null;
  }

  if (isValidIpv4(targetRaw)) {
    return {
      networkAddress: netInfo.networkAddress,
      networkInt: netInfo.netInt,
      mask: netInfo.mask,
      prefix: netInfo.prefix,
      cidr: netInfo.cidrNetwork,
      nextHop: targetRaw,
      exitInterface: null,
      target: targetRaw,
      distance
    };
  }

  const resolvedIf = resolveRouterInterfaceTarget(node, targetRaw);
  const ifaceName = resolvedIf
    ? resolvedIf.ifaceName
    : (TYPE_META[node.type]?.interfaces || []).find(i => i.toLowerCase() === normalizeInterfaceName(targetRaw));

  if (!ifaceName) return null;

  return {
    networkAddress: netInfo.networkAddress,
    networkInt: netInfo.netInt,
    mask: netInfo.mask,
    prefix: netInfo.prefix,
    cidr: netInfo.cidrNetwork,
    nextHop: null,
    exitInterface: ifaceName,
    target: ifaceName,
    distance
  };
}

function executePrivilegedExecCommand(node, lower, { fromDoPrefix = false } = {}) {
  const c = node.consoleState;
  if (!c) return false;

  if (lower === "?" || lower === "help") {
    appendConsoleLine(
      node,
      fromDoPrefix ? "Privileged EXEC commands available via 'do':" : "Available commands in privileged EXEC mode:"
    );
    if (!fromDoPrefix) {
      appendConsoleLine(node, "  configure terminal        Enter global configuration mode (conf t)");
      appendConsoleLine(node, "  disable                   Return to user mode (dis)");
    }
    appendConsoleLine(node, "  ping IP_ADDRESS           Send 5 ICMP echo requests to target IP");
    appendConsoleLine(node, "  copy run start            Save running-config to startup-config (also: wr)");
    appendConsoleLine(node, "  write erase               Erase startup-config (wr erase)");
    appendConsoleLine(node, "  show running-config       Display active running configuration (sh run)");
    appendConsoleLine(node, "  show startup-config       Display saved startup configuration (sh start)");
    appendConsoleLine(node, "  show interfaces [IFACE]   Display interface, tunnel & sub-interface status");
    if (node.type === "switch") {
      appendConsoleLine(node, "  show vlan brief           Display VLAN IDs, names, status & ports (sh vlan br)");
      appendConsoleLine(node, "  show interfaces switchport  Display switchport mode & VLANs (sh int sw)");
    } else {
      appendConsoleLine(node, "  show ip route             Display connected, static & OSPF routes");
      appendConsoleLine(node, "  show ip int brief         Display interface and sub-interface status & IPs (sh ip int br)");
      appendConsoleLine(node, "  show ip ospf              Display OSPF process ID, router-id & networks");
    }
    appendConsoleLine(node, "  reload                    Reload running-config from startup-config");
    return true;
  }

  if (lower === "ping" || lower.startsWith("ping ")) {
    const ipArg = lower === "ping" ? "" : lower.slice(5).trim();
    executePingCommand(node, ipArg);
    return true;
  }

  if (!fromDoPrefix && (lower === "dis" || lower === "disable")) {
    c.mode = "user";
    return true;
  }

  if (
    !fromDoPrefix &&
    (lower === "conf" || lower === "conf t" || lower === "config t" || lower === "configure" || lower === "configure terminal")
  ) {
    c.mode = "config";
    appendConsoleLine(node, "Enter configuration commands, one per line. End with CNTL/Z.");
    return true;
  }

  if (isSaveCommand(lower)) {
    saveRunningToStartup(node, fromDoPrefix ? `do ${lower}` : lower);
    return true;
  }

  if (isEraseStartupCommand(lower)) {
    c.startupConfig = null;
    c.unsavedChanges = true;
    appendConsoleLine(node, "Erasing the nvram filesystem will remove startup-config. [OK]");
    appendConsoleLine(node, "Erase of startup-config complete.");
    return true;
  }

  if (lower === "reload") {
    appendConsoleLine(node, "Reloading system...");
    restoreStartupToRunning(node);
    return true;
  }

  if (lower.startsWith("show ") || lower.startsWith("sh ")) {
    handleShowCommand(node, lower);
    return true;
  }

  return false;
}

function handleShowCommand(node, lower) {
  const c = node.consoleState;
  const meta = TYPE_META[node.type];

  if (lower.includes("run")) {
    const runningSnap = buildConfigSnapshot(node);
    appendConsoleLine(node, "Building configuration...");
    appendConsoleLine(node, `Current configuration (${c.unsavedChanges ? "unsaved changes" : "matches startup-config"}):`);
    formatConfigLines(node, runningSnap).forEach(line => appendConsoleLine(node, line));
    return;
  }

  if (lower.includes("start")) {
    if (!c.startupConfig) {
      appendConsoleLine(node, "%% startup-config is not present (erased or never saved)", "console-line-err");
      return;
    }
    appendConsoleLine(node, "Using NVRAM startup-config:");
    formatConfigLines(node, c.startupConfig).forEach(line => appendConsoleLine(node, line));
    return;
  }

  if (node.type === "router" && /^sh(ow)?\s+ip\s+route(\s+.*)?$/.test(lower)) {
    appendConsoleLine(node, "Codes: C - connected, S - static, O - OSPF");
    const activeSubs = typeof getRouterActiveSubnets === "function" ? getRouterActiveSubnets(node) : [];
    activeSubs.forEach(entry => {
      const code = /^tunnel\d+$/i.test(entry.ifaceName) ? "C (Tunnel)" : "C";
      appendConsoleLine(node, `  ${code}     ${entry.netInfo.cidrNetwork} is directly connected, ${entry.ifaceName}`);
    });
    (c.staticRoutes || []).forEach(rt => {
      const viaText = rt.nextHop ? `via ${rt.nextHop}` : `via ${rt.exitInterface}`;
      appendConsoleLine(node, `  S     ${rt.cidr} [${rt.distance}/0] ${viaText}`);
    });
    if (c.ospf?.enabled && typeof getOspfReachableSubnets === "function") {
      getOspfReachableSubnets(node).forEach(cidr => {
        const isConnected = activeSubs.some(e => e.netInfo.cidrNetwork === cidr);
        if (!isConnected) {
          appendConsoleLine(node, `  O     ${cidr} [110/2] via OSPF`);
        }
      });
    }
    return;
  }

  if (node.type === "router" && lower.includes("ospf")) {
    const ospf = c.ospf || createDefaultOspfState(node);
    if (!ospf.enabled) {
      appendConsoleLine(node, "% OSPF routing process not active.");
      return;
    }
    appendConsoleLine(node, `Routing Process "ospf ${ospf.processId}" with ID ${ospf.routerId || "0.0.0.0"}`);
    appendConsoleLine(node, `Advertised networks (${(ospf.networks || []).length}):`);
    (ospf.networks || []).forEach(net => {
      appendConsoleLine(node, `  ${net.cidr} wildcard ${net.wildcardMask} -> Area ${net.area}`);
    });
    return;
  }

  if (node.type === "switch" && lower.includes("vlan")) {
    const vlanMap = c.vlans || { 1: { id: 1, name: "default", status: "active" } };
    const sortedVlans = Object.values(vlanMap).sort((a, b) => a.id - b.id);
    const portsByVlan = new Map();
    sortedVlans.forEach(v => portsByVlan.set(v.id, []));

    meta.interfaces.forEach(iface => {
      const cfg = c.ifaceConfig[iface] || {};
      if (cfg.switchportMode === "trunk") return;
      const vid = Number.isInteger(cfg.accessVlan) ? cfg.accessVlan : 1;
      if (!portsByVlan.has(vid)) {
        portsByVlan.set(vid, []);
      }
      portsByVlan.get(vid).push(iface);
    });

    appendConsoleLine(node, "VLAN Name                             Status    Ports");
    appendConsoleLine(node, "---- -------------------------------- --------- -------------------------------");
    sortedVlans.forEach(v => {
      const portsStr = (portsByVlan.get(v.id) || []).join(", ");
      appendConsoleLine(
        node,
        `${String(v.id).padEnd(4)} ${String(v.name || `VLAN${v.id}`).padEnd(32)} ${(v.status || "active").padEnd(9)} ${portsStr}`
      );
    });
    return;
  }

  if (
    node.type === "switch" &&
    (lower.includes("switchport") || /^sh(ow)?\s+int(erfaces?)?\s+sw$/.test(lower))
  ) {
    appendConsoleLine(node, "Name       Admin Mode     Operational Mode  Access VLAN  Trunk VLANs");
    meta.interfaces.forEach(iface => {
      const cfg = c.ifaceConfig[iface] || {};
      const adminMode = cfg.switchportMode || "dynamic auto";
      const opMode = cfg.shutdown
        ? "down"
        : adminMode === "trunk"
          ? "trunk"
          : "static access";
      const vlanCol = String(cfg.accessVlan || 1);
      const trunkCol = cfg.trunkAllowedVlans || "1-4094";
      appendConsoleLine(
        node,
        `${iface.padEnd(10)} ${adminMode.padEnd(14)} ${opMode.padEnd(17)} ${vlanCol.padEnd(12)} ${trunkCol}`
      );
    });
    return;
  }

  if (lower.includes("ip") && lower.includes("int")) {
    appendConsoleLine(node, "Interface              IP-Address      Status          Protocol");
    const list = node.type === "router" ? getAllRouterInterfaceNames(node) : meta.interfaces;
    list.forEach(iface => {
      const cfg = c.ifaceConfig[iface] || {};
      const ipDisplay = node.type === "router" && cfg.ip ? cfg.ip : "unassigned";
      const parentDown = iface.includes(".") && Boolean(c.ifaceConfig[iface.split(".")[0]]?.shutdown);
      const isDown = Boolean(cfg.shutdown) || parentDown;
      const status = cfg.shutdown ? "administratively down" : (isDown ? "down" : "up");
      const proto = isDown ? "down" : "up";
      appendConsoleLine(node, `${iface.padEnd(22)} ${ipDisplay.padEnd(15)} ${status.padEnd(15)} ${proto}`);
    });
    return;
  }

  if (lower.startsWith("show int") || lower.startsWith("sh int")) {
    const rawFilter = lower.replace(/^sh(ow)?\s+int(erfaces?)?\s*/i, "").trim();
    const allIfaces = node.type === "router" ? getAllRouterInterfaceNames(node) : meta.interfaces;
    let list = allIfaces;
    if (rawFilter) {
      if (node.type === "router") {
        const target = resolveRouterInterfaceTarget(node, rawFilter);
        if (!target) {
          appendConsoleLine(node, `% Unknown or invalid interface '${rawFilter}'.`, "console-line-err");
          return;
        }
        list = [target.ifaceName];
      } else {
        const matched = allIfaces.find(i => i.toLowerCase() === normalizeInterfaceName(rawFilter));
        if (!matched) {
          appendConsoleLine(node, `% Unknown or invalid interface '${rawFilter}'.`, "console-line-err");
          return;
        }
        list = [matched];
      }
    }
    list.forEach(iface => {
      const cfg = c.ifaceConfig[iface] || {};
      const parentDown = iface.includes(".") && Boolean(c.ifaceConfig[iface.split(".")[0]]?.shutdown);
      const isDown = Boolean(cfg.shutdown) || parentDown;
      const status = cfg.shutdown ? "administratively down" : (isDown ? "down" : "up");
      const proto = isDown ? "down" : "up";
      appendConsoleLine(node, `${iface} is ${status}, line protocol is ${proto}`);
      if (cfg.description) {
        appendConsoleLine(node, `  Description: ${cfg.description}`);
      }
      if (/^tunnel\d+$/i.test(iface) && cfg.tunnel) {
        appendConsoleLine(
          node,
          `  Tunnel source ${cfg.tunnel.source || "unconfigured"}, destination ${cfg.tunnel.destination || "unconfigured"}, mode ${cfg.tunnel.mode || "gre ip"}`
        );
      }
    });
    return;
  }

  appendConsoleLine(node, "% Ambiguous or unsupported show command.", "console-line-err");
}

function executeIosCommand(node, rawInput) {
  const c = node.consoleState;
  if (!c) return;

  const prompt = getPromptString(node);
  const trimmed = rawInput.trim();
  appendConsoleLine(node, `${prompt} ${rawInput}`, "console-line-cmd");

  if (trimmed.length > 0) {
    c.history.push(trimmed);
    c.historyIndex = c.history.length;
  }

  if (!trimmed) {
    return;
  }

  const lower = trimmed.toLowerCase().replace(/\s+/g, " ");

  if (lower === "?" || lower === "help") {
    appendConsoleLine(node, "Available commands in current mode:");
    if (c.mode === "user") {
      appendConsoleLine(node, "  enable                    Turn on privileged commands (en)");
      appendConsoleLine(node, "  ping IP_ADDRESS           Send 5 ICMP echo requests to target IP");
      appendConsoleLine(node, "  show running-config       Display active running configuration (sh run)");
      appendConsoleLine(node, "  show startup-config       Display saved startup configuration (sh start)");
      appendConsoleLine(node, "  show interfaces [IFACE]   Display interface descriptions & status");
      if (node.type === "switch") {
        appendConsoleLine(node, "  show vlan brief           Display VLAN table (sh vlan br)");
        appendConsoleLine(node, "  show interfaces switchport  Display switchport mode & VLANs (sh int sw)");
      } else {
        appendConsoleLine(node, "  show ip route             Display routing table");
        appendConsoleLine(node, "  show ip int brief         Display interface status (sh ip int br)");
        appendConsoleLine(node, "  show ip ospf              Display OSPF state");
      }
      appendConsoleLine(node, "  exit                      Reset console session");
    } else if (c.mode === "exec") {
      executePrivilegedExecCommand(node, "?", { fromDoPrefix: false });
    } else if (c.mode === "config") {
      appendConsoleLine(node, "  hostname NAME             Set device hostname (host)");
      if (node.type === "router") {
        appendConsoleLine(node, "  ip route NET MASK NH_OR_IF [AD]  Add static IP route");
        appendConsoleLine(node, "  no ip route NET MASK [NH_OR_IF]   Remove static IP route");
        appendConsoleLine(node, "  router ospf PROCESS_ID    Enter OSPF routing mode (1-65535)");
        appendConsoleLine(node, "  no router ospf PROCESS_ID Remove OSPF routing process");
      }
      if (node.type === "switch") {
        appendConsoleLine(node, "  vlan ID                   Create/enter VLAN configuration mode (1-4094)");
        appendConsoleLine(node, "  no vlan ID                Delete VLAN (2-4094)");
      }
      appendConsoleLine(node, "  interface IFACE[.SUBID]|TunnelID  Enter interface, sub-interface, or GRE tunnel mode");
      appendConsoleLine(node, "  do EXEC_CMD               Run privileged EXEC command (e.g. do ping IP, do wr)");
      appendConsoleLine(node, "  exit                      Return to privileged mode");
      appendConsoleLine(node, "  end                       Return to privileged mode");
    } else if (c.mode === "ospf") {
      appendConsoleLine(node, "  network NET WILDCARD area AREA   Advertise matching subnet in OSPF area");
      appendConsoleLine(node, "  router-id IP_ADDRESS             Set OSPF router ID");
      appendConsoleLine(node, "  do EXEC_CMD                      Run privileged EXEC command");
      appendConsoleLine(node, "  exit                             Return to global config mode");
      appendConsoleLine(node, "  end                              Return to privileged mode");
    } else if (c.mode === "vlan") {
      appendConsoleLine(node, "  name VLAN_NAME            Set VLAN name (e.g. name SALES or name \"Guest WiFi\")");
      appendConsoleLine(node, "  no name                   Reset VLAN name to default VLANxxxx");
      appendConsoleLine(node, "  do EXEC_CMD               Run privileged EXEC command (e.g. do show vlan brief, do wr)");
      appendConsoleLine(node, "  exit                      Return to global config mode");
      appendConsoleLine(node, "  end                       Return to privileged mode");
    } else if (c.mode === "interface") {
      appendConsoleLine(node, "  description TEXT          Set interface or sub-interface description (des, desc)");
      appendConsoleLine(node, "  no description            Remove interface or sub-interface description (no des, no desc)");
      if (node.type === "router") {
        appendConsoleLine(node, "  encapsulation dot1q VLAN_ID  Tag sub-interface with 802.1Q VLAN ID (encap dot1q)");
        appendConsoleLine(node, "  no encapsulation dot1q     Remove 802.1Q VLAN tag from sub-interface (no encap dot1q)");
        appendConsoleLine(node, "  tunnel source IP_OR_IF       Set GRE tunnel source IP or interface");
        appendConsoleLine(node, "  tunnel destination IP        Set GRE tunnel destination IPv4 address");
        appendConsoleLine(node, "  tunnel mode gre ip           Set GRE tunnel encapsulation mode");
        appendConsoleLine(node, "  ip address IP[/CIDR] [MASK]  Set IPv4 address & subnet mask (ip add)");
        appendConsoleLine(node, "  no ip address                 Remove IPv4 address (no ip add)");
      } else if (node.type === "switch") {
        appendConsoleLine(node, "  switchport mode access              Set port to static access mode (sw mode access)");
        appendConsoleLine(node, "  switchport mode trunk               Set port to 802.1Q trunk mode (sw mode trunk)");
        appendConsoleLine(node, "  no switchport mode                  Reset switchport mode to dynamic auto (no sw mode)");
        appendConsoleLine(node, "  switchport access vlan VLAN_ID      Set VLAN when port is in access mode (sw access vlan)");
        appendConsoleLine(node, "  no switchport access vlan           Reset access port to VLAN 1 (no sw access vlan)");
        appendConsoleLine(node, "  switchport trunk allowed vlan LIST  Set allowed VLANs on trunk port (sw trunk allowed vlan)");
        appendConsoleLine(node, "  no switchport trunk allowed vlan    Allow all VLANs on trunk port (no sw trunk allowed vlan)");
      }
      appendConsoleLine(node, "  shutdown                  Disable interface (shut)");
      appendConsoleLine(node, "  no shutdown               Enable interface (no shut)");
      appendConsoleLine(node, "  do EXEC_CMD               Run privileged EXEC command (e.g. do ping IP, do wr)");
      appendConsoleLine(node, "  exit                      Return to global config mode");
      appendConsoleLine(node, "  end                       Return to privileged mode");
    }
    return;
  }

  if (lower === "do" || lower.startsWith("do ")) {
    if (c.mode !== "config" && c.mode !== "interface" && c.mode !== "vlan" && c.mode !== "ospf") {
      appendConsoleLine(node, "% 'do' is only valid inside configuration modes.", "console-line-err");
      return;
    }
    const innerCmd = lower === "do" ? "" : lower.slice(3).trim();
    if (!innerCmd) {
      appendConsoleLine(node, "% Incomplete command. Usage: do <exec-command> (e.g. do ping IP, do wr)", "console-line-err");
      return;
    }
    if (innerCmd === "exit" || innerCmd === "end" || innerCmd === "conf t" || innerCmd === "configure terminal") {
      appendConsoleLine(node, `% Command '${innerCmd}' is not valid with 'do'.`, "console-line-err");
      return;
    }
    const handled = executePrivilegedExecCommand(node, innerCmd, { fromDoPrefix: true });
    if (!handled) {
      appendConsoleLine(node, "% Invalid input detected at '^' marker.", "console-line-err");
    }
    return;
  }

  if (lower === "end") {
    if (c.mode === "config" || c.mode === "interface" || c.mode === "vlan" || c.mode === "ospf") {
      c.mode = "exec";
      c.activeInterface = null;
      c.activeVlanId = null;
    }
    return;
  }

  if (lower === "exit") {
    if (c.mode === "interface" || c.mode === "vlan" || c.mode === "ospf") {
      c.mode = "config";
      c.activeInterface = null;
      c.activeVlanId = null;
    } else if (c.mode === "config") {
      c.mode = "exec";
      appendConsoleLine(node, `%SYS-5-CONFIG_I: Configured from console by console`);
    } else if (c.mode === "exec") {
      c.mode = "user";
    } else if (c.mode === "user") {
      appendConsoleLine(node, "Console session reset to prompt.");
    }
    return;
  }

  if (c.mode === "user") {
    if (lower === "en" || lower === "enable") {
      c.mode = "exec";
      return;
    }
    if (lower === "ping" || lower.startsWith("ping ")) {
      const ipArg = lower === "ping" ? "" : lower.slice(5).trim();
      executePingCommand(node, ipArg);
      return;
    }
    if (lower.startsWith("show ") || lower.startsWith("sh ")) {
      handleShowCommand(node, lower);
      return;
    }
    if (isSaveCommand(lower) || isEraseStartupCommand(lower) || lower === "reload") {
      appendConsoleLine(node, "% Privileged mode required. Enter 'enable' first.", "console-line-err");
      return;
    }
    appendConsoleLine(node, "% Invalid input detected at '^' marker.", "console-line-err");
    return;
  }

  if (c.mode === "exec") {
    const handled = executePrivilegedExecCommand(node, lower, { fromDoPrefix: false });
    if (!handled) {
      appendConsoleLine(node, "% Invalid input detected at '^' marker.", "console-line-err");
    }
    return;
  }

  if (c.mode === "ospf") {
    if (!c.ospf) c.ospf = createDefaultOspfState(node);

    if (lower.startsWith("router-id ")) {
      const rid = trimmed.slice(10).trim();
      if (!isValidIpv4(rid)) {
        appendConsoleLine(node, "% Invalid OSPF router-id IPv4 address.", "console-line-err");
        return;
      }
      c.ospf.routerId = rid;
      markRunningConfigModified(node);
      return;
    }

    if (lower.startsWith("network ")) {
      const match = trimmed.slice(8).trim().match(/^(\S+)\s+(\S+)\s+area\s+(\S+)$/i);
      if (!match) {
        appendConsoleLine(
          node,
          "% Usage: network <network-ip> <wildcard-mask> area <area-id>",
          "console-line-err"
        );
        return;
      }
      const netIp = match[1].trim();
      const wildcard = match[2].trim();
      const areaRaw = match[3].trim();
      const prefix = parseWildcardToPrefix(wildcard);
      const netInt = ipv4ToInt(netIp);

      if (netInt === null || prefix === null || !/^\d+$/.test(areaRaw)) {
        appendConsoleLine(node, "% Invalid network, wildcard mask, or area ID.", "console-line-err");
        return;
      }

      const maskInt = prefixToMaskInt(prefix);
      const alignedNetInt = (netInt & maskInt) >>> 0;
      const networkAddress = intToIpv4(alignedNetInt);
      const area = Number(areaRaw);
      const cidr = `${networkAddress}/${prefix}`;

      const exists = (c.ospf.networks || []).some(
        n => n.networkInt === alignedNetInt && n.prefix === prefix && n.area === area
      );
      if (!exists) {
        c.ospf.networks.push({
          networkInt: alignedNetInt,
          prefix,
          networkAddress,
          wildcardMask: wildcard,
          cidr,
          area
        });
        markRunningConfigModified(node);
      }
      return;
    }

    appendConsoleLine(node, "% Invalid OSPF subcommand at '^' marker.", "console-line-err");
    return;
  }

  if (c.mode === "vlan") {
    if (lower === "name" || lower.startsWith("name ")) {
      const rawNameArg = lower === "name" ? "" : trimmed.slice(5);
      const vlanName = parseVlanNameArg(rawNameArg);
      if (!vlanName) {
        appendConsoleLine(node, "% Incomplete command. Usage: name <vlan-name>", "console-line-err");
        return;
      }
      if (c.activeVlanId === 1) {
        appendConsoleLine(node, "% Default VLAN 1 name cannot be modified.", "console-line-err");
        return;
      }
      ensureVlanEntry(node, c.activeVlanId, vlanName);
      markRunningConfigModified(node);
      appendConsoleLine(node, `VLAN ${c.activeVlanId} name set to '${vlanName}'.`);
      return;
    }

    if (lower === "no name" || lower.startsWith("no name ")) {
      if (c.activeVlanId === 1) {
        appendConsoleLine(node, "% Default VLAN 1 name cannot be modified.", "console-line-err");
        return;
      }
      const defaultName = `VLAN${String(c.activeVlanId).padStart(4, "0")}`;
      ensureVlanEntry(node, c.activeVlanId, defaultName);
      markRunningConfigModified(node);
      appendConsoleLine(node, `VLAN ${c.activeVlanId} name reset to '${defaultName}'.`);
      return;
    }

    appendConsoleLine(node, "% Invalid VLAN subcommand at '^' marker.", "console-line-err");
    return;
  }

  if (c.mode === "config") {
    if (lower.startsWith("host ") || lower.startsWith("hostname ")) {
      const nextName = trimmed.replace(/^host(name)?\s+/i, "").trim();
      if (!nextName) {
        appendConsoleLine(node, "% Incomplete command.", "console-line-err");
        return;
      }
      node.name = nextName;
      markRunningConfigModified(node);
      syncDeviceDomFromNode(node);
      return;
    }

    if (node.type === "router" && (lower.startsWith("ip route ") || lower === "ip route")) {
      const rawRouteArgs = lower === "ip route" ? "" : trimmed.slice(9).trim();
      const parsedRoute = parseStaticRouteArgs(node, rawRouteArgs);
      if (!parsedRoute) {
        appendConsoleLine(
          node,
          "% Usage: ip route <prefix> <mask> <next-hop-ip | interface> [distance]",
          "console-line-err"
        );
        return;
      }
      if (!Array.isArray(c.staticRoutes)) c.staticRoutes = [];
      c.staticRoutes = c.staticRoutes.filter(
        r => !(r.networkInt === parsedRoute.networkInt && r.prefix === parsedRoute.prefix && r.target === parsedRoute.target)
      );
      c.staticRoutes.push(parsedRoute);
      markRunningConfigModified(node);
      return;
    }

    if (node.type === "router" && (lower.startsWith("no ip route ") || lower === "no ip route")) {
      const rawRemArgs = lower === "no ip route" ? "" : trimmed.slice(12).trim();
      const remParts = rawRemArgs.split(/\s+/).filter(Boolean);
      if (remParts.length < 2) {
        appendConsoleLine(
          node,
          "% Usage: no ip route <prefix> <mask> [next-hop-ip | interface]",
          "console-line-err"
        );
        return;
      }
      const remNet = getNetworkInfo(remParts[0], remParts[1]);
      if (!remNet) {
        appendConsoleLine(node, "% Invalid IPv4 network or subnet mask.", "console-line-err");
        return;
      }
      const targetFilter = remParts[2] || null;
      const beforeCount = (c.staticRoutes || []).length;
      c.staticRoutes = (c.staticRoutes || []).filter(r => {
        const samePrefix = r.networkInt === remNet.netInt && r.prefix === remNet.prefix;
        if (!samePrefix) return true;
        if (!targetFilter) return false;
        const normFilter = normalizeInterfaceName(targetFilter);
        return r.target.toLowerCase() !== targetFilter.toLowerCase() && r.target.toLowerCase() !== normFilter;
      });
      if (c.staticRoutes.length < beforeCount) {
        markRunningConfigModified(node);
      } else {
        appendConsoleLine(node, "% Matching static route not found.", "console-line-err");
      }
      return;
    }

    if (node.type === "router" && (lower === "router ospf" || lower.startsWith("router ospf "))) {
      const pidRaw = lower === "router ospf" ? "" : trimmed.slice(12).trim();
      const pid = Number(pidRaw);
      if (!/^\d+$/.test(pidRaw) || !Number.isInteger(pid) || pid < 1 || pid > 65535) {
        appendConsoleLine(node, "% Invalid OSPF process ID. Enter an integer between 1 and 65535.", "console-line-err");
        return;
      }
      if (!c.ospf) c.ospf = createDefaultOspfState(node);
      if (!c.ospf.enabled) {
        c.ospf.enabled = true;
        c.ospf.processId = pid;
        if (!c.ospf.routerId && isValidIpv4(node.ip)) {
          c.ospf.routerId = node.ip;
        }
        markRunningConfigModified(node);
      } else if (c.ospf.processId !== pid) {
        c.ospf.processId = pid;
        markRunningConfigModified(node);
      }
      c.mode = "ospf";
      return;
    }

    if (node.type === "router" && (lower === "no router ospf" || lower.startsWith("no router ospf "))) {
      if (c.ospf?.enabled) {
        c.ospf = createDefaultOspfState(node);
        markRunningConfigModified(node);
        appendConsoleLine(node, "OSPF routing process removed.");
      }
      return;
    }

    if (node.type === "switch" && (lower === "vlan" || lower.startsWith("vlan "))) {
      const arg = lower === "vlan" ? "" : trimmed.slice(5).trim();
      const vlanId = parseVlanId(arg);
      if (!vlanId) {
        appendConsoleLine(node, "% Invalid VLAN ID. Enter an integer between 1 and 4094.", "console-line-err");
        return;
      }
      const existed = Boolean(c.vlans?.[vlanId]);
      ensureVlanEntry(node, vlanId);
      c.mode = "vlan";
      c.activeVlanId = vlanId;
      if (!existed) {
        markRunningConfigModified(node);
      }
      return;
    }

    if (node.type === "switch" && (lower === "no vlan" || lower.startsWith("no vlan "))) {
      const arg = lower === "no vlan" ? "" : trimmed.slice(8).trim();
      const vlanId = parseVlanId(arg);
      if (!vlanId) {
        appendConsoleLine(node, "% Invalid VLAN ID. Enter an integer between 1 and 4094.", "console-line-err");
        return;
      }
      if (vlanId === 1) {
        appendConsoleLine(node, "% Default VLAN 1 may not be deleted.", "console-line-err");
        return;
      }
      if (c.vlans?.[vlanId]) {
        delete c.vlans[vlanId];
        markRunningConfigModified(node);
      } else {
        appendConsoleLine(node, `% VLAN ${vlanId} does not exist.`, "console-line-err");
      }
      return;
    }

    if (lower.startsWith("int ") || lower.startsWith("interface ")) {
      const rawIf = trimmed.replace(/^int(erface)?\s+/i, "").trim();
      if (node.type === "router") {
        const target = resolveRouterInterfaceTarget(node, rawIf);
        if (!target) {
          appendConsoleLine(node, `% Unknown or invalid interface/sub-interface '${rawIf}'.`, "console-line-err");
          return;
        }
        if (!c.ifaceConfig[target.ifaceName]) {
          c.ifaceConfig[target.ifaceName] = {
            ip: null,
            mask: null,
            dot1qVlan: null,
            description: "",
            shutdown: true,
            tunnel: target.isTunnel ? { source: null, destination: null, mode: "gre ip" } : undefined
          };
          markRunningConfigModified(node);
          renderInspector();
        }
        c.mode = "interface";
        c.activeInterface = target.ifaceName;
        return;
      }

      const matched = TYPE_META[node.type].interfaces.find(
        i => i.toLowerCase() === normalizeInterfaceName(rawIf)
      );
      if (!matched) {
        appendConsoleLine(node, `% Unknown or unsupported interface '${rawIf}'.`, "console-line-err");
        return;
      }
      c.mode = "interface";
      c.activeInterface = matched;
      return;
    }

    appendConsoleLine(node, "% Invalid input detected at '^' marker.", "console-line-err");
    return;
  }

  if (c.mode === "interface") {
    const ifName = c.activeInterface;
    const defaultShutdown = node.type === "router";
    const isTunnelIf = /^tunnel\d+$/i.test(ifName);
    const ifState = c.ifaceConfig[ifName] || {
      ip: null,
      mask: null,
      dot1qVlan: null,
      description: "",
      shutdown: defaultShutdown,
      tunnel: isTunnelIf ? { source: null, destination: null, mode: "gre ip" } : undefined,
      switchportMode: node.type === "switch" ? "dynamic auto" : null,
      accessVlan: node.type === "switch" ? 1 : null,
      trunkAllowedVlans: node.type === "switch" ? "1-4094" : null
    };
    if (isTunnelIf && !ifState.tunnel) {
      ifState.tunnel = { source: null, destination: null, mode: "gre ip" };
    }
    c.ifaceConfig[ifName] = ifState;

    if (
      lower === "des" ||
      lower === "desc" ||
      lower === "description" ||
      lower.startsWith("des ") ||
      lower.startsWith("desc ") ||
      lower.startsWith("description ")
    ) {
      const descText = trimmed.replace(/^(des(c(ription)?)?)\s*/i, "").trim();
      if (!descText) {
        appendConsoleLine(node, "% Incomplete command. Usage: description <text>", "console-line-err");
        return;
      }
      ifState.description = descText;
      markRunningConfigModified(node);
      return;
    }

    if (
      lower === "no des" ||
      lower === "no desc" ||
      lower === "no description" ||
      lower.startsWith("no des ") ||
      lower.startsWith("no desc ") ||
      lower.startsWith("no description ")
    ) {
      ifState.description = "";
      markRunningConfigModified(node);
      return;
    }

    if (lower === "shut" || lower === "shutdown") {
      ifState.shutdown = true;
      markRunningConfigModified(node);
      renderLinks();
      appendConsoleLine(node, `%LINK-5-CHANGED: Interface ${ifName}, changed state to administratively down`);
      return;
    }

    if (lower === "no shut" || lower === "no shutdown") {
      ifState.shutdown = false;
      markRunningConfigModified(node);
      renderLinks();
      appendConsoleLine(node, `%LINK-3-UPDOWN: Interface ${ifName}, changed state to up`);
      return;
    }

    if (node.type === "router" && lower.startsWith("tunnel source ")) {
      if (!isTunnelIf) {
        appendConsoleLine(node, "% Tunnel commands are only valid on Tunnel interfaces.", "console-line-err");
        return;
      }
      const srcVal = trimmed.slice(14).trim();
      if (!srcVal) {
        appendConsoleLine(node, "% Incomplete command. Usage: tunnel source <ip-or-interface>", "console-line-err");
        return;
      }
      const resolvedSrcIf = resolveRouterInterfaceTarget(node, srcVal);
      ifState.tunnel.source = resolvedSrcIf ? resolvedSrcIf.ifaceName : srcVal;
      markRunningConfigModified(node);
      renderLinks();
      return;
    }

    if (node.type === "router" && lower === "no tunnel source") {
      if (!isTunnelIf) {
        appendConsoleLine(node, "% Tunnel commands are only valid on Tunnel interfaces.", "console-line-err");
        return;
      }
      ifState.tunnel.source = null;
      markRunningConfigModified(node);
      renderLinks();
      return;
    }

    if (node.type === "router" && lower.startsWith("tunnel destination ")) {
      if (!isTunnelIf) {
        appendConsoleLine(node, "% Tunnel commands are only valid on Tunnel interfaces.", "console-line-err");
        return;
      }
      const dstVal = trimmed.slice(19).trim();
      if (!isValidIpv4(dstVal)) {
        appendConsoleLine(node, "% Invalid tunnel destination IPv4 address.", "console-line-err");
        return;
      }
      ifState.tunnel.destination = dstVal;
      markRunningConfigModified(node);
      renderLinks();
      return;
    }

    if (node.type === "router" && lower === "no tunnel destination") {
      if (!isTunnelIf) {
        appendConsoleLine(node, "% Tunnel commands are only valid on Tunnel interfaces.", "console-line-err");
        return;
      }
      ifState.tunnel.destination = null;
      markRunningConfigModified(node);
      renderLinks();
      return;
    }

    if (node.type === "router" && lower.startsWith("tunnel mode ")) {
      if (!isTunnelIf) {
        appendConsoleLine(node, "% Tunnel commands are only valid on Tunnel interfaces.", "console-line-err");
        return;
      }
      const modeVal = lower.slice(12).trim();
      if (modeVal !== "gre ip" && modeVal !== "gre") {
        appendConsoleLine(node, "% Unsupported tunnel mode. Use: tunnel mode gre ip", "console-line-err");
        return;
      }
      ifState.tunnel.mode = "gre ip";
      markRunningConfigModified(node);
      renderLinks();
      return;
    }

    if (node.type === "router" && lower === "no tunnel mode") {
      if (!isTunnelIf) {
        appendConsoleLine(node, "% Tunnel commands are only valid on Tunnel interfaces.", "console-line-err");
        return;
      }
      ifState.tunnel.mode = "gre ip";
      markRunningConfigModified(node);
      renderLinks();
      return;
    }

    if (
      node.type === "router" &&
      (lower.startsWith("encapsulation dot1q ") || lower.startsWith("encap dot1q "))
    ) {
      if (!ifName.includes(".")) {
        appendConsoleLine(node, "% Encapsulation dot1q is only supported on sub-interfaces.", "console-line-err");
        return;
      }
      const vlanArg = lower.replace(/^encap(sulation)?\s+dot1q\s+/, "").trim();
      const vlanId = parseVlanId(vlanArg);
      if (!vlanId) {
        appendConsoleLine(node, "% Invalid dot1q VLAN ID. Enter 1-4094.", "console-line-err");
        return;
      }
      ifState.dot1qVlan = vlanId;
      markRunningConfigModified(node);
      return;
    }

    if (
      node.type === "router" &&
      (lower === "no encapsulation dot1q" ||
        lower.startsWith("no encapsulation dot1q ") ||
        lower === "no encap dot1q" ||
        lower.startsWith("no encap dot1q "))
    ) {
      if (!ifName.includes(".")) {
        appendConsoleLine(node, "% Encapsulation dot1q is only supported on sub-interfaces.", "console-line-err");
        return;
      }
      ifState.dot1qVlan = null;
      markRunningConfigModified(node);
      return;
    }

    if (
      lower.startsWith("switchport ") ||
      lower.startsWith("sw ") ||
      lower === "no switchport mode" ||
      lower === "no sw mode" ||
      lower === "no switchport access vlan" ||
      lower === "no sw access vlan" ||
      lower === "no switchport trunk allowed vlan" ||
      lower === "no sw trunk allowed vlan"
    ) {
      if (node.type !== "switch") {
        appendConsoleLine(node, "% Switchport commands are only valid on Layer 2 switch interfaces.", "console-line-err");
        return;
      }

      if (lower === "no switchport mode" || lower === "no sw mode") {
        ifState.switchportMode = "dynamic auto";
        markRunningConfigModified(node);
        return;
      }

      if (lower === "no switchport access vlan" || lower === "no sw access vlan") {
        ifState.accessVlan = 1;
        markRunningConfigModified(node);
        renderInspector();
        return;
      }

      if (lower === "no switchport trunk allowed vlan" || lower === "no sw trunk allowed vlan") {
        ifState.trunkAllowedVlans = "1-4094";
        markRunningConfigModified(node);
        return;
      }

      const normalizedSw = lower.replace(/^sw\b/, "switchport");

      if (normalizedSw === "switchport mode access") {
        ifState.switchportMode = "access";
        if (!ifState.accessVlan) ifState.accessVlan = 1;
        ensureVlanEntry(node, ifState.accessVlan);
        markRunningConfigModified(node);
        return;
      }

      if (normalizedSw === "switchport mode trunk") {
        ifState.switchportMode = "trunk";
        if (!ifState.trunkAllowedVlans) ifState.trunkAllowedVlans = "1-4094";
        markRunningConfigModified(node);
        return;
      }

      if (normalizedSw.startsWith("switchport mode")) {
        appendConsoleLine(
          node,
          "% Invalid switchport mode. Use: switchport mode {access | trunk}",
          "console-line-err"
        );
        return;
      }

      if (normalizedSw.startsWith("switchport access vlan ")) {
        const vlanArg = normalizedSw.slice("switchport access vlan ".length).trim();
        const vlanId = parseVlanId(vlanArg);
        if (!vlanId) {
          appendConsoleLine(node, "% Invalid VLAN ID. Enter an integer between 1 and 4094.", "console-line-err");
          return;
        }
        ifState.accessVlan = vlanId;
        ensureVlanEntry(node, vlanId);
        markRunningConfigModified(node);
        renderInspector();
        return;
      }

      if (normalizedSw.startsWith("switchport trunk allowed vlan ")) {
        const listArg = normalizedSw.slice("switchport trunk allowed vlan ".length).trim();
        if (!listArg) {
          appendConsoleLine(node, "% Incomplete command. Specify VLAN IDs, range, 'all', or 'none'.", "console-line-err");
          return;
        }
        ifState.trunkAllowedVlans = listArg;
        markRunningConfigModified(node);
        return;
      }

      appendConsoleLine(node, "% Invalid switchport subcommand at '^' marker.", "console-line-err");
      return;
    }

    if (node.type === "router" && (lower.startsWith("ip address ") || lower.startsWith("ip add "))) {
      if (ifName.includes(".") && !ifState.dot1qVlan) {
        appendConsoleLine(
          node,
          "% Configuring IP routing on a LAN subinterface is only allowed if that subinterface is already configured as part of an IEEE 802.1Q vLAN.",
          "console-line-err"
        );
        return;
      }
      const rawArgs = trimmed.replace(/^ip\s+add(ress)?\s+/i, "").trim();
      const parts = rawArgs ? rawArgs.split(/\s+/) : [];
      if (parts.length < 1) {
        appendConsoleLine(node, "% Incomplete command. Usage: ip address IP[/CIDR] [MASK]", "console-line-err");
        return;
      }
      const parsed = parseIpv4WithCidr(parts[0], parts[1] || node.subnetMask || "");
      const mask = parts[1] && isValidSubnetMask(parts[1]) ? parts[1] : (parsed.validPrefix ? parsed.mask : "");
      if (!isValidIpv4(parsed.ip) || !isValidSubnetMask(mask)) {
        appendConsoleLine(node, "% Invalid IPv4 address or subnet mask.", "console-line-err");
        return;
      }
      ifState.ip = parsed.ip;
      ifState.mask = mask;
      if (!ifName.includes(".") && !isTunnelIf) {
        node.ip = parsed.ip;
        node.subnetMask = mask;
      }
      markRunningConfigModified(node);
      syncDeviceDomFromNode(node);
      return;
    }

    if (node.type === "router" && (lower === "no ip address" || lower === "no ip add")) {
      ifState.ip = null;
      ifState.mask = null;
      if (!ifName.includes(".") && !isTunnelIf) {
        node.ip = "";
        node.subnetMask = "";
      }
      markRunningConfigModified(node);
      syncDeviceDomFromNode(node);
      return;
    }

    if (node.type === "switch" && (lower.startsWith("ip address") || lower.startsWith("ip add"))) {
      appendConsoleLine(node, "% IP routing/interface IP not enabled on basic switch.", "console-line-err");
      return;
    }

    appendConsoleLine(node, "% Invalid input detected at '^' marker.", "console-line-err");
  }
}