function getRouterActiveSubnets(routerNode) {
  const entries = [];
  if (!routerNode || routerNode.type !== "router") return entries;

  const ifaceCfgMap = routerNode.consoleState?.ifaceConfig || {};
  const seenKey = new Set();

  Object.entries(ifaceCfgMap).forEach(([ifaceName, cfg]) => {
    if (!cfg || isInterfaceDown(routerNode, ifaceName) || !cfg.ip || !cfg.mask) return;
    if (ifaceName.includes(".") && !cfg.dot1qVlan) return;
    const netInfo = getNetworkInfo(cfg.ip, cfg.mask);
    if (!netInfo) return;
    const key = `${ifaceName}:${netInfo.cidrNetwork}:${cfg.dot1qVlan || "untagged"}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    entries.push({
      ifaceName,
      dot1qVlan: cfg.dot1qVlan || null,
      netInfo
    });
  });

  if (entries.length === 0 && routerNode.ip && routerNode.subnetMask) {
    const primary = getNetworkInfo(routerNode.ip, routerNode.subnetMask);
    if (primary && !isInterfaceDown(routerNode, "Gig0/0")) {
      entries.push({
        ifaceName: "Gig0/0",
        dot1qVlan: null,
        netInfo: primary
      });
    }
  }

  return entries;
}

function getRouterSubnetForTargetIp(routerNode, targetIp) {
  if (!routerNode || routerNode.type !== "router") return null;
  const cleaned = String(targetIp || "").split("/")[0].trim();
  if (!isValidIpv4(cleaned)) return null;

  const activeSubs = getRouterActiveSubnets(routerNode);
  const exactMatch = activeSubs.find(entry => entry.netInfo.ip === cleaned);
  if (exactMatch) {
    return {
      ...exactMatch.netInfo,
      ifaceName: exactMatch.ifaceName,
      dot1qVlan: exactMatch.dot1qVlan
    };
  }

  const targetInt = ipv4ToInt(cleaned);
  if (targetInt !== null) {
    const containingMatch = activeSubs.find(entry => {
      const mInt = prefixToMaskInt(entry.netInfo.prefix);
      return mInt !== null && ((targetInt & mInt) >>> 0) === entry.netInfo.netInt;
    });
    if (containingMatch) {
      return {
        ...containingMatch.netInfo,
        ifaceName: containingMatch.ifaceName,
        dot1qVlan: containingMatch.dot1qVlan
      };
    }
  }

  return null;
}

function getOspfAdvertisedSubnets(routerNode) {
  const ospf = routerNode?.consoleState?.ospf;
  if (!routerNode || routerNode.type !== "router" || !ospf?.enabled) return [];

  const activeIfaces = getRouterActiveSubnets(routerNode);
  const advertised = new Map();

  (ospf.networks || []).forEach(netRule => {
    const ruleMask = prefixToMaskInt(netRule.prefix);
    if (ruleMask === null) return;

    activeIfaces.forEach(entry => {
      const ifaceIpInt = ipv4ToInt(entry.netInfo.ip);
      if (ifaceIpInt !== null && ((ifaceIpInt & ruleMask) >>> 0) === netRule.networkInt) {
        advertised.set(entry.netInfo.cidrNetwork, {
          cidrNetwork: entry.netInfo.cidrNetwork,
          netInt: entry.netInfo.netInt,
          prefix: entry.netInfo.prefix,
          area: netRule.area
        });
      }
    });
  });

  return Array.from(advertised.values());
}

function routersShareActiveLink(routerA, routerB) {
  if (!routerA || !routerB || routerA.id === routerB.id) return false;
  const physicalMatch = state.links.some(link => {
    if (isInterfaceDown(routerA, link.from === routerA.id ? link.fromIf : link.toIf)) return false;
    if (isInterfaceDown(routerB, link.to === routerB.id ? link.toIf : link.fromIf)) return false;
    return (
      (link.from === routerA.id && link.to === routerB.id) ||
      (link.from === routerB.id && link.to === routerA.id)
    );
  });
  if (physicalMatch) return true;
  if (typeof getVirtualTunnelLinks === "function") {
    return getVirtualTunnelLinks().some(
      vLink =>
        (vLink.from === routerA.id && vLink.to === routerB.id) ||
        (vLink.from === routerB.id && vLink.to === routerA.id)
    );
  }
  return false;
}

function getOspfReachableSubnets(startRouter) {
  const visitedRouters = new Set();
  const reachableCidrs = new Set();

  if (!startRouter || startRouter.type !== "router" || !startRouter.consoleState?.ospf?.enabled) {
    return reachableCidrs;
  }

  const routerMap = new Map(
    state.nodes.filter(n => n.type === "router").map(r => [r.id, r])
  );

  const queue = [startRouter.id];
  visitedRouters.add(startRouter.id);

  while (queue.length > 0) {
    const rId = queue.shift();
    const rNode = routerMap.get(rId);
    if (!rNode || !rNode.consoleState?.ospf?.enabled) continue;

    const rNets = getOspfAdvertisedSubnets(rNode);
    rNets.forEach(n => reachableCidrs.add(n.cidrNetwork));

    for (const other of routerMap.values()) {
      if (visitedRouters.has(other.id) || !other.consoleState?.ospf?.enabled) continue;
      const otherNets = getOspfAdvertisedSubnets(other);
      const sharesSubnet = rNets.some(a =>
        otherNets.some(b => b.cidrNetwork === a.cidrNetwork && b.area === a.area)
      );
      const directlyLinked = routersShareActiveLink(rNode, other);
      if (sharesSubnet || directlyLinked) {
        visitedRouters.add(other.id);
        queue.push(other.id);
      }
    }
  }

  return reachableCidrs;
}

function matchStaticRouteForSubnet(routerNode, dstNet) {
  const routes = routerNode?.consoleState?.staticRoutes || [];
  const dstInt = dstNet?.netInt;
  if (dstInt === null || dstInt === undefined) return null;

  let best = null;
  let bestPrefix = -1;
  let bestDist = Infinity;

  routes.forEach(rt => {
    const rMask = prefixToMaskInt(rt.prefix);
    if (rMask === null) return;
    if (((dstInt & rMask) >>> 0) === rt.networkInt) {
      const dist = Number.isInteger(rt.distance) ? rt.distance : 1;
      if (rt.prefix > bestPrefix || (rt.prefix === bestPrefix && dist < bestDist)) {
        best = rt;
        bestPrefix = rt.prefix;
        bestDist = dist;
      }
    }
  });

  return best;
}

function isGreTunnelOperational(routerNode, ifaceName) {
  if (!routerNode || routerNode.type !== "router" || !/^tunnel\d+$/i.test(ifaceName)) {
    return false;
  }
  if (isInterfaceDown(routerNode, ifaceName)) return false;
  const cfg = routerNode.consoleState?.ifaceConfig?.[ifaceName];
  if (!cfg?.tunnel) return false;
  const mode = (cfg.tunnel.mode || "gre ip").toLowerCase();
  if (mode !== "gre ip" && mode !== "gre") return false;
  if (!cfg.tunnel.source || !cfg.tunnel.destination) return false;

  const peer = typeof findNodeByIp === "function" ? findNodeByIp(cfg.tunnel.destination) : null;
  if (!peer || peer.type !== "router") return false;

  if (!isValidIpv4(cfg.tunnel.source)) {
    if (isInterfaceDown(routerNode, cfg.tunnel.source)) return false;
  }

  return true;
}

function getStaticReachableSubnets(startRouter, visited = new Set()) {
  const reachable = new Set();
  if (!startRouter || startRouter.type !== "router" || visited.has(startRouter.id)) {
    return reachable;
  }
  visited.add(startRouter.id);

  getRouterActiveSubnets(startRouter).forEach(entry => {
    reachable.add(entry.netInfo.cidrNetwork);
  });

  const routes = startRouter.consoleState?.staticRoutes || [];
  routes.forEach(rt => {
    reachable.add(rt.cidr);
    if (rt.nextHop && typeof findNodeByIp === "function") {
      const nhNode = findNodeByIp(rt.nextHop);
      if (nhNode && nhNode.type === "router" && nhNode.id !== startRouter.id) {
        getStaticReachableSubnets(nhNode, visited).forEach(c => reachable.add(c));
      }
    } else if (rt.exitInterface && /^tunnel\d+$/i.test(rt.exitInterface)) {
      if (isGreTunnelOperational(startRouter, rt.exitInterface)) {
        const dstIp = startRouter.consoleState?.ifaceConfig?.[rt.exitInterface]?.tunnel?.destination;
        const peer = dstIp && typeof findNodeByIp === "function" ? findNodeByIp(dstIp) : null;
        if (peer && peer.type === "router" && peer.id !== startRouter.id) {
          getStaticReachableSubnets(peer, visited).forEach(c => reachable.add(c));
        }
      }
    }
  });

  return reachable;
}

function canSwitchPortCarryVlan(swNode, swIf, peerNode, vlanId) {
  if (!vlanId) return true;
  if (!swNode || swNode.type !== "switch") return true;
  if (isInterfaceDown(swNode, swIf)) return false;

  if (vlanId !== 1 && swNode.consoleState?.vlans && !swNode.consoleState.vlans[vlanId]) {
    return false;
  }

  const cfg = getSwitchInterfaceConfig(swNode, swIf);
  if (!cfg) return false;

  if (cfg.mode === "trunk") {
    return isVlanAllowedOnTrunk(cfg.allowedVlans, vlanId);
  }

  if (peerNode?.type === "router") {
    return cfg.accessVlan === vlanId;
  }

  return cfg.accessVlan === vlanId;
}

function canLinkCarryVlan(link, nodeA, nodeB, vlanId) {
  if (!vlanId) return true;
  if (nodeA.type === "switch") {
    const swIfA = link.from === nodeA.id ? link.fromIf : link.toIf;
    if (!canSwitchPortCarryVlan(nodeA, swIfA, nodeB, vlanId)) return false;
  }
  if (nodeB.type === "switch") {
    const swIfB = link.to === nodeB.id ? link.toIf : link.fromIf;
    if (!canSwitchPortCarryVlan(nodeB, swIfB, nodeA, vlanId)) return false;
  }
  return true;
}

function findLayer2PathLinks(sourceNode, targetNode, vlanId, { allowTransitRouters = false, includeTunnels = true } = {}) {
  if (!sourceNode || !targetNode) return null;
  if (sourceNode.id === targetNode.id) return [];

  const nodeMap = Object.fromEntries(state.nodes.map(n => [n.id, n]));
  const adj = new Map(state.nodes.map(n => [n.id, []]));
  const candidateLinks = includeTunnels && typeof getVirtualTunnelLinks === "function"
    ? [...state.links, ...getVirtualTunnelLinks()]
    : state.links;

  candidateLinks.forEach(link => {
    const a = nodeMap[link.from];
    const b = nodeMap[link.to];
    if (!a || !b) return;
    if (isInterfaceDown(a, link.fromIf) || isInterfaceDown(b, link.toIf)) return;
    if (!canLinkCarryVlan(link, a, b, vlanId)) return;
    adj.get(a.id)?.push({ nextId: b.id, link });
    adj.get(b.id)?.push({ nextId: a.id, link });
  });

  const visited = new Set([sourceNode.id]);
  const queue = [{ nodeId: sourceNode.id, pathLinks: [] }];

  while (queue.length > 0) {
    const { nodeId: currId, pathLinks } = queue.shift();
    if (currId === targetNode.id) return pathLinks;
    for (const edge of adj.get(currId) || []) {
      const nextNode = nodeMap[edge.nextId];
      if (!nextNode || visited.has(edge.nextId)) continue;
      if (nextNode.type === "endpoint" && edge.nextId !== targetNode.id) continue;
      if (nextNode.type === "router" && edge.nextId !== targetNode.id && !allowTransitRouters) continue;
      visited.add(edge.nextId);
      queue.push({
        nodeId: edge.nextId,
        pathLinks: [...pathLinks, edge.link]
      });
    }
  }
  return null;
}

function hasLayer2VlanPath(sourceNode, targetNode, vlanId, opts = {}) {
  return findLayer2PathLinks(sourceNode, targetNode, vlanId, opts) !== null;
}

function getEndpointSubnetForTargetIp(endpointNode, targetIp = null) {
  if (!endpointNode || endpointNode.type !== "endpoint") return null;
  const primary = getDevicePrimarySubnet(endpointNode);
  if (!primary) return null;

  const cleanTarget = targetIp ? String(targetIp).split("/")[0].trim() : null;
  if (cleanTarget && isValidIpv4(cleanTarget)) {
    const tInt = ipv4ToInt(cleanTarget);
    const mInt = prefixToMaskInt(primary.prefix);
    if (tInt !== null && mInt !== null && ((tInt & mInt) >>> 0) !== primary.netInt) {
      const targetNode = findNodeByIp(cleanTarget);
      if (targetNode) {
        const targetSub = targetNode.type === "router"
          ? getRouterSubnetForTargetIp(targetNode, cleanTarget)
          : getDevicePrimarySubnet(targetNode);
        if (targetSub) return targetSub;
      }
    }
  }
  return primary;
}

function getRouterSubinterfaceForSubnet(routerNode, subnetInfo) {
  if (!routerNode || routerNode.type !== "router" || !subnetInfo) return null;
  const activeSubs = getRouterActiveSubnets(routerNode);
  return activeSubs.find(
    entry => entry.netInfo.netInt === subnetInfo.netInt && entry.netInfo.prefix === subnetInfo.prefix
  ) || null;
}

function findRouterOnAStickRoute(sourceNode, targetNode, srcNet, dstNet, srcVlan, dstVlan) {
  const routers = state.nodes.filter(n => n.type === "router");
  for (const rNode of routers) {
    const srcSub = getRouterSubinterfaceForSubnet(rNode, srcNet);
    const dstSub = getRouterSubinterfaceForSubnet(rNode, dstNet);
    if (!srcSub || !dstSub) continue;

    const effectiveSrcVlan = srcSub.dot1qVlan || srcVlan || null;
    const effectiveDstVlan = dstSub.dot1qVlan || dstVlan || null;

    if (srcVlan && srcSub.dot1qVlan && srcVlan !== srcSub.dot1qVlan) continue;
    if (dstVlan && dstSub.dot1qVlan && dstVlan !== dstSub.dot1qVlan) continue;

    const leg1 = sourceNode.id === rNode.id
      ? []
      : findLayer2PathLinks(sourceNode, rNode, effectiveSrcVlan);
    if (!leg1) continue;

    const leg2 = targetNode.id === rNode.id
      ? []
      : findLayer2PathLinks(rNode, targetNode, effectiveDstVlan);
    if (!leg2) continue;

    return {
      router: rNode,
      srcSub,
      dstSub,
      pathLinks: [...leg1, ...leg2]
    };
  }
  return null;
}

function resolveRouterTargetSubnet(routerNode, sourceNode, targetIpArg) {
  if (!routerNode || routerNode.type !== "router") return null;
  if (targetIpArg) {
    const direct = getRouterSubnetForTargetIp(routerNode, targetIpArg);
    if (direct) return direct;
  }
  if (sourceNode) {
    const srcNet = getDevicePrimarySubnet(sourceNode);
    if (srcNet) {
      const matchingSub = getRouterSubinterfaceForSubnet(routerNode, srcNet);
      if (matchingSub) {
        return {
          ...matchingSub.netInfo,
          ifaceName: matchingSub.ifaceName,
          dot1qVlan: matchingSub.dot1qVlan
        };
      }
    }
  }
  const activeSubs = getRouterActiveSubnets(routerNode);
  if (activeSubs.length > 0) {
    return {
      ...activeSubs[0].netInfo,
      ifaceName: activeSubs[0].ifaceName,
      dot1qVlan: activeSubs[0].dot1qVlan
    };
  }
  return null;
}

function findOspfDestinationRouter(dstNet, targetNode = null, fromRouter = null) {
  if (targetNode?.type === "router" && targetNode.consoleState?.ospf?.enabled) {
    return targetNode;
  }

  const ospfRouters = state.nodes.filter(
    n => n.type === "router" && n.consoleState?.ospf?.enabled
  );

  const originCandidates = ospfRouters.filter(r => {
    const advertisesDst = getOspfAdvertisedSubnets(r).some(n => n.cidrNetwork === dstNet.cidrNetwork);
    const directlyConnected = Boolean(getRouterSubinterfaceForSubnet(r, dstNet));
    return advertisesDst || directlyConnected;
  });

  if (originCandidates.length === 1) {
    return originCandidates[0];
  }

  if (originCandidates.length > 1 && fromRouter) {
    const reachableOrigin = originCandidates.find(cand => {
      if (cand.id === fromRouter.id) return true;
      return findOspfRouterChainLinks(fromRouter, cand) !== null;
    });
    if (reachableOrigin) return reachableOrigin;
    return originCandidates[0];
  }

  if (originCandidates.length > 0) {
    return originCandidates[0];
  }

  return ospfRouters.find(r => getOspfReachableSubnets(r).has(dstNet.cidrNetwork)) || null;
}

function findOspfRouterChainLinks(startRouter, endRouter) {
  if (!startRouter || !endRouter) return null;
  if (startRouter.id === endRouter.id) return [];

  const ospfRouters = state.nodes.filter(
    n => n.type === "router" && n.consoleState?.ospf?.enabled
  );
  const routerMap = new Map(ospfRouters.map(r => [r.id, r]));
  if (!routerMap.has(startRouter.id) || !routerMap.has(endRouter.id)) {
    return findLayer2PathLinks(startRouter, endRouter, null, { allowTransitRouters: true });
  }

  const adj = new Map(ospfRouters.map(r => [r.id, []]));
  const allLinks = typeof getVirtualTunnelLinks === "function"
    ? [...state.links, ...getVirtualTunnelLinks()]
    : state.links;

  for (let i = 0; i < ospfRouters.length; i++) {
    for (let j = i + 1; j < ospfRouters.length; j++) {
      const a = ospfRouters[i];
      const b = ospfRouters[j];
      const aNets = getOspfAdvertisedSubnets(a);
      const bNets = getOspfAdvertisedSubnets(b);
      const sharesAreaSubnet = aNets.some(nA =>
        bNets.some(nB => nB.cidrNetwork === nA.cidrNetwork && nB.area === nA.area)
      );

      const directLink = allLinks.find(l => {
        if (l.from === a.id && l.to === b.id) {
          return !isInterfaceDown(a, l.fromIf) && !isInterfaceDown(b, l.toIf);
        }
        if (l.from === b.id && l.to === a.id) {
          return !isInterfaceDown(b, l.fromIf) && !isInterfaceDown(a, l.toIf);
        }
        return false;
      });

      if (directLink) {
        adj.get(a.id)?.push({ nextId: b.id, links: [directLink] });
        adj.get(b.id)?.push({ nextId: a.id, links: [directLink] });
      } else if (sharesAreaSubnet) {
        const l2Between = findLayer2PathLinks(a, b, null, { allowTransitRouters: false });
        if (l2Between) {
          adj.get(a.id)?.push({ nextId: b.id, links: l2Between });
          adj.get(b.id)?.push({ nextId: a.id, links: [...l2Between].reverse() });
        }
      }
    }
  }

  const visited = new Set([startRouter.id]);
  const queue = [{ routerId: startRouter.id, links: [] }];

  while (queue.length > 0) {
    const { routerId: currId, links } = queue.shift();
    if (currId === endRouter.id) return links;
    for (const edge of adj.get(currId) || []) {
      if (visited.has(edge.nextId)) continue;
      visited.add(edge.nextId);
      queue.push({
        routerId: edge.nextId,
        links: [...links, ...edge.links]
      });
    }
  }

  return null;
}

function evaluateStaticAndTunnelRoute(routerNode, dstNet) {
  const staticMatch = matchStaticRouteForSubnet(routerNode, dstNet);
  const staticNets = getStaticReachableSubnets(routerNode);

  if (!staticMatch && !staticNets.has(dstNet.cidrNetwork)) {
    return null;
  }

  let tunnelPeer = null;
  let tunnelIfName = null;

  if (staticMatch?.exitInterface && /^tunnel\d+$/i.test(staticMatch.exitInterface)) {
    if (!isGreTunnelOperational(routerNode, staticMatch.exitInterface)) {
      return {
        reachable: false,
        reason: `Static route to ${dstNet.cidrNetwork} points to ${staticMatch.exitInterface}, which is shutdown or missing GRE source/destination.`
      };
    }
    tunnelIfName = staticMatch.exitInterface;
    const dstIp = routerNode.consoleState?.ifaceConfig?.[tunnelIfName]?.tunnel?.destination;
    tunnelPeer = dstIp && typeof findNodeByIp === "function" ? findNodeByIp(dstIp) : null;
  } else if (staticMatch?.nextHop && typeof findNodeByIp === "function") {
    const nhNode = findNodeByIp(staticMatch.nextHop);
    if (nhNode && nhNode.type === "router") {
      const tunnelEntry = Object.entries(routerNode.consoleState?.ifaceConfig || {}).find(
        ([ifName, cfg]) =>
          /^tunnel\d+$/i.test(ifName) &&
          cfg?.ip &&
          getNetworkInfo(cfg.ip, cfg.mask)?.netInt ===
            (getNetworkInfo(staticMatch.nextHop, "255.255.255.255")?.netInt ?? -1) &&
          isGreTunnelOperational(routerNode, ifName)
      );
      if (tunnelEntry) {
        tunnelIfName = tunnelEntry[0];
        tunnelPeer = nhNode;
      }
    }
  }

  if (tunnelIfName && tunnelPeer) {
    const tunCfg = routerNode.consoleState.ifaceConfig[tunnelIfName].tunnel;
    const underlayReachable = isValidIpv4(tunCfg.source)
      ? Boolean(findNodeByIp(tunCfg.source))
      : !isInterfaceDown(routerNode, tunCfg.source);
    if (!underlayReachable) {
      return {
        reachable: false,
        reason: `GRE ${tunnelIfName} underlay source '${tunCfg.source}' is down or unconfigured.`
      };
    }
    return {
      reachable: true,
      reason: `Routed via GRE ${tunnelIfName} (${tunCfg.source} -> ${tunCfg.destination}) and static route to ${dstNet.cidrNetwork}.`,
      egressRouter: tunnelPeer,
      viaTunnel: tunnelIfName
    };
  }

  const viaLabel = staticMatch
    ? (staticMatch.nextHop ? `next-hop ${staticMatch.nextHop}` : `exit interface ${staticMatch.exitInterface}`)
    : "static route";

  return {
    reachable: true,
    reason: `Routed via static route (${viaLabel}) to ${dstNet.cidrNetwork}.`,
    egressRouter: routerNode,
    viaTunnel: null
  };
}

function evaluateReachability(sourceNode, targetNode, targetIpArg = null) {
  if (!sourceNode || !targetNode) {
    return { reachable: false, reason: "Missing source or target device.", pathLinks: [] };
  }

  const srcNet = sourceNode.type === "router"
    ? (resolveRouterTargetSubnet(sourceNode, targetNode, targetIpArg) || getDevicePrimarySubnet(sourceNode))
    : getDevicePrimarySubnet(sourceNode);

  const dstNet = targetNode.type === "router"
    ? (resolveRouterTargetSubnet(targetNode, sourceNode, targetIpArg) || getDevicePrimarySubnet(targetNode))
    : (getEndpointSubnetForTargetIp(targetNode, targetIpArg) || getDevicePrimarySubnet(targetNode));

  if (!srcNet) {
    return { reachable: false, reason: `${sourceNode.name} has an invalid or unconfigured IPv4 address/subnet mask.`, pathLinks: [] };
  }
  if (!dstNet) {
    return { reachable: false, reason: `${targetNode.name} has an invalid or unconfigured IPv4 address/subnet mask.`, pathLinks: [] };
  }

  if (sourceNode.id === targetNode.id) {
    return { reachable: true, reason: `Local loopback/self reachability on ${srcNet.cidrNetwork}.`, pathLinks: [] };
  }

  const sameSubnet = srcNet.netInt === dstNet.netInt && srcNet.prefix === dstNet.prefix;
  const srcVlan = sourceNode.type === "endpoint" ? getEndpointAttachedVlan(sourceNode) : null;
  const dstVlan = targetNode.type === "endpoint" ? getEndpointAttachedVlan(targetNode) : null;

  if (sameSubnet && srcVlan && dstVlan && srcVlan !== dstVlan) {
    const roas = findRouterOnAStickRoute(sourceNode, targetNode, srcNet, dstNet, srcVlan, dstVlan);
    if (roas) {
      return {
        reachable: true,
        reason: `Routed via ${roas.router.name} subinterfaces (${roas.srcSub.ifaceName} VLAN ${roas.srcSub.dot1qVlan} <-> ${roas.dstSub.ifaceName} VLAN ${roas.dstSub.dot1qVlan}).`,
        pathLinks: roas.pathLinks
      };
    }

    const canRouteViaOspf = state.nodes.some(n => {
      if (n.type !== "router") return false;
      const ospfNets = getOspfReachableSubnets(n);
      return ospfNets.has(srcNet.cidrNetwork) && ospfNets.has(dstNet.cidrNetwork);
    });
    if (!canRouteViaOspf) {
      return {
        reachable: false,
        reason: `VLAN mismatch (${sourceNode.name} on VLAN ${srcVlan} vs ${targetNode.name} on VLAN ${dstVlan}) without active router-on-a-stick subinterfaces or OSPF.`,
        pathLinks: []
      };
    }
  }

  if (sameSubnet) {
    let activeVlan = srcVlan && dstVlan && srcVlan === dstVlan ? srcVlan : (srcVlan || dstVlan || null);
    if (!activeVlan && (sourceNode.type === "router" || targetNode.type === "router")) {
      const routerNode = sourceNode.type === "router" ? sourceNode : targetNode;
      const rSub = getRouterSubinterfaceForSubnet(routerNode, srcNet);
      if (rSub?.dot1qVlan) activeVlan = rSub.dot1qVlan;
    }

    const l2Links = findLayer2PathLinks(sourceNode, targetNode, activeVlan);
    if (!l2Links) {
      return {
        reachable: false,
        reason: activeVlan
          ? `No active VLAN ${activeVlan} path between ${sourceNode.name} and ${targetNode.name} (check port VLANs, trunk allowed VLANs, or interface shutdown state).`
          : `No active up-link path between ${sourceNode.name} and ${targetNode.name}.`,
        pathLinks: []
      };
    }
    return {
      reachable: true,
      reason: activeVlan
        ? `Same subnet (${srcNet.cidrNetwork}) and VLAN ${activeVlan} with active link path.`
        : `Same subnet (${srcNet.cidrNetwork}) with active link path.`,
      pathLinks: l2Links
    };
  }

  const roasRoute = findRouterOnAStickRoute(sourceNode, targetNode, srcNet, dstNet, srcVlan, dstVlan);
  if (roasRoute) {
    return {
      reachable: true,
      reason: `Routed via ${roasRoute.router.name} subinterfaces (${roasRoute.srcSub.ifaceName} VLAN ${roasRoute.srcSub.dot1qVlan} -> ${roasRoute.dstSub.ifaceName} VLAN ${roasRoute.dstSub.dot1qVlan}).`,
      pathLinks: roasRoute.pathLinks
    };
  }

  if (sourceNode.type === "router") {
    const staticEval = evaluateStaticAndTunnelRoute(sourceNode, dstNet);
    if (staticEval && !staticEval.reachable) {
      return { reachable: false, reason: staticEval.reason, pathLinks: [] };
    }
    if (staticEval && staticEval.reachable) {
      const hopRouter = staticEval.egressRouter || sourceNode;
      const routerChain = hopRouter.id === sourceNode.id
        ? []
        : (findOspfRouterChainLinks(sourceNode, hopRouter) || findLayer2PathLinks(sourceNode, hopRouter, null, { allowTransitRouters: true }) || []);
      const legToTarget = findLayer2PathLinks(hopRouter, targetNode, dstVlan, { allowTransitRouters: true }) || [];
      return {
        reachable: true,
        reason: staticEval.reason,
        pathLinks: [...routerChain, ...legToTarget]
      };
    }

    if (!sourceNode.consoleState?.ospf?.enabled) {
      return {
        reachable: false,
        reason: `No static route, GRE tunnel, connected subinterface, or OSPF route on ${sourceNode.name} for ${dstNet.cidrNetwork}.`,
        pathLinks: []
      };
    }
    const ospfNets = getOspfReachableSubnets(sourceNode);
    if (!ospfNets.has(srcNet.cidrNetwork) || !ospfNets.has(dstNet.cidrNetwork)) {
      return {
        reachable: false,
        reason: `Destination subnet ${dstNet.cidrNetwork} is not reachable via OSPF on ${sourceNode.name}.`,
        pathLinks: []
      };
    }

    const egressRouter = findOspfDestinationRouter(dstNet, targetNode, sourceNode) || sourceNode;
    const routerChain = egressRouter.id === sourceNode.id
      ? []
      : (findOspfRouterChainLinks(sourceNode, egressRouter) || []);
    const legToTarget = targetNode.id === egressRouter.id
      ? []
      : (findLayer2PathLinks(egressRouter, targetNode, dstVlan, { allowTransitRouters: true }) || []);

    return {
      reachable: true,
      reason: `Routed via OSPF (${srcNet.cidrNetwork} -> ${dstNet.cidrNetwork}) via ${egressRouter.name}.`,
      pathLinks: [...routerChain, ...legToTarget]
    };
  }

  const attachedRouters = state.nodes.filter(n => {
    if (n.type !== "router") return false;
    return hasLayer2VlanPath(sourceNode, n, srcVlan, { includeTunnels: false });
  });

  const staticRouter = attachedRouters.find(r => Boolean(evaluateStaticAndTunnelRoute(r, dstNet)));
  if (staticRouter) {
    const staticEval = evaluateStaticAndTunnelRoute(staticRouter, dstNet);
    if (!staticEval.reachable) {
      return { reachable: false, reason: staticEval.reason, pathLinks: [] };
    }
    const leg1 = findLayer2PathLinks(sourceNode, staticRouter, srcVlan, { includeTunnels: false }) || [];
    const egressRouter = targetNode.type === "router"
      ? targetNode
      : (staticEval.egressRouter || staticRouter);
    const routerChain = egressRouter.id === staticRouter.id
      ? []
      : (findOspfRouterChainLinks(staticRouter, egressRouter) || findLayer2PathLinks(staticRouter, egressRouter, null, { allowTransitRouters: true }) || []);
    const leg2 = targetNode.type === "endpoint"
      ? findLayer2PathLinks(egressRouter, targetNode, dstVlan, { allowTransitRouters: true })
      : findLayer2PathLinks(egressRouter, targetNode, dstVlan, { allowTransitRouters: true });

    if (!leg2) {
      return {
        reachable: false,
        reason: `Static/GRE route exists to ${dstNet.cidrNetwork}, but path to ${targetNode.name} (VLAN ${dstVlan || 1}) is down or blocked.`,
        pathLinks: [...leg1, ...routerChain]
      };
    }

    return {
      reachable: true,
      reason: staticEval.reason,
      pathLinks: [...leg1, ...routerChain, ...leg2]
    };
  }

  const ospfRouter = attachedRouters.find(r => {
    if (!r.consoleState?.ospf?.enabled) return false;
    const rNets = getOspfReachableSubnets(r);
    return rNets.has(srcNet.cidrNetwork) && rNets.has(dstNet.cidrNetwork);
  });

  if (!ospfRouter) {
    return {
      reachable: false,
      reason: `No static route, GRE tunnel, router-on-a-stick subinterfaces, or OSPF route connects ${srcNet.cidrNetwork} to ${dstNet.cidrNetwork}.`,
      pathLinks: []
    };
  }

  const leg1 = findLayer2PathLinks(sourceNode, ospfRouter, srcVlan, { includeTunnels: false }) || [];
  const egressRouter = findOspfDestinationRouter(dstNet, targetNode, ospfRouter) || ospfRouter;
  const routerChain = egressRouter.id === ospfRouter.id
    ? []
    : (findOspfRouterChainLinks(ospfRouter, egressRouter) || []);

  const leg2 = targetNode.id === egressRouter.id
    ? []
    : (targetNode.type === "endpoint"
      ? findLayer2PathLinks(egressRouter, targetNode, dstVlan, { allowTransitRouters: true })
      : findLayer2PathLinks(egressRouter, targetNode, dstVlan, { allowTransitRouters: true }));

  if (!leg2) {
    return {
      reachable: false,
      reason: `OSPF route exists to ${dstNet.cidrNetwork}, but Layer 2 path to ${targetNode.name} (VLAN ${dstVlan || 1}) is down or blocked.`,
      pathLinks: [...leg1, ...routerChain]
    };
  }

  return {
    reachable: true,
    reason: `Routed via OSPF through ${ospfRouter.name} -> ${egressRouter.name} (${srcNet.cidrNetwork} -> ${dstNet.cidrNetwork}).`,
    pathLinks: [...leg1, ...routerChain, ...leg2]
  };
}

function canReachTargetNode(sourceNode, targetNode) {
  return evaluateReachability(sourceNode, targetNode).reachable;
}

function exitPingMode(statusMessage = null) {
  state.pingMode = false;
  state.pendingPingFrom = null;
  const pingBtn = document.getElementById("pingModeBtn");
  if (pingBtn) {
    pingBtn.classList.remove("active");
    pingBtn.setAttribute("aria-pressed", "false");
  }
  renderSelectionClasses();
  if (statusMessage && dom.statusText) {
    dom.statusText.textContent = statusMessage;
  }
}

function getPingAnimationSequence(sourceNode, targetNode, result) {
  const nodeMap = Object.fromEntries(state.nodes.map(n => [n.id, n]));
  const hops = [];
  let cursorId = sourceNode.id;

  for (const link of result.pathLinks || []) {
    const a = nodeMap[link.from];
    const b = nodeMap[link.to];
    if (!a || !b) continue;
    if (cursorId === a.id) {
      hops.push({ from: a, to: b, link });
      cursorId = b.id;
    } else if (cursorId === b.id) {
      hops.push({ from: b, to: a, link });
      cursorId = a.id;
    } else {
      hops.push({ from: a, to: b, link });
      cursorId = b.id;
    }
  }

  if (hops.length === 0 && sourceNode.id !== targetNode.id) {
    const fallbackLink = state.links.find(
      l =>
        (l.from === sourceNode.id && l.to === targetNode.id) ||
        (l.from === targetNode.id && l.to === sourceNode.id)
    ) || state.links.find(l => l.from === sourceNode.id || l.to === sourceNode.id);

    if (fallbackLink) {
      const a = nodeMap[fallbackLink.from];
      const b = nodeMap[fallbackLink.to];
      if (a && b) {
        const startAtA = fallbackLink.from === sourceNode.id;
        hops.push({
          from: startAtA ? a : b,
          to: startAtA ? b : a,
          link: fallbackLink
        });
      }
    }
  }

  return hops;
}

let activePingAnimFrame = null;
let activePingAnimTimer = null;

function clearPingAnimation() {
  if (activePingAnimFrame !== null) {
    cancelAnimationFrame(activePingAnimFrame);
    activePingAnimFrame = null;
  }
  if (activePingAnimTimer !== null) {
    clearTimeout(activePingAnimTimer);
    activePingAnimTimer = null;
  }
}

function syncPingPacketSvgBounds(svgEl) {
  if (!svgEl || !dom.canvas) return;
  const w = Math.max(1, dom.canvas.clientWidth || 800);
  const h = Math.max(1, dom.canvas.clientHeight || 500);
  svgEl.setAttribute("viewBox", `0 0 ${w} ${h}`);
}

function animatePacketDotAcrossHops(svgLayer, hops, { dotColor, trailColor, hopDurationMs = 520, onComplete }) {
  if (!svgLayer || hops.length === 0) {
    if (typeof onComplete === "function") onComplete();
    return;
  }

  syncPingPacketSvgBounds(svgLayer);
  let hopIndex = 0;

  function animateSingleHop() {
    if (hopIndex >= hops.length) {
      if (typeof onComplete === "function") onComplete();
      return;
    }

    const hop = hops[hopIndex];
    const x1 = Number(hop.from.x) || 0;
    const y1 = Number(hop.from.y) || 0;
    const x2 = Number(hop.to.x) || 0;
    const y2 = Number(hop.to.y) || 0;
    const startTime = performance.now();

    svgLayer.innerHTML = `
      <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${trailColor}" stroke-width="3.5" stroke-linecap="round" opacity="0.78" />
      <circle id="pingPacketDot" cx="${x1}" cy="${y1}" r="8" fill="${dotColor}" stroke="#0f172a" stroke-width="2.5" />
    `;

    const dotEl = svgLayer.querySelector("#pingPacketDot");
    if (dotEl) {
      dotEl.style.color = dotColor;
    }

    function step(now) {
      const elapsed = now - startTime;
      const rawT = Math.min(1, Math.max(0, elapsed / hopDurationMs));
      const easedT = rawT < 0.5
        ? 2 * rawT * rawT
        : 1 - Math.pow(-2 * rawT + 2, 2) / 2;

      const currX = x1 + (x2 - x1) * easedT;
      const currY = y1 + (y2 - y1) * easedT;

      if (dotEl) {
        dotEl.setAttribute("cx", String(currX));
        dotEl.setAttribute("cy", String(currY));
      }

      if (rawT < 1) {
        activePingAnimFrame = requestAnimationFrame(step);
      } else {
        activePingAnimFrame = null;
        hopIndex += 1;
        animateSingleHop();
      }
    }

    activePingAnimFrame = requestAnimationFrame(step);
  }

  animateSingleHop();
}

function animatePingVisualization(sourceNode, targetNode, result) {
  clearPingAnimation();

  ensurePingUiElements();
  const layer = document.getElementById("pingPacketLayer");
  if (!layer) return;

  const hops = getPingAnimationSequence(sourceNode, targetNode, result);
  if (hops.length === 0) {
    layer.innerHTML = "";
    return;
  }

  const reqColor = result.reachable ? "#22c55e" : "#ef4444";

  animatePacketDotAcrossHops(layer, hops, {
    dotColor: reqColor,
    trailColor: reqColor,
    hopDurationMs: 520,
    onComplete: () => {
      if (result.reachable) {
        const replyHops = [...hops].reverse().map(h => ({ from: h.to, to: h.from, link: h.link }));
        animatePacketDotAcrossHops(layer, replyHops, {
          dotColor: "#38bdf8",
          trailColor: "#38bdf8",
          hopDurationMs: 480,
          onComplete: () => {
            activePingAnimTimer = setTimeout(() => {
              layer.innerHTML = "";
            }, 500);
          }
        });
      } else {
        activePingAnimTimer = setTimeout(() => {
          layer.innerHTML = "";
        }, 800);
      }
    }
  });
}

function runInteractivePing(sourceNode, targetNode) {
  ensurePingUiElements();
  const banner = document.getElementById("pingResultBanner");
  const titleEl = document.getElementById("pingResultTitle");
  const pillEl = document.getElementById("pingResultPill");
  const metaEl = document.getElementById("pingResultMeta");
  const outEl = document.getElementById("pingResultOutput");

  const srcNet = sourceNode.type === "router"
    ? (resolveRouterTargetSubnet(sourceNode, targetNode, null) || getDevicePrimarySubnet(sourceNode))
    : getDevicePrimarySubnet(sourceNode);

  const dstNet = targetNode.type === "router"
    ? (resolveRouterTargetSubnet(targetNode, sourceNode, null) || getDevicePrimarySubnet(targetNode))
    : getDevicePrimarySubnet(targetNode);

  const srcDisplay = srcNet ? `${srcNet.ip}/${srcNet.prefix}` : (sourceNode.ip || "unassigned");
  const dstDisplay = dstNet ? `${dstNet.ip}/${dstNet.prefix}` : (targetNode.ip || "unassigned");

  if (!srcNet) {
    banner.className = "ping-result-banner fail";
    banner.dataset.pair = `${sourceNode.id}:${targetNode.id}`;
    titleEl.textContent = `${sourceNode.name} -> ${targetNode.name}`;
    pillEl.className = "ping-status-pill err";
    pillEl.textContent = "INVALID SOURCE IP";
    metaEl.textContent = `${sourceNode.name} requires a valid IPv4 address and subnet mask (or active router interface).`;
    outEl.textContent = `% Ping aborted: source ${sourceNode.name} (${srcDisplay}) has invalid IP/subnet.`;
    banner.classList.remove("hidden");
    exitPingMode(`Ping failed: ${sourceNode.name} has invalid IP/subnet. Ping mode exited.`);
    animatePingVisualization(sourceNode, targetNode, { reachable: false, pathLinks: [] });
    return;
  }

  if (!dstNet) {
    banner.className = "ping-result-banner fail";
    banner.dataset.pair = `${sourceNode.id}:${targetNode.id}`;
    titleEl.textContent = `${sourceNode.name} -> ${targetNode.name}`;
    pillEl.className = "ping-status-pill err";
    pillEl.textContent = "INVALID TARGET IP";
    metaEl.textContent = `${targetNode.name} requires a valid IPv4 address and subnet mask (or active router interface).`;
    outEl.textContent = `% Ping failed: target ${targetNode.name} (${dstDisplay}) is unreachable.`;
    banner.classList.remove("hidden");
    exitPingMode(`Ping failed: ${targetNode.name} has invalid IP/subnet. Ping mode exited.`);
    animatePingVisualization(sourceNode, targetNode, { reachable: false, pathLinks: [] });
    return;
  }

  const result = evaluateReachability(sourceNode, targetNode, dstNet.ip);
  banner.className = `ping-result-banner ${result.reachable ? "success" : "fail"}`;
  banner.dataset.pair = `${sourceNode.id}:${targetNode.id}`;
  titleEl.textContent = `${sourceNode.name} (${srcDisplay}) -> ${targetNode.name} (${dstDisplay})`;
  pillEl.className = `ping-status-pill ${result.reachable ? "ok" : "err"}`;
  pillEl.textContent = result.reachable ? "100% REACHABLE" : "0% UNREACHABLE";
  metaEl.textContent = result.reason;

  outEl.textContent = result.reachable
    ? [
        `Sending 5, 100-byte ICMP Echos to ${dstNet.ip} from ${srcNet.ip}:`,
        `!!!!!`,
        `Success rate is 100 percent (5/5), round-trip min/avg/max = 1/2/4 ms`
      ].join("\n")
    : [
        `Sending 5, 100-byte ICMP Echos to ${dstNet.ip} from ${srcNet.ip}:`,
        `U.U.U`,
        `Success rate is 0 percent (0/5)`
      ].join("\n");

  banner.classList.remove("hidden");
  exitPingMode(
    result.reachable
      ? `Ping ${sourceNode.name} (${srcDisplay}) -> ${targetNode.name} (${dstDisplay}): 100% (5/5) reachable.`
      : `Ping ${sourceNode.name} (${srcDisplay}) -> ${targetNode.name} (${dstDisplay}): 0% (0/5) unreachable (${result.reason}).`
  );
  animatePingVisualization(sourceNode, targetNode, result);
}

function ensurePingUiElements() {
  let pingBtn = document.getElementById("pingModeBtn");
  if (!pingBtn && dom.cableModeBtn?.parentElement) {
    pingBtn = document.createElement("button");
    pingBtn.id = "pingModeBtn";
    pingBtn.type = "button";
    pingBtn.className = "btn toolbar-btn";
    pingBtn.title = "Ping Mode";
    pingBtn.setAttribute("aria-label", "Ping Mode");
    pingBtn.setAttribute("aria-pressed", "false");
    pingBtn.innerHTML = `
      <svg class="toolbar-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="4" />
        <path d="M12 3v3M12 18v3M3 12h3M18 12h3" />
      </svg>
      <span>Ping Mode</span>
    `;
    dom.cableModeBtn.insertAdjacentElement("afterend", pingBtn);
  }

  if (pingBtn && !pingBtn.dataset.wired) {
    pingBtn.dataset.wired = "true";
    pingBtn.addEventListener("click", () => {
      if (typeof hideNoteContextMenu === "function") hideNoteContextMenu();
      state.pingMode = !state.pingMode;
      state.pendingPingFrom = null;
      if (state.pingMode) {
        state.cableMode = false;
        state.pendingLinkFrom = null;
        closeCablePicker();
        dom.cableModeBtn.classList.remove("active");
      }
      pingBtn.classList.toggle("active", state.pingMode);
      pingBtn.setAttribute("aria-pressed", String(state.pingMode));
      renderSelectionClasses();
      dom.statusText.textContent = state.pingMode
        ? "Ping mode active: click a source Router or Endpoint, then click a target Router or Endpoint."
        : "Ready - Drag nodes to move them around the workspace.";
    });
  }

  let packetLayer = document.getElementById("pingPacketLayer");
  if (!packetLayer && dom.canvas) {
    packetLayer = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    packetLayer.id = "pingPacketLayer";
    packetLayer.setAttribute("aria-hidden", "true");
    syncPingPacketSvgBounds(packetLayer);
    dom.canvas.appendChild(packetLayer);
  } else if (packetLayer) {
    syncPingPacketSvgBounds(packetLayer);
  }

  let banner = document.getElementById("pingResultBanner");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "pingResultBanner";
    banner.className = "ping-result-banner hidden";
    banner.innerHTML = `
      <div class="ping-result-header">
        <span id="pingResultTitle">Ping Result</span>
        <span id="pingResultPill" class="ping-status-pill"></span>
      </div>
      <div id="pingResultMeta" class="ping-result-meta"></div>
      <div id="pingResultOutput" class="ping-result-output"></div>
      <div class="ping-result-actions">
        <button id="pingAgainBtn" class="btn" type="button">Ping Again</button>
        <button id="closePingBannerBtn" class="btn" type="button">Dismiss</button>
      </div>
    `;
    dom.canvas.appendChild(banner);

    banner.addEventListener("pointerdown", e => e.stopPropagation());
    document.getElementById("closePingBannerBtn")?.addEventListener("click", () => {
      banner.classList.add("hidden");
    });
    document.getElementById("pingAgainBtn")?.addEventListener("click", () => {
      const pair = banner.dataset.pair;
      if (!pair) return;
      const [srcId, dstId] = pair.split(":");
      const src = state.nodes.find(n => n.id === srcId);
      const dst = state.nodes.find(n => n.id === dstId);
      if (src && dst) runInteractivePing(src, dst);
    });
  }
}