function buildSwitchRunningSummary(node) {
  const c = node.consoleState;
  const lines = [`hostname ${node.name}`];
  if (c) {
    Object.values(c.vlans || {})
      .sort((a, b) => a.id - b.id)
      .forEach(v => {
        if (v.id !== 1) {
          lines.push(`vlan ${v.id} (${v.name})`);
        }
      });
    TYPE_META.switch.interfaces.forEach(iface => {
      const cfg = c.ifaceConfig[iface];
      if (!cfg) return;
      if (cfg.switchportMode === "access" || cfg.switchportMode === "trunk") {
        lines.push(`interface ${iface}`);
        lines.push(` switchport mode ${cfg.switchportMode}`);
        if (cfg.switchportMode === "access" && cfg.accessVlan && cfg.accessVlan !== 1) {
          lines.push(` switchport access vlan ${cfg.accessVlan}`);
        }
      }
    });
  }
  return lines.join("\n");
}

function buildIpDeviceSummary(node, ipDisplay, maskDisplay) {
  const lines = [`hostname ${node.name}`];
  if (ipDisplay && maskDisplay) {
    lines.push(`ip address ${ipDisplay} ${maskDisplay}`);
  }
  if (node.type === "router" && node.consoleState?.ifaceConfig) {
    getAllRouterInterfaceNames(node).forEach(iface => {
      const cfg = node.consoleState.ifaceConfig[iface];
      if (!cfg) return;
      if (iface.includes(".") || /^tunnel\d+$/i.test(iface) || cfg.ip || !cfg.shutdown) {
        lines.push(`interface ${iface}`);
        if (cfg.dot1qVlan) lines.push(` encapsulation dot1q ${cfg.dot1qVlan}`);
        if (cfg.ip && cfg.mask) lines.push(` ip address ${cfg.ip} ${cfg.mask}`);
        if (/^tunnel\d+$/i.test(iface) && cfg.tunnel) {
          if (cfg.tunnel.source) lines.push(` tunnel source ${cfg.tunnel.source}`);
          if (cfg.tunnel.destination) lines.push(` tunnel destination ${cfg.tunnel.destination}`);
          if (cfg.tunnel.mode) lines.push(` tunnel mode ${cfg.tunnel.mode}`);
        }
        lines.push(cfg.shutdown ? " shutdown" : " no shutdown");
      }
    });
    (node.consoleState.staticRoutes || []).forEach(rt => {
      const adSuffix = rt.distance && rt.distance !== 1 ? ` ${rt.distance}` : "";
      lines.push(`ip route ${rt.networkAddress} ${rt.mask} ${rt.target}${adSuffix}`);
    });
  }
  return lines.join("\n");
}

function refreshConfigSummaryInInspector(node) {
  const cliEl = dom.inspectorContent?.querySelector(".cli-preview");
  if (!cliEl) return;
  const meta = TYPE_META[node.type];
  const currentMask = node.subnetMask || "";
  const parsedIp = parseIpv4WithCidr(node.ip || "", currentMask);
  cliEl.textContent = meta.hasIp
    ? buildIpDeviceSummary(node, parsedIp.ip || node.ip || "", currentMask)
    : buildSwitchRunningSummary(node);
}

function applyIpInputChange(node, rawVal) {
  const trimmed = String(rawVal || "").trim();
  const slashIdx = trimmed.indexOf("/");

  if (!trimmed) {
    node.ip = "";
  } else if (slashIdx === -1) {
    node.ip = trimmed;
  } else {
    const ipPart = trimmed.slice(0, slashIdx).trim();
    const prefixPart = trimmed.slice(slashIdx + 1).trim();
    node.ip = ipPart;
    if (/^\d{1,2}$/.test(prefixPart) && isValidPrefix(Number(prefixPart))) {
      const prefixNum = Number(prefixPart);
      if (prefixPart.length === 2 || prefixNum > 3) {
        const computedMask = prefixToMask(prefixNum);
        if (computedMask) {
          node.subnetMask = computedMask;
          const maskEl = document.getElementById("inpMask");
          if (maskEl && document.activeElement !== maskEl) {
            maskEl.value = computedMask;
          }
        }
      }
    }
  }

  if (node.type === "router" && node.consoleState?.ifaceConfig?.["Gig0/0"]) {
    node.consoleState.ifaceConfig["Gig0/0"].ip = node.ip || null;
    if (node.subnetMask) {
      node.consoleState.ifaceConfig["Gig0/0"].mask = node.subnetMask;
    }
  }

  markRunningConfigModified(node);
  syncDeviceDomFromNode(node);
  refreshConfigSummaryInInspector(node);
}

