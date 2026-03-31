// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.1.0 — Peer Manager (TCP peers)
//
// Owns: TCP dial, reconnect-with-backoff, peer-exchange learning, bootstrap.
// Does NOT own: protocol messages — that lives in mesh.js.
//
// When a TCP connection is established (inbound or outbound), we call
// attachMesh() from mesh.js, which wires up the full protocol identically
// to how hub.js wires up WebSocket browser peers.
// ══════════════════════════════════════════════════════════════════════════

import { CONFIG }            from '../core/config.js';
import { nodeState, sysLog } from '../core/state.js';
import { connectTCP }        from './transport.js';
import { attachMesh, meshBus, broadcastEvent, pingAll, meshStats } from './mesh.js';
import { saveKnownPeers, loadKnownPeers } from '../core/storage.js';

// Re-export meshBus as peerBus for backward compat with cli.js / index.js
export const peerBus = meshBus;

// Re-export broadcastEvent so features/events.js import still works
export { broadcastEvent, pingAll };

// ── Inbound TCP connection ─────────────────────────────────────────────────

export function handleInbound(framedSocket) {
  const peerId = `${framedSocket.remoteAddress}:${framedSocket.remotePort}`;
  sysLog('NET', `Inbound TCP from ${peerId}`);

  attachMesh(peerId, framedSocket, {
    host:      framedSocket.remoteAddress,
    port:      framedSocket.remotePort,
    direction: 'inbound',
    registry:  nodeState.peers,
    onClose:   () => {},
  });
}

// ── Outbound TCP dial ──────────────────────────────────────────────────────

export async function dialPeer(host, port) {
  const peerId = `${host}:${port}`;
  if (nodeState.peers.has(peerId)) {
    sysLog('NET', `Already connected to ${peerId}`);
    return false;
  }

  sysLog('NET', `Dialing ${peerId}…`);
  try {
    const sock = await connectTCP(host, port);

    attachMesh(peerId, sock, {
      host,
      port,
      direction: 'outbound',
      registry:  nodeState.peers,
      onClose:   () => { _scheduleReconnect(host, port); },
    });

    _updateKnownAddrs(host, port);
    return true;
  } catch (e) {
    sysLog('NET', `Dial ${peerId} failed: ${e.message}`);
    _scheduleReconnect(host, port);
    return false;
  }
}

// ── Bootstrap from saved + seed peers ─────────────────────────────────────

export async function bootstrapPeers() {
  const known = loadKnownPeers();
  for (const { host, port } of known) {
    if (nodeState.peers.size >= CONFIG.maxPeers) break;
    await dialPeer(host, port).catch(() => {});
  }
  for (const addr of CONFIG.seedNodes) {
    const [h, p] = addr.split(':');
    if (h && p) await dialPeer(h, parseInt(p)).catch(() => {});
  }
}

// ── BFT stats ─────────────────────────────────────────────────────────────

export function updateBFTStats() {
  const { total } = meshStats();
  const n = total + 1;
  const f = Math.floor((n - 1) / 3);
  meshBus.emit('bft:update', { n, f });
  return { n, f };
}

// ── Private helpers ────────────────────────────────────────────────────────

function _updateKnownAddrs(host, port) {
  const addr = `${host}:${port}`;
  if (!nodeState.knownAddrs.has(addr)) {
    nodeState.knownAddrs.add(addr);
    saveKnownPeers([...nodeState.knownAddrs].map(a => {
      const [h, p] = a.split(':');
      return { host: h, port: parseInt(p) };
    }));
  }
}

const _reconnectTimers = new Map();

function _scheduleReconnect(host, port) {
  const key = `${host}:${port}`;
  if (_reconnectTimers.has(key)) return;

  let attempt = 0;

  const tryConnect = async () => {
    attempt++;
    const delay = Math.min(
      CONFIG.backoffBase * Math.pow(CONFIG.backoffFactor, attempt - 1),
      CONFIG.backoffMax,
    );
    sysLog('NET', `Reconnect ${key} attempt ${attempt} in ${Math.round(delay / 1000)}s`);

    const timer = setTimeout(async () => {
      _reconnectTimers.delete(key);
      const ok = await dialPeer(host, port);
      if (!ok && attempt < 10) {
        _reconnectTimers.set(key, setTimeout(tryConnect, delay));
      }
    }, delay);

    _reconnectTimers.set(key, timer);
  };

  tryConnect();
}

// Dial peers learned via peer_exchange
meshBus.on('peer:discovered', ({ host, port }) => {
  const id = `${host}:${port}`;
  if (!nodeState.peers.has(id) && nodeState.peers.size < CONFIG.maxPeers) {
    sysLog('NET', `Peer exchange: connecting to ${id}`);
    _updateKnownAddrs(host, port);
    setTimeout(() => dialPeer(host, port), 1000 + Math.random() * 3000);
  }
});
