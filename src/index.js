#!/usr/bin/env node
// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.1.0 — Daemon Entry Point
//
// Hub-and-spoke architecture:
//   • TCP server  → Node ↔ Node mesh (unchanged from v9.0)
//   • WS hub      → Node ↔ Browser bridge (NEW)
//   • mesh.js     → shared protocol layer for both (NEW)
//
// Usage:
//   node src/index.js                        # node + CLI + WS hub
//   node src/index.js --port 8567            # custom TCP port
//   node src/index.js --ws-port 8569         # custom WS hub port
//   node src/index.js --no-hub               # TCP only, no browser support
//   node src/index.js --daemon               # headless
//   node src/index.js --connect host:port    # dial peer on start
//   node src/index.js --id-gen               # generate identity and exit
// ══════════════════════════════════════════════════════════════════════════

import { CONFIG, BOOT_LINES }  from './core/config.js';
import { nodeState, sysLog, replay } from './core/state.js';
import { buildMerkleRoot }     from './core/crypto.js';
import {
  initStorage, initShardIndex,
  loadEventLog, saveEventLog,
  loadKnownPeers,
}                              from './core/storage.js';
import { loadAndUnlockIdentity, generateIdentity } from './features/identity.js';
import { loadBlocks }          from './core/storage.js';
import { startTCPServer }      from './network/transport.js';
import { startDiscovery, getLocalIPs, stopDiscovery } from './network/discovery.js';
import { handleInbound, dialPeer, bootstrapPeers, peerBus } from './network/peer-manager.js';
import { startHub, stopHub, hubStats, hubBus } from './network/hub.js';
import { bloomFilter }         from './network/bloom-filter.js';
import { meshBus, meshStats }  from './network/mesh.js';
import CLI from './cli.js';

// ── CLI flags ─────────────────────────────────────────────────────────────

const argv    = process.argv.slice(2);
const getArg  = flag => { const i = argv.indexOf(flag); return i !== -1 ? argv[i + 1] : null; };
const hasFlag = flag => argv.includes(flag);

const PORT     = parseInt(getArg('--port'))    || CONFIG.defaultPort;
const WS_PORT  = parseInt(getArg('--ws-port')) || CONFIG.wsPort;
const DAEMON   = hasFlag('--daemon') || hasFlag('-d');
const CONNECT  = getArg('--connect');
const ID_GEN   = hasFlag('--id-gen');
const NO_DISC  = hasFlag('--no-discovery');
const NO_HUB   = hasFlag('--no-hub');
const VERBOSE  = hasFlag('--verbose') || hasFlag('-v');

// ── ANSI ──────────────────────────────────────────────────────────────────

const green  = s => `\x1b[32m${s}\x1b[0m`;
const cyan   = s => `\x1b[36m${s}\x1b[0m`;
const yellow = s => `\x1b[33m${s}\x1b[0m`;
const dim    = s => `\x1b[2m${s}\x1b[0m`;
const bold   = s => `\x1b[1m${s}\x1b[0m`;

// ── Boot ──────────────────────────────────────────────────────────────────

