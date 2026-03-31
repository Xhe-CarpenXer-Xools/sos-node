// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.1.0 — Mesh Protocol (transport-agnostic)
//
// This module owns the peer-to-peer *protocol* — handshake, sync, gossip,
// ping/pong, peer-exchange — independently of the transport layer.
//
// It is used by BOTH:
//   • peer-manager.js  (Node ↔ Node, TCP)
//   • hub.js           (Node hub ↔ Browser, WebSocket)
//
// Any object that implements { send(obj), on('message'|'close'|'error') }
// can be plugged in — FramedSocket or FramedWS both qualify.
//
// Design: hub-and-spoke first, mesh-capable second.
//
//   [ Browser A ] \
//   [ Browser B ] ----> [ Node Hub ] <---- TCP peers / persistence
//   [ Browser C ] /
//
//   Optional:  Browser A <---> Browser B  (WebRTC mesh overlay, future)
// ══════════════════════════════════════════════════════════════════════════

import { EventEmitter }  from 'events';
import { CONFIG }        from '../core/config.js';
import { nodeState, sysLog } from '../core/state.js';
import { bloomFilter }   from './bloom-filter.js';
import { validateEvent } from '../features/events.js';
import { saveEventLog }  from '../core/storage.js';
import { replay }        from '../core/state.js';
import { makeHello, makeSyncRequest } from './transport.js';

// Re-export so callers import from one place
export { makeHello, makeSyncRequest };

// ── Global mesh event bus ─────────────────────────────────────────────────
// Consumers: CLI, hub, peer-manager
export const meshBus = new EventEmitter();
meshBus.setMaxListeners(200);

// ── Rate limiting ─────────────────────────────────────────────────────────

const _rl = new Map();
function rateLimit(key, max) {
  const now    = Date.now();
  const bucket = _rl.get(key) ?? { count: 0, ts: now };
  if (now - bucket.ts > 1000) { bucket.count = 0; bucket.ts = now; }
  bucket.count++;
  _rl.set(key, bucket);
  return bucket.count <= max;
}

// ── Peer registry ─────────────────────────────────────────────────────────
//
// nodeState.peers  (Map<peerId, PeerEntry>) — used for TCP Node peers
// meshPeers        (Map<peerId, PeerEntry>) — browser peers via WS
//
// Both maps share the same PeerEntry shape so broadcastAll() can fan out
// across both.

export const meshPeers = new Map();   // browserId → PeerEntry

function allPeers() {
  return [...nodeState.peers.values(), ...meshPeers.values()];
}

// ── Attach mesh protocol to any framed connection ────────────────────────
//
// Call this once per connection regardless of transport type.
// Returns the PeerEntry that was created.

export function attachMesh(peerId, framed, opts = {}) {
  const {
    host      = '?',
    port      = null,
    direction = 'inbound',  // 'inbound' | 'outbound'
    registry  = nodeState.peers,  // which map to register in
    onClose   = null,
  } = opts;

  const peer = {
    id:          peerId,
    host,
    port,
    socket:      framed,        // FramedSocket or FramedWS — same API
    did:         null,
    connected:   true,
    direction,
    transport:   framed.type,  // 'tcp' | 'ws'
    connectedAt: Date.now(),
    msgCount:    0,
  };

  registry.set(peerId, peer);
  meshBus.emit('peer:connect', peer);
  sysLog('MESH', `Connected: ${peerId} [${direction}/${framed.type}] peers=${allPeers().length}`);

  // ── Handshake ──────────────────────────────────────────────────────────
  if (nodeState.identity) {
    framed.send(makeHello({
      did:    nodeState.identity.did,
      pubHex: nodeState.keypair?.pubHex,
      port:   nodeState.myPort,
    }));
  }

  // ── Sync request: send our tip ─────────────────────────────────────────
  framed.send(makeSyncRequest(nodeState.log));

  // ── Message handler ────────────────────────────────────────────────────
  framed.on('message', async msg => {
    if (!rateLimit(peerId + ':msg', CONFIG.rateLimit.peerMsg)) return;
    peer.msgCount++;
    await handlePeerMessage(peer, msg, registry);
  });

  // ── Disconnect ─────────────────────────────────────────────────────────
  framed.on('close', () => {
    peer.connected = false;
    registry.delete(peerId);
    meshBus.emit('peer:disconnect', peer);
    sysLog('MESH', `Disconnected: ${peerId} peers=${allPeers().length}`);
    if (onClose) onClose(peer);
  });

  framed.on('error', err => {
    sysLog('MESH', `Error ${peerId}: ${err.message}`);
  });

  return peer;
}

// ── Unified message handler ───────────────────────────────────────────────

