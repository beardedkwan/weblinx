function isValidIpv4(ip) {
  const parts = String(ip || "").trim().split(".");
  if (parts.length !== 4) return false;
  return parts.every(p => {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    return n >= 0 && n <= 255;
  });
}

function ipv4ToInt(ip) {
  if (!isValidIpv4(ip)) return null;
  const parts = ip.trim().split(".").map(Number);
  return (((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0);
}

function intToIpv4(num) {
  const u = num >>> 0;
  return [
    (u >>> 24) & 255,
    (u >>> 16) & 255,
    (u >>> 8) & 255,
    u & 255
  ].join(".");
}

function isValidPrefix(prefix) {
  const n = Number(prefix);
  return Number.isInteger(n) && n >= 0 && n <= 32;
}

function prefixToMaskInt(prefix) {
  const p = Number(prefix);
  if (!isValidPrefix(p)) return null;
  if (p === 0) return 0;
  return (0xffffffff << (32 - p)) >>> 0;
}

function prefixToMask(prefix) {
  const maskInt = prefixToMaskInt(prefix);
  return maskInt === null ? null : intToIpv4(maskInt);
}

function isValidSubnetMask(mask) {
  const maskInt = ipv4ToInt(mask);
  if (maskInt === null) return false;
  const inv = (~maskInt) >>> 0;
  return ((inv + 1) & inv) === 0;
}

function maskToPrefix(mask) {
  if (!isValidSubnetMask(mask)) return null;
  const maskInt = ipv4ToInt(mask);
  let count = 0;
  for (let i = 31; i >= 0; i--) {
    if (((maskInt >>> i) & 1) === 1) count++;
    else break;
  }
  return count;
}

function parseIpv4WithCidr(rawInput, fallbackMask = "") {
  const trimmed = String(rawInput || "").trim();
  const hasFallbackMask = isValidSubnetMask(fallbackMask);
  const defaultPrefix = hasFallbackMask ? maskToPrefix(fallbackMask) : null;
  const defaultMask = hasFallbackMask ? fallbackMask : "";

  if (!trimmed) {
    return {
      valid: false,
      validPrefix: false,
      ip: "",
      prefix: defaultPrefix,
      mask: defaultMask,
      cidr: ""
    };
  }

  const slashIdx = trimmed.indexOf("/");
  if (slashIdx === -1) {
    const validIp = isValidIpv4(trimmed);
    return {
      valid: validIp && hasFallbackMask,
      validPrefix: hasFallbackMask,
      ip: trimmed,
      prefix: defaultPrefix,
      mask: defaultMask,
      cidr: validIp && defaultPrefix !== null ? `${trimmed}/${defaultPrefix}` : trimmed
    };
  }

  const ipPart = trimmed.slice(0, slashIdx).trim();
  const prefixPart = trimmed.slice(slashIdx + 1).trim();
  const validIp = isValidIpv4(ipPart);
  const validPrefix = /^\d{1,2}$/.test(prefixPart) && isValidPrefix(Number(prefixPart));
  const prefix = validPrefix ? Number(prefixPart) : defaultPrefix;
  const mask = validPrefix ? prefixToMask(prefix) : defaultMask;

  return {
    valid: validIp && validPrefix,
    validPrefix,
    ip: ipPart,
    prefix,
    mask,
    cidr: validIp && prefix !== null ? `${ipPart}/${prefix}` : trimmed
  };
}

function getNetworkInfo(ipStr, maskStr) {
  const parsed = parseIpv4WithCidr(ipStr, maskStr || "");
  const effectiveMask = isValidSubnetMask(maskStr) ? maskStr : parsed.mask;
  const prefix = maskToPrefix(effectiveMask);
  const ipInt = ipv4ToInt(parsed.ip);
  const maskInt = prefix !== null ? prefixToMaskInt(prefix) : null;

  if (ipInt === null || maskInt === null || prefix === null) {
    return null;
  }

  const netInt = (ipInt & maskInt) >>> 0;
  return {
    ip: parsed.ip,
    mask: effectiveMask,
    prefix,
    netInt,
    networkAddress: intToIpv4(netInt),
    cidrNetwork: `${intToIpv4(netInt)}/${prefix}`
  };
}

function getDevicePrimarySubnet(node) {
  if (!node || !TYPE_META[node.type]?.hasIp) return null;
  if (node.type === "router") {
    if (node.consoleState?.ifaceConfig) {
      const firstActiveIf = getAllRouterInterfaceNames(node).find(iface => {
        const cfg = node.consoleState.ifaceConfig[iface];
        if (!cfg || isInterfaceDown(node, iface) || !cfg.ip || !cfg.mask) return false;
        if (iface.includes(".") && !cfg.dot1qVlan) return false;
        return true;
      });
      if (firstActiveIf) {
        const cfg = node.consoleState.ifaceConfig[firstActiveIf];
        return getNetworkInfo(cfg.ip, cfg.mask);
      }
    }
    if (!node.ip || !node.subnetMask || isInterfaceDown(node, "Gig0/0")) return null;
    return getNetworkInfo(node.ip, node.subnetMask);
  }
  if (!node.ip || !node.subnetMask) return null;
  return getNetworkInfo(node.ip, node.subnetMask);
}

function formatNodeCanvasIp(node) {
  const netInfo = getDevicePrimarySubnet(node);
  if (netInfo) {
    return `${netInfo.ip}/${netInfo.prefix}`;
  }
  const parsed = parseIpv4WithCidr(node?.ip || "", node?.subnetMask || "");
  if (parsed.valid && parsed.prefix !== null) {
    return `${parsed.ip}/${parsed.prefix}`;
  }
  return node?.ip || "";
}

function parseVlanId(raw) {
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 1 || num > 4094) return null;
  return num;
}

function getSwitchInterfaceConfig(switchNode, ifaceName) {
  if (!switchNode || switchNode.type !== "switch" || !ifaceName) return null;
  const cfg = switchNode.consoleState?.ifaceConfig?.[ifaceName] || {};
  const mode = cfg.switchportMode || "dynamic auto";
  const accessVlan = Number.isInteger(cfg.accessVlan) ? cfg.accessVlan : 1;
  const allowedVlans = cfg.trunkAllowedVlans || "1-4094";
  return { mode, accessVlan, allowedVlans };
}

function isVlanAllowedOnTrunk(allowedSpec, vlanId) {
  if (!Number.isInteger(vlanId) || vlanId < 1 || vlanId > 4094) return false;
  const raw = String(allowedSpec || "1-4094").trim().toLowerCase();
  if (!raw || raw === "all") return true;
  if (raw === "none") return false;

  const tokens = raw.split(",").map(t => t.trim()).filter(Boolean);
  for (const token of tokens) {
    if (token === "all") return true;
    const rangeMatch = token.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (start <= vlanId && vlanId <= end) return true;
      continue;
    }
    if (/^\d+$/.test(token) && Number(token) === vlanId) {
      return true;
    }
  }
  return false;
}

