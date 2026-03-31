// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.1.0 — Unified Transport
//
// Shared protocol layer used by BOTH the Node peer AND the WebSocket
// bridge that talks to browser peers.
//
// Exports two transport families — same message framing, same wire format:
//
//   TCP  (Node ↔ Node)   : FramedSocket wraps net.Socket with NDJSON
//   WS   (Node ↔ Browser): FramedWS     wraps ws.WebSocket with JSON
//
// Both emit the same events:
//   'message'  (parsed object)
//   'close'
//   'error'
//
// And expose the same API:
//   .send(obj)   → boolean
//   .destroy()
//   .remoteAddress / .remotePort  (where meaningful)
// ══════════════════════════════════════════════════════════════════════════

import net          from 'net';
import { EventEmitter } from 'events';
import { CONFIG }   from '../core/config.js';

const MAX_MSG = CONFIG.maxMessageSize;

// ── TCP transport (Node ↔ Node) ───────────────────────────────────────────

/**
 * Wraps a net.Socket with NDJSON framing.
 * Emits: 'message' (parsed obj), 'close', 'error'
 */
export class FramedSocket extends EventEmitter {
  constructor(socket) {
    super();
    this.socket  = socket;
    this.buffer  = '';
    this.closed  = false;
    this.type    = 'tcp';

    socket.setEncoding('utf8');
    socket.setNoDelay(true);
    socket.setTimeout(120_000);

    socket.on('data', chunk => {
      this.buffer += chunk;
      if (this.buffer.length > MAX_MSG) {
        this.buffer = '';
        this.emit('error', new Error('Message too large — buffer cleared'));
        return;
      }
      let nl;
      while ((nl = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (!line) continue;
        try { this.emit('message', JSON.parse(line)); } catch { /* ignore */ }
      }
    });

    socket.on('close',   ()  => { this.closed = true; this.emit('close'); });
    socket.on('timeout', ()  => { socket.destroy(); });
    socket.on('error',   err => { this.emit('error', err); });
  }

  send(obj) {
    if (this.closed || !this.socket.writable) return false;
    try {
      this.socket.write(JSON.stringify(obj) + '\n');
      return true;
    } catch { return false; }
  }

  destroy() {
    this.closed = true;
    this.socket.destroy();
  }

  get remoteAddress() { return this.socket.remoteAddress; }
  get remotePort()    { return this.socket.remotePort; }
}

/**
 * Start TCP server.  onConnection(framedSocket) per peer.
 * Returns net.Server.
 */
export function startTCPServer(port, onConnection) {
  const server = net.createServer(raw => {
    onConnection(new FramedSocket(raw));
  });

  server.listen(port, '0.0.0.0');
  server.on('error', err => {
    if (err.code === 'EADDRINUSE')
      throw new Error(`Port ${port} already in use — try --port`);
    throw err;
  });

  return server;
}

/**
 * Dial out to a TCP peer.
 * Returns Promise<FramedSocket>
 */
export function connectTCP(host, port, timeoutMs = CONFIG.connectTimeout) {
  return new Promise((resolve, reject) => {
    const raw   = new net.Socket();
    const timer = setTimeout(() => {
      raw.destroy();
      reject(new Error(`Connection to ${host}:${port} timed out`));
    }, timeoutMs);

    raw.connect(port, host, () => {
      clearTimeout(timer);
      resolve(new FramedSocket(raw));
    });

    raw.on('error', err => { clearTimeout(timer); reject(err); });
  });
}

// ── WebSocket transport (Node hub ↔ Browser peers) ────────────────────────

/**
 * Wraps a ws.WebSocket (server-side) with the same interface as FramedSocket.
 * Used by hub.js to talk to browser clients.
 *
 * Emits: 'message' (parsed obj), 'close', 'error'
 */
export class FramedWS extends EventEmitter {
  constructor(ws, remoteAddr = '?') {
    super();
    this.ws     = ws;
    this.closed = false;
    this.type   = 'ws';
    this._addr  = remoteAddr;

    ws.on('message', raw => {
      if (this.closed) return;
      try {
        const msg = JSON.parse(raw.toString());
        this.emit('message', msg);
      } catch { /* ignore malformed */ }
    });

    ws.on('close', () => {
      this.closed = true;
      this.emit('close');
    });

    ws.on('error', err => {
      this.emit('error', err);
    });
  }

  send(obj) {
    if (this.closed || this.ws.readyState !== 1 /* OPEN */) return false;
    try {
      this.ws.send(JSON.stringify(obj));
      return true;
    } catch { return false; }
  }

  destroy() {
    this.closed = true;
    try { this.ws.terminate(); } catch { /* ignore */ }
  }

  get remoteAddress() { return this._addr; }
  get remotePort()    { return null; }
}

// ── Protocol helpers (shared by both families) ────────────────────────────

/**
 * Build a standard hello message.
 * Used identically over TCP and WS.
 */
export function makeHello({ did, pubHex, port, protocol }) {
  return {
    type:     'hello',
    protocol: protocol ?? CONFIG.protocol,
    did:      did  ?? null,
    pubHex:   pubHex ?? null,
    port:     port  ?? null,
  };
}

/**
 * Build a sync_request from the tip of a local event log.
 */
export function makeSyncRequest(log) {
  const lastCid = log.length ? log[log.length - 1].cid : null;
  return { type: 'sync_request', from: lastCid };
}