async function boot() {
  if (ID_GEN) {
    await generateIdentity();
    console.log(green('✓ Identity generated → ~/.sovereign-os/identity.json'));
    process.exit(0);
  }

  // 1. Header
  console.log('');
  console.log(bold(cyan('  ╔══════════════════════════════════════════════╗')));
  console.log(bold(cyan('  ║  SOVEREIGN OS v9.1.0                        ║')));
  console.log(bold(cyan('  ║  Node + Browser Hub                         ║')));
  console.log(bold(cyan('  ╚══════════════════════════════════════════════╝')));
  console.log('');

  for (const line of BOOT_LINES) {
    process.stdout.write(`  ${dim(line)}\n`);
    await sleep(DAEMON ? 0 : 14);
  }
  console.log('');

  // 2. Storage
  initStorage();
  initShardIndex();
  sysLog('KERNEL', 'Storage: ' + CONFIG.dataDir);

  // 3. Event log
  const savedLog     = loadEventLog();
  nodeState.log      = savedLog;
  nodeState.state    = replay(savedLog);
  sysLog('KERNEL', `Event log: ${savedLog.length} events`);

  // 4. Ledger
  nodeState.ledgerBlocks = loadBlocks();
  sysLog('KERNEL', `Ledger: ${nodeState.ledgerBlocks.length} blocks`);

  // 5. Identity
  const id = loadAndUnlockIdentity();
  if (!id) {
    console.log(yellow('  ⚠ No identity — generating ephemeral…'));
    await generateIdentity();
  }
  console.log(green(`  ✓ Identity: ${nodeState.identity.did.slice(0, 36)}…`));

  // 6. TCP server (Node ↔ Node)
  nodeState.myPort = PORT;
  try {
    nodeState.server = startTCPServer(PORT, fs => handleInbound(fs));
    console.log(green(`  ✓ TCP  peer server  → 0.0.0.0:${PORT}`));
    sysLog('NET', `TCP server: 0.0.0.0:${PORT}`);
  } catch (e) {
    console.error(`\x1b[31m  ✗ TCP server failed: ${e.message}\x1b[0m`);
    process.exit(1);
  }

  // 7. WebSocket hub (Node ↔ Browser)
  if (!NO_HUB) {
    try {
      startHub(WS_PORT);
      console.log(green(`  ✓ WS   browser hub  → ws://0.0.0.0:${WS_PORT}`));
      sysLog('HUB', `WS hub: 0.0.0.0:${WS_PORT}`);

      hubBus.on('hub:browser:connect', ({ peerId }) => {
        if (VERBOSE) console.log(dim(`  Browser connected: ${peerId}`));
      });
      hubBus.on('hub:browser:disconnect', peer => {
        if (VERBOSE) console.log(dim(`  Browser disconnected: ${peer.id}`));
      });
    } catch (e) {
      console.log(yellow(`  ⚠ WS hub failed (${e.message}) — browser peers disabled`));
      sysLog('HUB', `WS hub failed: ${e.message}`);
    }
  }

  // 8. mDNS discovery
  if (!NO_DISC) {
    startDiscovery(PORT, NO_HUB ? 0 : WS_PORT, async ({ host, port }) => {
      const peerId = `${host}:${port}`;
      if (!nodeState.peers.has(peerId) && nodeState.peers.size < CONFIG.maxPeers) {
        if (VERBOSE) console.log(dim(`  mDNS: ${peerId}`));
        await dialPeer(host, port).catch(() => {});
      }
    });
    console.log(green(`  ✓ mDNS discovery    → ${CONFIG.mdnsGroup}:${CONFIG.mdnsPort}`));
  }

  // 9. Bootstrap saved peers
  const known = loadKnownPeers();
  if (known.length) setTimeout(() => bootstrapPeers(), 1000);

  // 10. Explicit --connect
  if (CONNECT) {
    const [h, p] = CONNECT.includes(':') ? CONNECT.split(':') : [CONNECT, CONFIG.defaultPort];
    console.log(dim(`  Connecting to ${h}:${p}…`));
    setTimeout(() => dialPeer(h, parseInt(p)).catch(() => {}), 500);
  }

  // 11. Periodic maintenance
  setInterval(() => {
    // Archive
    if (nodeState.log.length > CONFIG.archiveThreshold) {
      const archived = nodeState.log.splice(0, nodeState.log.length - CONFIG.archiveKeep);
      nodeState.archiveMerkleRoots.push(buildMerkleRoot(archived.map(e => e.cid)));
      nodeState.archiveLog.push(...archived);
      saveEventLog(nodeState.log);
      sysLog('KERNEL', `Archived ${archived.length} events`);
    }
    // Bloom rotation
    if (nodeState.gossipCount > 0 && nodeState.gossipCount % 1000 === 0) {
      bloomFilter.rotate?.();
      sysLog('NET', 'Bloom filter rotated');
    }
  }, 60_000);

  // 12. Summary
  const ips = getLocalIPs();
  console.log('');
  console.log(bold('  ──────────────────────────────────────────────'));
  console.log(`  ${bold('Node ready')}  ${dim('tcp=' + PORT)}  ${dim('ws=' + (NO_HUB ? 'off' : WS_PORT))}`);
  if (ips.length) {
    console.log(`  ${dim('TCP:')}  ${ips.map(ip => cyan(ip + ':' + PORT)).join('  ')}`);
    if (!NO_HUB) {
      console.log(`  ${dim('WS: ')}  ${ips.map(ip => cyan('ws://' + ip + ':' + WS_PORT)).join('  ')}`);
    }
  }
  console.log(`  ${dim('Data:')} ${CONFIG.dataDir}`);
  console.log(bold('  ──────────────────────────────────────────────'));
  console.log('');

  sysLog('KERNEL', 'Boot complete');

  // 13. CLI or daemon
  if (!DAEMON) {
    const cli = new CLI();
    cli.start();
  } else {
    console.log(dim('  Daemon mode — SIGTERM to stop'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT',  () => shutdown('SIGINT'));
  }
}

// ── Graceful shutdown ─────────────────────────────────────────────────────

function shutdown(signal) {
  console.log(yellow(`\n  ${signal} — shutting down…`));
  sysLog('KERNEL', `Shutdown: ${signal}`);
  saveEventLog(nodeState.log);
  stopDiscovery();
  stopHub();
  if (nodeState.server) nodeState.server.close();
  for (const peer of nodeState.peers.values()) {
    try { peer.socket.destroy(); } catch {}
  }
  process.exit(0);
}

process.on('SIGINT',  () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', err => {
  console.error('\x1b[31m  ✗ Uncaught:', err.message, '\x1b[0m');
  if (VERBOSE) console.error(err.stack);
  sysLog('KERNEL', 'Uncaught: ' + err.message);
});
process.on('unhandledRejection', reason => {
  sysLog('KERNEL', 'Unhandled rejection: ' + String(reason));
});

// ── Utils ─────────────────────────────────────────────────────────────────

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

boot().catch(err => {
  console.error('\x1b[31m  Fatal:', err.message, '\x1b[0m');
  console.error(err.stack);
  process.exit(1);
});