function applyMaskInputChange(node, rawMask) {
  const maskVal = String(rawMask || "").trim();
  node.subnetMask = maskVal;

  if (isValidSubnetMask(maskVal)) {
    const prefix = maskToPrefix(maskVal);
    const ipEl = document.getElementById("inpIp");
    const cleanIp = String(node.ip || "").split("/")[0].trim();
    if (ipEl && document.activeElement !== ipEl && isValidIpv4(cleanIp) && prefix !== null) {
      ipEl.value = `${cleanIp}/${prefix}`;
    }
    if (node.type === "router" && node.consoleState?.ifaceConfig?.["Gig0/0"]) {
      node.consoleState.ifaceConfig["Gig0/0"].mask = maskVal;
    }
  }

  markRunningConfigModified(node);
  syncDeviceDomFromNode(node);
  refreshConfigSummaryInInspector(node);
}

function renderInspector() {
  const node = state.nodes.find(n => n.id === state.selectedId);
  if (!node) {
    dom.inspectorContent.className = "inspector-empty";
    dom.inspectorContent.textContent =
      "Select a Router, Basic Switch, or User Endpoint on the canvas to view and edit its configuration.";
    return;
  }

  const meta = TYPE_META[node.type];
  const connectedCount = state.links.filter(l => l.from === node.id || l.to === node.id).length;
  const bindings = getNodeInterfaceBindings(node.id);

  const linkByLocalIf = new Map();
  state.links.forEach(l => {
    if (l.from === node.id && l.fromIf) linkByLocalIf.set(l.fromIf, l.id);
    if (l.to === node.id && l.toIf) linkByLocalIf.set(l.toIf, l.id);
  });


  if (!meta.hasConsole) {
    state.inspectorTab = "config";
  }

  const tabsHtml = meta.hasConsole
    ? `<div class="inspector-tabs">
        <button class="btn inspector-tab ${state.inspectorTab === "config" ? "active" : ""}" id="tabConfigBtn" type="button">Config</button>
        <button class="btn inspector-tab ${state.inspectorTab === "console" ? "active" : ""}" id="tabConsoleBtn" type="button">Console</button>
      </div>`
    : "";

  let bodyHtml = "";

  if (state.inspectorTab === "console" && meta.hasConsole) {
    const isPopped = state.poppedOutConsoleNodeId === node.id;
    bodyHtml = `
      <div class="console-toolbar">
        ${getSyncBadgeMarkup(node)}
        <button class="btn icon-btn" id="popOutConsoleBtn" type="button" title="Open console in a movable dialog">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M15 3h6v6" />
            <path d="M10 14L21 3" />
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
          </svg>
          <span>${isPopped ? "Focused" : "Pop Out"}</span>
        </button>
      </div>
      ${isPopped
        ? `<div class="inspector-empty">Console is popped out in a movable dialog on the canvas.</div>`
        : buildConsoleMarkup(node, "insp")}
    `;
  } else {
    const currentMask = node.subnetMask || "";
    const parsedIp = parseIpv4WithCidr(node.ip || "", currentMask);
    const ipInputDisplay = String(node.ip || "").includes("/")
      ? (node.ip || "")
      : (parsedIp.valid && isValidSubnetMask(currentMask) ? `${parsedIp.ip}/${parsedIp.prefix}` : (node.ip || ""));
    const netInfo = isValidSubnetMask(currentMask) ? getNetworkInfo(node.ip || "", currentMask) : null;

    const ipFieldHtml = meta.hasIp
      ? `<div class="field field-spaced">
          <label for="inpIp">IPv4 Address (CIDR supported, e.g. 192.168.1.10/24)</label>
          <input id="inpIp" type="text" placeholder="Unconfigured" value="${escapeAttr(ipInputDisplay)}" />
        </div>
        <div class="field field-spaced-lg">
          <label for="inpMask">Subnet Mask</label>
          <input id="inpMask" type="text" placeholder="Unconfigured" value="${escapeAttr(currentMask)}" />
          ${netInfo ? `<div class="console-hint">Network: <code>${escapeHtml(netInfo.cidrNetwork)}</code> (mask ${escapeHtml(netInfo.mask)})</div>` : `<div class="console-hint">Enter a valid IPv4 address and subnet mask (or /prefix).</div>`}
        </div>`
      : "";

    const cliText = meta.hasIp
      ? escapeHtml(buildIpDeviceSummary(node, parsedIp.ip || node.ip || "", currentMask))
      : escapeHtml(buildSwitchRunningSummary(node));

    const displayInterfaces = node.type === "router"
      ? getAllRouterInterfaceNames(node)
      : meta.interfaces;

    const ifaceRowsHtml = displayInterfaces
      .map(iface => {
        const down = isInterfaceDown(node, iface);
        const peerText = bindings.get(iface);
        const isTunnelIf = /^tunnel\d+$/i.test(iface);
        let statusHtml;
        if (down) {
          statusHtml = `<span class="iface-admin-down">admin down</span>`;
        } else if (peerText) {
          statusHtml = `<span class="iface-peer">${escapeHtml(peerText)}</span>`;
        } else if (isTunnelIf) {
          const tDst = node.consoleState?.ifaceConfig?.[iface]?.tunnel?.destination;
          statusHtml = `<span class="iface-peer">${escapeHtml(tDst ? `GRE -> ${tDst}` : "GRE tunnel")}</span>`;
        } else {
          statusHtml = `<span class="iface-free">available</span>`;
        }

        let modeTagHtml = "";
        const ifCfg = node.consoleState?.ifaceConfig?.[iface];
        if (node.type === "switch" && ifCfg) {
          if (ifCfg.switchportMode === "trunk") {
            modeTagHtml = `<span class="iface-mode-badge trunk">trunk</span>`;
          } else if (ifCfg.switchportMode === "access") {
            modeTagHtml = `<span class="iface-mode-badge">access v${escapeHtml(String(ifCfg.accessVlan || 1))}</span>`;
          }
        } else if (node.type === "router" && ifCfg?.dot1qVlan) {
          modeTagHtml = `<span class="iface-mode-badge">dot1q v${escapeHtml(String(ifCfg.dot1qVlan))}</span>`;
        } else if (node.type === "router" && isTunnelIf) {
          modeTagHtml = `<span class="iface-mode-badge">gre</span>`;
        }

        const activeLinkId = linkByLocalIf.get(iface);
        const removeBtnHtml = activeLinkId
          ? `<button type="button" class="btn danger icon-btn iface-unlink-btn" data-remove-link-id="${escapeAttr(activeLinkId)}" title="Remove link on ${escapeAttr(iface)}" style="padding: 1px 6px; font-size: 11px; margin-left: 6px;">Unlink</button>`
          : "";


        return `<div class="iface-row"><span>${escapeHtml(iface)}</span><span class="iface-meta">${modeTagHtml}${statusHtml}${removeBtnHtml}</span></div>`;
      })
      .join("");

    bodyHtml = `
      <div class="field field-spaced">
        <label for="inpName">Hostname / Label</label>
        <input id="inpName" type="text" value="${escapeAttr(node.name)}" />
      </div>

      ${ipFieldHtml}

      <div class="section-title config-label">Interfaces</div>
      <div class="interfaces-list">${ifaceRowsHtml}</div>

      <div class="section-title config-label">Config Summary</div>
      <div class="cli-preview">${cliText}</div>

      <button class="btn danger delete-btn" id="deleteNodeBtn" type="button">
        Remove Device
      </button>
    `;
  }

  dom.inspectorContent.className = "";
  dom.inspectorContent.innerHTML = `
    <div class="inspector-header">
      <span class="inspector-title">${meta.title} - ${escapeHtml(node.name)}</span>
      <span class="inspector-links"><span class="inspector-links-dot"></span>${connectedCount} link${connectedCount === 1 ? "" : "s"}</span>
    </div>
    ${tabsHtml}
    ${bodyHtml}
  `;

  if (meta.hasConsole) {
    document.getElementById("tabConfigBtn")?.addEventListener("click", () => {
      state.inspectorTab = "config";
      renderInspector();
    });
    document.getElementById("tabConsoleBtn")?.addEventListener("click", () => {
      state.inspectorTab = "console";
      renderInspector();
      document.getElementById("inspConsoleInput")?.focus();
    });
    document.getElementById("popOutConsoleBtn")?.addEventListener("click", () => {
      state.poppedOutConsoleNodeId = node.id;
      renderInspector();
      renderConsoleDialog();
      document.getElementById("dialogConsoleInput")?.focus();
    });
  }

  if (state.inspectorTab === "console" && meta.hasConsole && state.poppedOutConsoleNodeId !== node.id) {
    bindConsoleEvents(node, "insp", () => refreshConsoleHeaderAndSyncBadges(node));
  } else if (state.inspectorTab !== "console") {
    document.getElementById("inpName")?.addEventListener("input", e => {
      node.name = e.target.value || meta.prefix;
      markRunningConfigModified(node);
      syncDeviceDomFromNode(node);
      refreshConfigSummaryInInspector(node);
      const inspectorTitleEl = dom.inspectorContent.querySelector(".inspector-title");
      if (inspectorTitleEl) inspectorTitleEl.textContent = `${meta.title} - ${node.name}`;
      if (state.poppedOutConsoleNodeId === node.id) {
        dom.consoleDialogTitle.textContent = `${meta.title} Console - ${node.name}`;
      }
    });

    if (meta.hasIp) {
      const inpIpEl = document.getElementById("inpIp");
      const inpMaskEl = document.getElementById("inpMask");

      inpIpEl?.addEventListener("input", e => applyIpInputChange(node, e.target.value));
      inpIpEl?.addEventListener("change", e => applyIpInputChange(node, e.target.value));

      inpMaskEl?.addEventListener("input", e => applyMaskInputChange(node, e.target.value));
      inpMaskEl?.addEventListener("change", e => applyMaskInputChange(node, e.target.value));
    }

    document.getElementById("deleteNodeBtn")?.addEventListener("click", () => {
      deleteNode(node.id);
    });

    dom.inspectorContent.querySelectorAll("[data-remove-link-id]").forEach(btn => {
      btn.addEventListener("click", e => {
        e.stopPropagation();
        const lid = btn.dataset.removeLinkId;
        if (lid) deleteLink(lid);
      });
    });

  }
}