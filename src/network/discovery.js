// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.1.0 — UDP mDNS-style Peer Discovery
//
// Announces this node's address on the LAN multicast group so peers
// can find each other without a central signaling server.
//
// Also announces the WebSocket hub port so browsers on the LAN can
// auto-discover the anchor node.
// ══════════════════════════════════════════════════════════════════════════

import dgram           from 'dgram';
import os              from 'os';
import { CONFIG }      from '../core/config.js';
import { nodeState, sysLog } from '../core/state.js';

const GROUP    = CONFIG.mdnsGroup;
const PORT     = CONFIG.mdnsPort;
const INTERVAL = CONFIG.mdnsInterval;

let _socket  = null;
let _timer   = null;

// ── Local IP detection ────────────────────────────────────────────────────

export function getLocalIPs() {
  const ifaces = os.networkInterfaces();
  const ips    = [];
  for (const list of Object.values(ifaces)) {
    for (const iface of list) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push(iface.address);
      }
    }
  }
  return ips;
}

// ── Start discovery ───────────────────────────────────────────────────────

/**
 * Start UDP multicast announce + listen.
 * @param {number} tcpPort   This node's TCP peer port
 * @param {number} wsPort    This node's WebSocket hub port (0 = not running)
 * @param {function} onPeer  Called with { host, port, wsPort } on peer discovery
 */
export function startDiscovery(tcpPort, wsPort = 0, onPeer = null) {
  _socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

  _socket.on('error', err => {
    sysLog('DISC', `UDP error: ${err.message}`);
    _socket.close();
  });

  _socket.on('message', (msg, rinfo) => {
    try {
      const ann = JSON.parse(msg.toString());
      if (ann.protocol !== CONFIG.protocol) return;
      if (ann.port === tcpPort && getLocalIPs().includes(rinfo.address)) return; // self

      sysLog('DISC', `Discovered: ${rinfo.address}:${ann.port} ws=${ann.wsPort ?? 0}`);
      if (onPeer) onPeer({ host: rinfo.address, port: ann.port, wsPort: ann.wsPort ?? 0 });
    } catch { /* ignore malformed */ }
  });

  _socket.bind(PORT, () => {
    try {
      _socket.addMembership(GROUP);
      _socket.setMulticastTTL(CONFIG.mdnsTTL);
    } catch (e) {
      sysLog('DISC', `Multicast join failed: ${e.message} — LAN discovery disabled`);
    }
  });

  // Announce immediately, then on interval
  const announce = () => _sendAnnounce(tcpPort, wsPort);
  announce();
  _timer = setInterval(announce, INTERVAL);

  sysLog('DISC', `mDNS discovery started — group=${GROUP}:${PORT} tcp=${tcpPort} ws=${wsPort || 'off'}`);
  return _socket;
}

export function stopDiscovery() {
  if (_timer)  { clearInterval(_timer); _timer = null; }
  if (_socket) { try { _socket.close(); } catch {} _socket = null; }
}

// ── Private ───────────────────────────────────────────────────────────────

function _sendAnnounce(tcpPort, wsPort) {
  if (!_socket) return;
  const ann = Buffer.from(JSON.stringify({
    protocol: CONFIG.protocol,
    port:     tcpPort,
    wsPort:   wsPort || undefined,
    did:      nodeState.identity?.did ?? null,
  }));
  _socket.send(ann, 0, ann.length, PORT, GROUP, err => {
    if (err) sysLog('DISC', `Announce failed: ${err.message}`);
  });
}
