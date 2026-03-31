// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.1.0 — Hub (Node → Browser WebSocket Bridge)
//
// The Node peer acts as an "anchor peer":
//   • Always online — bootstrap, relay, persistence layer
//   • Accepts WebSocket connections from browser peers
//   • Each browser is treated as a first-class mesh peer
//   • Uses the same mesh.js protocol layer as TCP peers
//
// Architecture:
//
//   ┌─────────────┐  WS   ┌──────────────────────────────┐
//   │  Browser A  │──────▶│                              │
//   ├─────────────┤  WS   │   Hub (this file)            │
//   │  Browser B  │──────▶│   ws.WebSocketServer         │
//   ├─────────────┤  WS   │   ↓                          │
//   │  Browser C  │──────▶│   attachMesh(FramedWS)       │
//   └─────────────┘       │   ↓                          │  TCP
//                         │   mesh.js protocol layer  ◀──▶ other nodes
//                         └──────────────────────────────┘
//
// Transport independence: mesh.js doesn't care if the underlying socket is
// TCP (FramedSocket) or WebSocket (FramedWS) — it calls .send() either way.
// ══════════════════════════════════════════════════════════════════════════

import { WebSocketServer } from 'ws';
import { EventEmitter }    from 'events';
import { FramedWS }        from './transport.js';
import { attachMesh, meshPeers, meshBus, broadcastEvent } from './mesh.js';
import { nodeState, sysLog } from '../core/state.js';
import { CONFIG }            from '../core/config.js';

export const hubBus = new EventEmitter();
hubBus.setMaxListeners(100);

let _wss = null;

// ── Start the WebSocket hub ───────────────────────────────────────────────

/**
 * Start a WebSocket server that accepts browser peers.
 *
 * @param {number} wsPort  WebSocket port (default CONFIG.wsPort)
 * @param {object} opts    Optional: { path, maxBrowsers }
 * @returns {WebSocketServer}
 */
export function startHub(wsPort = CONFIG.wsPort, opts = {}) {
  const { path = '/', maxBrowsers = CONFIG.maxBrowserPeers } = opts;

  _wss = new WebSocketServer({ port: wsPort, path });

  _wss.on('listening', () => {
    sysLog('HUB', `WebSocket hub listening on ws://0.0.0.0:${wsPort}${path}`);
    hubBus.emit('hub:ready', { port: wsPort });
  });

  _wss.on('connection', (ws, req) => {
    if (meshPeers.size >= maxBrowsers) {
      sysLog('HUB', `Max browser peers reached (${maxBrowsers}) — rejecting`);
      ws.close(1013, 'Hub full');
      return;
    }

    const remoteAddr  = req.socket.remoteAddress ?? '?';
    const remotePort  = req.socket.remotePort    ?? 0;
    const peerId      = `ws:${remoteAddr}:${remotePort}`;
    const framed      = new FramedWS(ws, remoteAddr);

    sysLog('HUB', `Browser connecting: ${peerId}`);

    attachMesh(peerId, framed, {
      host:      remoteAddr,
      port:      remotePort,
      direction: 'inbound',
      registry:  meshPeers,          // browser peers go in meshPeers, not nodeState.peers
      onClose:   peer => {
        hubBus.emit('hub:browser:disconnect', peer);
      },
    });

    hubBus.emit('hub:browser:connect', { peerId, remoteAddr });
  });

  _wss.on('error', err => {
    sysLog('HUB', `WebSocket server error: ${err.message}`);
    hubBus.emit('hub:error', err);
  });

  // Relay mesh events to all browser peers (so browsers stay in sync
  // even if the event came from a TCP node peer)
  meshBus.on('event:received', event => {
    _relayToBrowsers(event);
  });

  return _wss;
}

// ── Relay an event to all connected browser peers ─────────────────────────

function _relayToBrowsers(event, excludeId = null) {
  for (const [id, peer] of meshPeers) {
    if (id === excludeId || !peer.connected) continue;
    peer.socket.send({ type: 'event', event });
  }
}

// ── Hub control API ───────────────────────────────────────────────────────

/** Send a message to one specific browser peer by id. */
export function sendToBrowser(peerId, msg) {
  const peer = meshPeers.get(peerId);
  if (peer?.connected) peer.socket.send(msg);
}

/** Broadcast a message to ALL browser peers. */
export function broadcastToBrowsers(msg, excludeId = null) {
  for (const [id, peer] of meshPeers) {
    if (id === excludeId || !peer.connected) continue;
    peer.socket.send(msg);
  }
}

/** Push a full state snapshot to all browsers (e.g. after a local event). */
export function pushStateSnapshot() {
  const snap = {
    type:   'state_snapshot',
    state:  nodeState.state,
    logLen: nodeState.log.length,
  };
  broadcastToBrowsers(snap);
}

/** Graceful shutdown. */
export function stopHub() {
  if (_wss) {
    _wss.close();
    _wss = null;
    sysLog('HUB', 'WebSocket hub stopped');
  }
}

/** Return live stats. */
export function hubStats() {
  return {
    browsers:   meshPeers.size,
    listening:  _wss !== null,
  };
}