async function handlePeerMessage(peer, msg, registry) {
  if (!msg || typeof msg !== 'object' || !msg.type) return;

  switch (msg.type) {
    // ── hello ──────────────────────────────────────────────────────────
    case 'hello': {
      peer.did = msg.did ?? null;
      sysLog('MESH', `Hello from ${peer.id} [${peer.transport}] did=${msg.did?.slice(0, 20) ?? '?'}…`);
      meshBus.emit('peer:hello', peer);
      _exchangePeers(peer);
      break;
    }

    // ── event gossip ───────────────────────────────────────────────────
    case 'event': {
      const e = msg.event;
      if (!e?.cid) return;

      // Bloom dedup
      if (bloomFilter.has(e.cid)) { nodeState.bloomDeduped++; return; }
      if (nodeState.log.find(l => l.cid === e.cid)) {
        bloomFilter.add(e.cid); nodeState.bloomDeduped++; return;
      }

      if (!validateEvent(e)) {
        sysLog('SECURITY', `Quarantined invalid event from ${peer.id}`);
        return;
      }

      e._verified = true;
      nodeState.log.push(e);
      bloomFilter.add(e.cid);
      nodeState.state = replay(nodeState.log);
      nodeState.gossipCount++;
      saveEventLog(nodeState.log);

      sysLog('MESH', `Event: ${e.payload?.type} from ${(e.author ?? 'anon').slice(0, 16)}…`);
      meshBus.emit('event:received', e);

      // Fan-out to ALL peers (TCP + WS), excluding sender
      broadcastEvent(e, peer.id);
      break;
    }

    // ── sync_request ───────────────────────────────────────────────────
    case 'sync_request': {
      let events = nodeState.log;
      if (msg.from) {
        const idx = events.findIndex(e => e.cid === msg.from);
        if (idx !== -1) events = events.slice(idx + 1);
      }
      const batch = events.slice(-CONFIG.syncEventBatch);
      for (const e of batch) peer.socket.send({ type: 'event', event: e });
      peer.socket.send({ type: 'sync_complete', count: batch.length });
      sysLog('MESH', `Sync: sent ${batch.length} events → ${peer.id}`);
      break;
    }

    // ── sync_complete ──────────────────────────────────────────────────
    case 'sync_complete': {
      sysLog('MESH', `Sync complete from ${peer.id}: ${msg.count} events`);
      meshBus.emit('sync:complete', { peer, count: msg.count });
      break;
    }

    // ── peer_exchange ──────────────────────────────────────────────────
    case 'peer_exchange': {
      // Only act on TCP peer addresses — browsers can't accept TCP
      for (const { host, port, transport } of (msg.peers ?? [])) {
        if (transport === 'ws') continue;   // skip browser-only peers
        if (host && port) {
          meshBus.emit('peer:discovered', { host, port });
        }
      }
      break;
    }

    // ── ping / pong ────────────────────────────────────────────────────
    case 'ping': {
      peer.socket.send({ type: 'pong', ts: msg.ts });
      break;
    }
    case 'pong': {
      const rtt = Date.now() - (msg.ts ?? 0);
      sysLog('MESH', `Pong from ${peer.id}: RTT ${rtt}ms`);
      meshBus.emit('peer:pong', { peer, rtt });
      break;
    }

    // ── state_request (browser convenience) ────────────────────────────
    // Browser can ask for full derived state snapshot
    case 'state_request': {
      peer.socket.send({
        type:  'state_snapshot',
        state: nodeState.state,
        logLen: nodeState.log.length,
      });
      break;
    }
  }
}

// ── Broadcast to ALL connected peers (TCP + WS) ───────────────────────────

export function broadcastEvent(event, excludeId = null) {
  for (const peer of allPeers()) {
    if (peer.id === excludeId || !peer.connected) continue;
    peer.socket.send({ type: 'event', event });
    nodeState.gossipCount++;
  }
}

export function broadcastAll(msg, excludeId = null) {
  for (const peer of allPeers()) {
    if (peer.id === excludeId || !peer.connected) continue;
    peer.socket.send(msg);
  }
}

// ── Peer exchange ─────────────────────────────────────────────────────────

function _exchangePeers(toPeer) {
  const known = allPeers()
    .filter(p => p.id !== toPeer.id && p.connected)
    .slice(0, CONFIG.peerExchangeMax)
    .map(p => ({ host: p.host, port: p.port, transport: p.transport }));

  if (known.length > 0) {
    toPeer.socket.send({ type: 'peer_exchange', peers: known });
  }
}

// ── Ping all ──────────────────────────────────────────────────────────────

export function pingAll() {
  const ts = Date.now();
  for (const peer of allPeers()) {
    if (peer.connected) peer.socket.send({ type: 'ping', ts });
  }
}

// ── Metrics ───────────────────────────────────────────────────────────────

export function meshStats() {
  const tcp = [...nodeState.peers.values()].filter(p => p.connected).length;
  const ws  = [...meshPeers.values()].filter(p => p.connected).length;
  return { tcp, ws, total: tcp + ws };
}