function getEndpointAttachedVlan(endpointNode) {
  if (!endpointNode || endpointNode.type !== "endpoint") return null;
  const nodeMap = Object.fromEntries(state.nodes.map(n => [n.id, n]));
  for (const link of state.links) {
    let swNode = null;
    let swIf = null;
    if (link.from === endpointNode.id) {
      const peer = nodeMap[link.to];
      if (peer?.type === "switch") {
        swNode = peer;
        swIf = link.toIf;
      }
    } else if (link.to === endpointNode.id) {
      const peer = nodeMap[link.from];
      if (peer?.type === "switch") {
        swNode = peer;
        swIf = link.fromIf;
      }
    }
    if (swNode && swIf) {
      const swIfCfg = getSwitchInterfaceConfig(swNode, swIf);
      if (swIfCfg && swIfCfg.mode !== "trunk") {
        return swIfCfg.accessVlan;
      }
    }
  }
  return 1;
}

function ensureVlanEntry(switchNode, vlanId, nameOverride = null) {
  if (!switchNode || switchNode.type !== "switch") return null;
  if (!switchNode.consoleState.vlans) {
    switchNode.consoleState.vlans = { 1: { id: 1, name: "default", status: "active" } };
  }
  const existing = switchNode.consoleState.vlans[vlanId];
  if (existing) {
    if (nameOverride) existing.name = nameOverride;
    return existing;
  }
  const entry = {
    id: vlanId,
    name: nameOverride || `VLAN${String(vlanId).padStart(4, "0")}`,
    status: "active"
  };
  switchNode.consoleState.vlans[vlanId] = entry;
  return entry;
}

function cloneVlansMap(vlansMap) {
  const copy = {};
  Object.entries(vlansMap || { 1: { id: 1, name: "default", status: "active" } }).forEach(([k, v]) => {
    copy[k] = { ...v };
  });
  return copy;
}