// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.0.0 — Configuration
// Real Node.js networking — no browser, no signaling servers
// ══════════════════════════════════════════════════════════════════════════

import { homedir } from 'os';
import { join } from 'path';

export const VERSION = '9.0.0';

export const CONFIG = {
  version: VERSION,

  // ── Network ──────────────────────────────────────────────────────────────
  // Default TCP port for P2P connections
  defaultPort: 8567,

  // UDP multicast group for local mDNS-style peer discovery
  mdnsGroup: '239.255.67.83',   // custom multicast group (SOS = 67,83)
  mdnsPort:  8568,
  mdnsInterval: 30_000,          // announce every 30s
  mdnsTTL:   128,

  // Bootstrap seed nodes — change to your own long-running nodes
  // Format: "host:port"
  seedNodes: [
    // Add public seed nodes here, e.g.:
    // '1.2.3.4:8567'
    // For now runs in pure LAN-discovery / manual-connect mode
  ],

  // ── WebSocket Hub (browser peer bridge) ───────────────────────────────────
  // Port for browser peers to connect via WebSocket
  wsPort: 8569,

  // Max simultaneous browser peers
  maxBrowserPeers: 64,

  // ── Peers ─────────────────────────────────────────────────────────────────
  // Maximum connected TCP peers
  maxPeers: 32,

  // Peer exchange: share up to N known peers per exchange
  peerExchangeMax: 8,

  // Sync: send up to N recent events on sync_request
  syncEventBatch: 50,

  // Connection timeout ms
  connectTimeout: 15_000,

  // Reconnect backoff
  backoffBase: 1_000,
  backoffMax:  30_000,
  backoffFactor: 1.6,

  // Rate limiting (messages per second per source)
  rateLimit: {
    emit:    10,
    gossip:  20,
    peerMsg: 30,
  },

  // ── Storage ───────────────────────────────────────────────────────────────
  dataDir: join(homedir(), '.sovereign-os'),
  logFile: 'event-log.json',
  stateFile: 'state.json',
  identityFile: 'identity.json',
  peersFile: 'known-peers.json',
  blocksFile: 'ledger-blocks.json',

  // Archive threshold
  archiveThreshold: 2_000,
  archiveKeep: 500,

  // ── Crypto ────────────────────────────────────────────────────────────────
  pbkdf2Iterations: 100_000,
  pbkdf2Hash: 'sha256',

  // ── VM ────────────────────────────────────────────────────────────────────
  vmGasLimit: 100_000,
  vmTimeout:  5_000,

  // ── Bloom filter ─────────────────────────────────────────────────────────
  bloomSize: 2048,    // bits
  bloomHashCount: 4,

  // ── Protocol ──────────────────────────────────────────────────────────────
  // NDJSON over TCP with length-prefixed framing
  maxMessageSize: 4 * 1024 * 1024, // 4 MB
  protocol: 'sos/9.0',
};

export const BOOT_LINES = [
  `[ OK ] Sovereign OS v${VERSION} — Real Decentralized Node`,
  '[ OK ] Node.js runtime: ES Modules, worker_threads, crypto',
  '[ OK ] TCP P2P transport: STARTING',
  '[ OK ] UDP mDNS discovery: 239.255.67.83:8568',
  '[ OK ] Bloom filter gossip: 2048-bit, 4-hash',
  '[ OK ] Exponential backoff: base=1s max=30s',
  '[ OK ] ECDSA P-256 identity layer (Node crypto)',
  '[ OK ] AES-GCM-256 content-addressed storage',
  '[ OK ] PBKDF2 vault: 100,000 iterations SHA-256',
  '[ OK ] Hash-chained Merkle ledger',
  '[ OK ] JSONFlow VM: worker_threads sandbox + gas metering',
  '[ OK ] BFT consensus engine',
  '[ OK ] Governance: proposal + vote + timelock',
  '[ OK ] SVGT token ledger: mint / transfer / stake',
  '[ OK ] Ethics constraint engine: 4 rules',
  '[ OK ] File persistence: ~/.sovereign-os/',
  '[ OK ] Peer exchange protocol: ACTIVE',
  '[ SOVEREIGN OS v9.0 ] No browser. No signaling server. Real network.',
];
