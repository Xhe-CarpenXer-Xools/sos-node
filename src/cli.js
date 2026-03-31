// ══════════════════════════════════════════════════════════════════════════
// SOVEREIGN OS v9.0.0 — Interactive CLI
// Full readline-based terminal interface replacing the browser UI
// ══════════════════════════════════════════════════════════════════════════

import readline from 'readline';
import { nodeState, sysLog, computeGini } from './core/state.js';
import { sha256, buildMerkleRoot }         from './core/crypto.js';
import { generateIdentity, loadAndUnlockIdentity, splitKey, recoverKey } from './features/identity.js';
import { emitEvent }   from './features/events.js';
import { dialPeer, bootstrapPeers, pingAll, peerBus, updateBFTStats } from './network/peer-manager.js';
import { vmExecute, vmKill, vmIsRunning }  from './features/vm.js';
import { submitTx, sealBlock, chainSummary, verifyMerkleProof } from './features/ledger.js';
import { mintTokens, transferTokens, stakeTokens, unstakeTokens, claimYield, tokenSummary } from './features/tokens.js';
import { createProposal, castVote, listProposals, executeProposal } from './features/governance.js';
import { shardPut, shardGet, shardList, shardStats, shardDelete } from './core/storage.js';
import { bloomFilter } from './network/bloom-filter.js';
import { getLocalIPs } from './network/discovery.js';
import { checkEthics, applyEthicsCheck }  from './core/ethics.js';
import { CONFIG }       from './core/config.js';
import { hubStats }     from './network/hub.js';
import { meshStats, meshPeers } from './network/mesh.js';

// ── ANSI color helpers ────────────────────────────────────────────────────

const C = {
  reset:  '\x1b[0m',
  bold:   '\x1b[1m',
  dim:    '\x1b[2m',
  cyan:   '\x1b[36m',
  green:  '\x1b[32m',
  yellow: '\x1b[33m',
  red:    '\x1b[31m',
  blue:   '\x1b[34m',
  magenta:'\x1b[35m',
  white:  '\x1b[37m',
  bgDark: '\x1b[40m',
};

const c = (color, str) => `${C[color]}${str}${C.reset}`;
const bold    = str => c('bold', str);
const cyan    = str => c('cyan', str);
const green   = str => c('green', str);
const yellow  = str => c('yellow', str);
const red     = str => c('red', str);
const dim     = str => c('dim', str);
const magenta = str => c('magenta', str);

// ── Print helpers ─────────────────────────────────────────────────────────

function print(msg = '')       { process.stdout.write(msg + '\n'); }
function printHr(ch = '─', n = 60) { print(dim(ch.repeat(n))); }
function printKV(k, v, w = 20) {
  print(`  ${cyan(k.padEnd(w))} ${v}`);
}

function printTable(headers, rows, widths) {
  const w = widths || headers.map(() => 16);
  const header = headers.map((h, i) => bold(h.padEnd(w[i])).slice(0, w[i] + 10)).join('  ');
  print('  ' + header);
  printHr('─', w.reduce((s, x) => s + x + 2, 0));
  for (const row of rows) {
    const line = row.map((cell, i) => {
      const s = String(cell ?? '');
      return (s.length > w[i] ? s.slice(0, w[i] - 1) + '…' : s.padEnd(w[i]));
    }).join('  ');
    print('  ' + line);
  }
}

// ── CLI class ─────────────────────────────────────────────────────────────

export class CLI {
  constructor() {
    this.rl = null;
    this.running = false;
    this.history = [];
    this.prompt = `${cyan('sovereign')}${dim('>')} `;
  }

  start() {
    this.running = true;

    this.rl = readline.createInterface({
      input:  process.stdin,
      output: process.stdout,
      prompt: this.prompt,
      completer: line => this._completer(line),
    });

    this.rl.on('line', async line => {
      const trimmed = line.trim();
      if (trimmed) {
        this.history.push(trimmed);
        this.rl.pause();
        try {
          await this._dispatch(trimmed);
        } catch (e) {
          print(red(`Error: ${e.message}`));
        }
        this.rl.resume();
      }
      this.rl.prompt();
    });

    this.rl.on('close', () => {
      print('\n' + dim('Sovereign node shutting down…'));
      process.exit(0);
    });

    // Subscribe to peer events and print them inline
    peerBus.on('peer:connect',    p => this._notify(green(`⟷ Peer connected: ${p.id}`)));
    peerBus.on('peer:disconnect', p => this._notify(yellow(`⊘ Peer dropped: ${p.id}`)));
    peerBus.on('event:received',  e => this._notify(dim(`↓ Remote event: ${e.payload?.type} from ${(e.author||'?').slice(0,16)}`)));
    peerBus.on('sync:complete',   x => this._notify(cyan(`↺ Sync: ${x.count} events from ${x.peer.id}`)));

    this._printBanner();
    this.rl.prompt();
  }

  _notify(msg) {
    if (!this.running) return;
    process.stdout.write('\r\x1b[K');     // clear current line
    print(msg);
    this.rl.prompt(true);
  }

  _completer(line) {
    const completions = Object.keys(COMMANDS).concat(ALIASES);
    const hits = completions.filter(c => c.startsWith(line.toLowerCase()));
    return [hits.length ? hits : completions, line];
  }

  async _dispatch(raw) {
    const parts   = raw.match(/(?:[^\s"]+|"[^"]*")+/g) || [];
    const cmd     = parts[0]?.toLowerCase();
    const args    = parts.slice(1).map(a => a.replace(/^"|"$/g, ''));

    const handler = COMMANDS[cmd] || COMMANDS[ALIAS_MAP[cmd]];
    if (!handler) {
      print(red(`Unknown command: ${cmd}`) + dim('  (type help for commands)'));
      return;
    }
    await handler(args, this);
  }

  _printBanner() {
    print('');
    printHr('═');
    print(bold(cyan('  SOVEREIGN OS v9.0.0')) + dim(' — Real Decentralized Node'));
    printHr('─');
    const id   = nodeState.identity?.did?.slice(0, 32) + '…' || dim('none');
    const port = nodeState.myPort || CONFIG.defaultPort;
    const ips  = getLocalIPs().join(', ') || 'none';
    printKV('DID',       id);
    printKV('Listen',    `0.0.0.0:${port}`);
    printKV('LAN IPs',   ips);
    printKV('Peers',     nodeState.peers.size);
    printKV('Events',    nodeState.log.length);
    printHr('─');
    print(dim('  type ') + cyan('help') + dim(' for all commands'));
    printHr('═');
    print('');
  }
}

// ── Command handlers ──────────────────────────────────────────────────────

const COMMANDS = {

  // ── Help ────────────────────────────────────────────────────────────────

  help: async (args) => {
    const topic = args[0];
    if (topic && HELP_TOPICS[topic]) {
      print('');
      print(bold(cyan(`  ${topic.toUpperCase()}`)));
      printHr();
      HELP_TOPICS[topic].forEach(line => print('  ' + line));
      print('');
      return;
    }
    print('');
    print(bold('  SOVEREIGN OS — Commands'));
    printHr();
    const groups = [
      ['identity',   'id-gen, id-show, vault-wrap, key-split, key-recover'],
      ['network',    'connect, peers, ping, bootstrap, status'],
      ['events',     'emit, log, replay'],
      ['storage',    'shard-put, shard-get, shard-ls, shard-rm, shard-stats'],
      ['ledger',     'tx, seal, chain, merkle-proof'],
      ['tokens',     'mint, transfer, stake, unstake, yield, balances'],
      ['governance', 'propose, vote, proposals, exec-proposal'],
      ['vm',         'vm-run, vm-kill, vm-receipts'],
      ['ethics',     'ethics'],
      ['system',     'status, syslog, bloomreset, uptime, clear, exit'],
    ];
    for (const [g, cmds] of groups) {
      print(`  ${bold(cyan(g.padEnd(14)))} ${dim(cmds)}`);
    }
    printHr();
    print(dim('  help <group>  for detailed usage'));
    print('');
  },

  // ── Identity ─────────────────────────────────────────────────────────────

  'id-gen': async (args) => {
    const password = args[0] || null;
    const id = await generateIdentity(password);
    print('');
    print(green('  ✓ Identity generated'));
    printKV('DID',    id.did);
    printKV('PubKey', id.pubHex.slice(0, 32) + '…');
    if (password) printKV('Vault', yellow('encrypted (password protected)'));
    else          printKV('Vault', dim('plaintext (no password)'));
    print('');
  },

  'id-show': async () => {
    const id = nodeState.identity;
    if (!id) { print(red('  No identity. Run id-gen first.')); return; }
    print('');
    printKV('DID',     id.did);
    printKV('PubKey',  id.pubHex.slice(0, 48) + '…');
    printKV('Created', new Date(id.created).toISOString());
    printKV('Vault',   id.vaultWrapped ? yellow('encrypted') : dim('plaintext'));
    printKV('Signing', nodeState.keypair ? green('READY') : red('LOCKED (need password)'));
    print('');
  },

  'vault-wrap': async (args) => {
    if (!args[0]) { print(red('  Usage: vault-wrap <password>')); return; }
    if (!nodeState.keypair) { print(red('  No keypair loaded')); return; }
    const { wrapKeyWithVault } = await import('./core/crypto.js');
    const { saveIdentity }     = await import('./core/storage.js');
    const wrapped = wrapKeyWithVault(nodeState.keypair.privHex, args[0]);
    nodeState.identity.vaultWrapped = wrapped;
    nodeState.identity.privHex      = null;
    saveIdentity(nodeState.identity);
    print(green('  ✓ Private key vault-wrapped and removed from plaintext storage'));
  },

  'key-split': async (args) => {
    const n = parseInt(args[0]) || 3;
    const m = parseInt(args[1]) || 5;
    if (!nodeState.keypair) { print(red('  No keypair loaded')); return; }
    const shards = splitKey(nodeState.keypair.privHex, n, m);
    print('');
    print(bold(`  Key split ${n}-of-${m} shards:`));
    shards.forEach((s, i) => printKV(`Shard ${i+1}`, s.slice(0, 32) + '…'));
    print(yellow('\n  ⚠ Distribute shards to trusted peers. All shards shown once only.'));
    print('');
  },

  'key-recover': async (args) => {
    if (args.length < 2) { print(red('  Usage: key-recover <shard1> <shard2> ...')); return; }
    const recovered = recoverKey(args);
    print(green(`  ✓ Recovered key: ${recovered.slice(0, 32)}…`));
  },

  // ── Network ───────────────────────────────────────────────────────────────

  connect: async (args) => {
    if (!args[0]) { print(red('  Usage: connect <host:port> or connect <host> <port>')); return; }
    let host, port;
    if (args[0].includes(':')) {
      [host, port] = args[0].split(':');
      port = parseInt(port);
    } else {
      host = args[0];
      port = parseInt(args[1]) || CONFIG.defaultPort;
    }
    print(cyan(`  Dialing ${host}:${port}…`));
    const ok = await dialPeer(host, port);
    if (ok) print(green(`  ✓ Connected to ${host}:${port}`));
    else    print(red(`  ✗ Could not connect (will retry)`));
  },

  peers: async () => {
    const peers = [...nodeState.peers.values()];
    print('');
    if (!peers.length) {
      print(dim('  No connected peers. Use connect <host:port> or wait for mDNS discovery.'));
      print('');
      return;
    }
    print(bold(`  Connected Peers (${peers.length})`));
    printHr();
    printTable(
      ['Peer ID', 'DID', 'Dir', 'Msgs', 'Since'],
      peers.map(p => [
        p.id,
        p.did ? p.did.slice(0, 18) + '…' : dim('—'),
        p.direction,
        p.msgCount,
        timeAgo(p.connectedAt),
      ]),
      [22, 22, 8, 6, 12]
    );
    const { n, f } = updateBFTStats();
    print('');
    printKV('BFT N', n + ' nodes');
    printKV('BFT f', f + ' fault tolerance');
    print('');
  },

  browsers: async () => {
    const browsers = [...meshPeers.values()];
    print('');
    if (!browsers.length) {
      print(dim('  No browser peers connected. Browsers connect via ws://localhost:' + CONFIG.wsPort));
      print('');
      return;
    }
    print(bold('  Connected Browser Peers (' + browsers.length + ')'));
    printHr();
    printTable(
      ['Peer ID', 'DID', 'Msgs', 'Since'],
      browsers.map(p => [
        p.id,
        p.did ? p.did.slice(0, 20) + '...' : '---',
        p.msgCount,
        timeAgo(p.connectedAt),
      ]),
      [24, 24, 6, 12]
    );
    print('');
  },

  ping: async () => {
    pingAll();
    print(cyan('  Ping sent to all peers'));
  },

  bootstrap: async () => {
    print(cyan('  Bootstrapping from known peers…'));
    await bootstrapPeers();
    print(green(`  ✓ Bootstrap done. Peers: ${nodeState.peers.size}`));
  },

  // ── Events ────────────────────────────────────────────────────────────────

  emit: async (args) => {
    if (args.length < 2) { print(red('  Usage: emit <type> <json-data>')); return; }
    const type = args[0];
    let data;
    try { data = JSON.parse(args.slice(1).join(' ')); }
    catch { data = { text: args.slice(1).join(' ') }; }

    const { violations } = applyEthicsCheck(JSON.stringify(data), type);
    if (violations > 0) print(yellow(`  ⚠ Ethics: ${violations} constraint(s) flagged`));

    const event = await emitEvent(type, data);
    print(green(`  ✓ Event emitted: ${event.cid.slice(0, 16)}…`));
  },

  log: async (args) => {
    const n   = parseInt(args[0]) || 10;
    const events = nodeState.log.slice(-n);
    print('');
    print(bold(`  Event Log (last ${events.length} of ${nodeState.log.length})`));
    printHr();
    for (const e of events) {
      const ts  = new Date(e.ts).toISOString().slice(11, 19);
      const src = e._verified ? cyan('peer') : green('self');
      print(`  ${dim(ts)} ${src} ${bold(e.payload.type.padEnd(18))} ${dim(e.cid.slice(0, 12))}…`);
    }
    print('');
    printKV('Total events', nodeState.log.length);
    printKV('Gossip count', nodeState.gossipCount);
    printKV('Bloom deduped', nodeState.bloomDeduped);
    print('');
  },

  replay: async () => {
    const { replay } = await import('./core/state.js');
    nodeState.state = replay(nodeState.log);
    print(green(`  ✓ State replayed from ${nodeState.log.length} events`));
    printKV('Messages',  nodeState.state.messages.length);
    printKV('Tokens',    Object.keys(nodeState.state.tokens).length + ' holders');
    printKV('Proposals', Object.keys(nodeState.state.proposals).length);
    printKV('Tx count',  nodeState.state.txCount);
  },

  // ── Storage ───────────────────────────────────────────────────────────────

  'shard-put': async (args) => {
    if (!args[0]) { print(red('  Usage: shard-put <data>')); return; }
    const data = args.join(' ');
    const cid  = shardPut(data);
    print(green(`  ✓ Shard stored CID: ${cid}`));
  },

  'shard-get': async (args) => {
    if (!args[0]) { print(red('  Usage: shard-get <cid>')); return; }
    const data = shardGet(args[0]);
    if (data === null) print(red('  ✗ CID not found'));
    else { print(green('  ✓ Retrieved:')); print('  ' + JSON.stringify(data)); }
  },

  'shard-ls': async () => {
    const cids = shardList();
    print('');
    if (!cids.length) { print(dim('  No shards stored.')); print(''); return; }
    print(bold(`  Shards (${cids.length})`));
    printHr();
    cids.forEach((cid, i) => print(`  ${dim(String(i+1).padStart(3))}  ${cid}`));
    print('');
  },

  'shard-rm': async (args) => {
    if (!args[0]) { print(red('  Usage: shard-rm <cid>')); return; }
    shardDelete(args[0]);
    print(green('  ✓ Shard deleted'));
  },

  'shard-stats': async () => {
    const s = shardStats();
    print('');
    printKV('Shard count', s.count);
    printKV('Total size',  formatBytes(s.bytes));
    print('');
  },

  // ── Ledger ────────────────────────────────────────────────────────────────

  tx: async (args) => {
    if (args.length < 2) { print(red('  Usage: tx <TRANSFER|MINT|STAKE|NOTE> <json-data>')); return; }
    const type = args[0].toUpperCase();
    let data;
    try { data = JSON.parse(args.slice(1).join(' ')); }
    catch { data = { note: args.slice(1).join(' ') }; }
    const tx = submitTx(type, data);
    print(green(`  ✓ Tx queued: ${tx.id.slice(0, 16)}… [${type}]`));
    print(dim(`  (${nodeState.pendingTxs.length} pending — run seal to commit)`));
  },

  seal: async () => {
    if (!nodeState.pendingTxs.length) { print(yellow('  No pending transactions')); return; }
    const block = await sealBlock();
    print(green(`  ✓ Block #${block.index} sealed`));
    printKV('Hash',        block.hash.slice(0, 32) + '…');
    printKV('Merkle root', block.merkleRoot.slice(0, 32) + '…');
    printKV('Txs',         block.txCount);
    printKV('PrevHash',    block.prevHash.slice(0, 32) + '…');
  },

  chain: async () => {
    const s = chainSummary();
    const blocks = nodeState.ledgerBlocks;
    print('');
    print(bold('  Ledger Chain'));
    printHr();
    printKV('Height',   s.height);
    printKV('Tip hash', s.tip ? s.tip + '…' : dim('none'));
    printKV('Total txs', s.totalTxs);
    if (blocks.length) {
      print('');
      print(bold('  Recent blocks:'));
      for (const b of blocks.slice(-5).reverse()) {
        print(`  ${cyan('#' + b.index)} ${dim(b.hash.slice(0,16))}… ${b.txCount}txs ${dim(new Date(b.ts).toISOString().slice(0,19))}`);
      }
    }
    print('');
  },

  'merkle-proof': async (args) => {
    if (args.length < 2) { print(red('  Usage: merkle-proof <block-index> <tx-index>')); return; }
    const result = verifyMerkleProof(parseInt(args[0]), parseInt(args[1]));
    if (!result) { print(red('  Block not found')); return; }
    print('');
    printKV('Valid',      result.isValid ? green('✓ YES') : red('✗ NO'));
    printKV('Block root', result.blockRoot.slice(0, 32) + '…');
    printKV('Proof steps', result.proof?.length || 0);
    print('');
  },

  // ── Tokens ────────────────────────────────────────────────────────────────

  mint: async (args) => {
    if (args.length < 2) { print(red('  Usage: mint <did> <amount>')); return; }
    const did    = args[0];
    const amount = parseFloat(args[1]);
    await mintTokens(did, amount);
    print(green(`  ✓ Minted ${amount} SVGT → ${did.slice(0, 24)}…`));
  },

  transfer: async (args) => {
    if (args.length < 3) { print(red('  Usage: transfer <from-did> <to-did> <amount>')); return; }
    const [from, to] = [args[0], args[1]];
    const amount = parseFloat(args[2]);
    await transferTokens(from, to, amount);
    print(green(`  ✓ Transferred ${amount} SVGT`));
  },

  stake: async (args) => {
    if (args.length < 2) { print(red('  Usage: stake <did> <amount>')); return; }
    const did    = args[0];
    const amount = parseFloat(args[1]);
    await stakeTokens(did, amount);
    print(green(`  ✓ Staked ${amount} SVGT`));
  },

  unstake: async (args) => {
    if (args.length < 2) { print(red('  Usage: unstake <did> <amount>')); return; }
    await unstakeTokens(args[0], parseFloat(args[1]));
    print(green('  ✓ Unstaked'));
  },

  yield: async (args) => {
    const did = args[0] || nodeState.identity?.did;
    if (!did) { print(red('  No DID provided')); return; }
    const event = await claimYield(did);
    print(green(`  ✓ Yield claimed`));
  },

  balances: async () => {
    const s = tokenSummary();
    print('');
    print(bold('  SVGT Token Summary'));
    printHr();
    printKV('Total supply', s.totalSupply);
    printKV('Staked',       s.totalStaked);
    printKV('Circulating',  s.circulating);
    printKV('Holders',      s.holders);
    printKV('Gini coeff',   s.gini + ' ' + (parseFloat(s.gini) < 0.3 ? green('(fair)') : yellow('(unequal)')));
    if (s.balances.length) {
      print('');
      print(bold('  Balances:'));
      printTable(
        ['DID', 'Balance', 'Staked'],
        s.balances.slice(0, 10).map(b => [b.did, b.balance, b.stake]),
        [28, 10, 10]
      );
    }
    if (s.channels.length) {
      print('');
      print(bold('  Payment Channels:'));
      s.channels.forEach(ch =>
        print(`  ${dim(ch.id)}  peer=${ch.peer}  bal=${ch.balance}/${ch.deposit}`)
      );
    }
    print('');
  },

  // ── Governance ────────────────────────────────────────────────────────────

  propose: async (args) => {
    if (args.length < 2) {
      print(red('  Usage: propose <type> <title> [description]'));
      print(dim('  Types: Parameter Upgrade Treasury Text'));
      return;
    }
    const type  = args[0];
    const title = args[1];
    const desc  = args.slice(2).join(' ');
    const event = await createProposal({ title, type, description: desc });
    print(green(`  ✓ Proposal created: ${event.cid.slice(0, 16)}…`));
  },

  vote: async (args) => {
    if (args.length < 2) { print(red('  Usage: vote <proposal-id> <yes|no|abs>')); return; }
    await castVote(args[0], args[1]);
    print(green(`  ✓ Vote cast: ${args[1]} on ${args[0].slice(0, 16)}…`));
  },

  proposals: async () => {
    const list = listProposals();
    print('');
    if (!list.length) { print(dim('  No proposals. Use propose to create one.')); print(''); return; }
    print(bold(`  Governance Proposals (${list.length})`));
    printHr();
    for (const p of list) {
      const statusColor = p.status === 'passed' ? green : p.status === 'active' ? cyan : dim;
      print(`  ${bold(p.id.slice(0, 12))}… ${statusColor(p.status.padEnd(8))} ${p.approval.padStart(5)} approval  ${dim('[' + p.type + ']')} ${p.title}`);
      print(dim(`    yes=${p.yes} no=${p.no} abs=${p.abs}  timelock=${p.timelock}  by ${p.author}…`));
    }
    print('');
  },

  'exec-proposal': async (args) => {
    if (!args[0]) { print(red('  Usage: exec-proposal <proposal-id>')); return; }
    const event = await executeProposal(args[0]);
    print(green(`  ✓ Proposal executed: ${event.cid.slice(0, 16)}…`));
  },

  // ── VM ────────────────────────────────────────────────────────────────────

  'vm-run': async (args) => {
    let ir;
    if (args[0]) {
      // Try parse JSON arg
      try { ir = JSON.parse(args.join(' ')); }
      catch {
        // Build a demo workflow with the arg as workflow name
        ir = buildDemoWorkflow(args.join(' '));
      }
    } else {
      ir = buildDemoWorkflow('demo');
    }

    print(cyan(`  Executing workflow: ${ir.workflow} (${ir.steps.length} steps, ${ir.gasLimit || CONFIG.vmGasLimit} gas limit)`));
    print(dim('  Running in worker_threads sandbox…'));

    const result = await vmExecute(ir);
    print('');
    print(dim('─'.repeat(56)));
    print(result.out);
    print(dim('─'.repeat(56)));

    if (result.error) print(yellow(`  ⚠ ${result.error}`));
    else {
      print(green(`  ✓ Completed: ${result.gasUsed} gas  ${result.elapsed}ms`));
      printKV('Gas used', `${result.gasUsed} / ${ir.gasLimit || CONFIG.vmGasLimit}`);
    }
    print('');
  },

  'vm-kill': async () => {
    const ok = vmKill();
    print(ok ? yellow('  ⚡ Worker killed') : dim('  No worker running'));
  },

  'vm-receipts': async () => {
    const receipts = nodeState.vmReceipts.slice(-10);
    print('');
    if (!receipts.length) { print(dim('  No VM receipts yet.')); print(''); return; }
    print(bold(`  VM Receipts (last ${receipts.length})`));
    printHr();
    printTable(
      ['Step ID', 'Type', 'Gas', 'Result'],
      receipts.map(r => [r.stepId, r.type, r.gasUsed, r.result]),
      [16, 12, 6, 28]
    );
    print('');
  },

  // ── Ethics ────────────────────────────────────────────────────────────────

  ethics: async () => {
    print('');
    print(bold('  Ethics Constraint Engine'));
    printHr();
    printKV('Score', `${nodeState.ethicsScore ?? 100} / 100`);
    print('');
    printTable(
      ['Rule', 'Patterns', 'Weight', 'Violations'],
      nodeState.ethicsLog.map(r => [r.name, r.patterns.join(','), r.weight, r.violations]),
      [16, 28, 8, 10]
    );
    print('');
  },

  // ── System ────────────────────────────────────────────────────────────────

  status: async () => {
    print('');
    print(bold('  System Status'));
    printHr();
    const up = Math.floor((Date.now() - nodeState.startedAt) / 1000);
    printKV('Uptime',    formatTime(up));
    printKV('DID',       nodeState.identity?.did?.slice(0, 36) + '…' || red('none'));
    printKV('Port',      nodeState.myPort || CONFIG.defaultPort);
    printKV('LAN IPs',   getLocalIPs().join(', ') || 'none');
    printKV('Peers',     nodeState.peers.size + ' TCP connected');
    const ms = meshStats();
    printKV('Browsers',  ms.ws + ' WS connected  (total mesh=' + ms.total + ')');
    printKV('Known addrs', nodeState.knownAddrs.size);
    printKV('Events',    nodeState.log.length + ` (${nodeState.archiveMerkleRoots.length} archived roots)`);
    printKV('Gossip',    nodeState.gossipCount);
    printKV('Bloom dedup', nodeState.bloomDeduped);
    printKV('Blocks',    nodeState.ledgerBlocks.length);
    printKV('Pending tx', nodeState.pendingTxs.length);
    printKV('VM gas',    nodeState.vmGasUsed);
    printKV('VM running', vmIsRunning() ? yellow('YES') : dim('no'));
    printKV('Ethics score', `${nodeState.ethicsScore ?? 100} / 100`);
    const hs = hubStats();
    printKV('WS hub', hs.listening ? green(`listening :${CONFIG.wsPort}`) : dim('off'));
    const { n, f } = updateBFTStats();
    printKV('BFT N/f',  `${n} nodes / f=${f} tolerated`);
    const sc = chainSummary();
    printKV('Chain tip', sc.tip ? sc.tip + '…' : dim('genesis'));
    const ts = tokenSummary();
    printKV('SVGT supply', ts.totalSupply);
    printHr();
    print('');
  },

  syslog: async (args) => {
    const n      = parseInt(args[0]) || 20;
    const filter = args[1]?.toUpperCase() || 'ALL';
    let   entries = nodeState.sysLog;
    if (filter !== 'ALL') entries = entries.filter(e => e.layer === filter);
    entries = entries.slice(-n);
    print('');
    print(bold(`  System Log (last ${entries.length}, filter=${filter})`));
    printHr();
    for (const e of entries) {
      const layerColor = { NET:'cyan', VM:'magenta', TOKEN:'green', LEDGER:'yellow', GOV:'blue', SECURITY:'red', ID:'white' }[e.layer] || 'dim';
      print(`  ${dim(e.ts.slice(11,19))} ${c(layerColor, e.layer.padEnd(8))} ${e.msg}`);
    }
    print('');
  },

  bloomreset: async () => {
    bloomFilter.reset();
    print(yellow('  Bloom filter reset'));
  },

  uptime: async () => {
    const up = Math.floor((Date.now() - nodeState.startedAt) / 1000);
    print(`  Uptime: ${formatTime(up)}`);
  },

  clear: async () => {
    process.stdout.write('\x1b[2J\x1b[0f');
  },

  exit: async () => {
    print(dim('  Shutting down…'));
    process.exit(0);
  },
};

// ── Aliases ───────────────────────────────────────────────────────────────

const ALIAS_MAP = {
  '?':         'help',
  'h':         'help',
  'ls':        'log',
  'ps':        'peers',
  'q':         'exit',
  'quit':      'exit',
  'bye':       'exit',
  'blocks':    'chain',
  'whoami':    'id-show',
  'id':        'id-show',
};
const ALIASES = Object.keys(ALIAS_MAP);

// ── Help topics ───────────────────────────────────────────────────────────

const HELP_TOPICS = {
  network: [
    cyan('connect <host:port>') + '  — dial a peer by TCP address',
    cyan('connect <host> <port>') + ' — alternate form',
    cyan('peers')              + '  — list connected TCP peers + BFT stats',
    cyan('browsers')           + '  — list connected browser (WS) peers',
    cyan('ping')               + '  — ping all connected peers',
    cyan('bootstrap')          + '  — dial all known/seed peers',
    cyan('status')             + '  — full system status',
    '',
    'mDNS discovery runs automatically on LAN (239.255.67.83:8568)',
    'Peers are remembered in ~/.sovereign-os/known-peers.json',
  ],
  identity: [
    cyan('id-gen [password]')  + '  — generate ECDSA P-256 DID',
    cyan('id-show')            + '  — show current identity',
    cyan('vault-wrap <pw>')    + '  — encrypt private key with password',
    cyan('key-split [n] [m]')  + '  — split key into n-of-m shards (default 3-of-5)',
    cyan('key-recover <s1> <s2> ...') + ' — recover key from shards',
  ],
  vm: [
    cyan('vm-run [workflow-name]') + '  — execute demo workflow',
    cyan('vm-run <json-ir>')       + '  — execute custom JSONFlow IR',
    cyan('vm-kill')                + '  — terminate running worker',
    cyan('vm-receipts')            + '  — show execution receipts',
    '',
    'JSONFlow IR format: {"workflow":"name","gasLimit":100000,"steps":[',
    '  {"id":"s1","type":"compute","gas":500,"params":{...}},',
    '  {"id":"s2","type":"emit","gas":200,"params":{"type":"msg"}}',
    ']}',
  ],
  storage: [
    cyan('shard-put <data>')   + '  — encrypt and store data, returns CID',
    cyan('shard-get <cid>')    + '  — retrieve and decrypt shard',
    cyan('shard-ls')           + '  — list all shard CIDs',
    cyan('shard-rm <cid>')     + '  — delete a shard',
    cyan('shard-stats')        + '  — size and count of shard store',
    '',
    'Shards stored in ~/.sovereign-os/shards/',
    'Each shard is AES-GCM-256 encrypted with a unique key',
  ],
};

// ── Utilities ─────────────────────────────────────────────────────────────

function timeAgo(ts) {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60)  return `${s}s`;
  if (s < 3600) return `${Math.floor(s/60)}m`;
  return `${Math.floor(s/3600)}h`;
}

function formatTime(s) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(ss).padStart(2,'0')}`;
}

function formatBytes(b) {
  if (b < 1024) return b + ' B';
  if (b < 1024*1024) return (b/1024).toFixed(1) + ' KB';
  return (b/1024/1024).toFixed(2) + ' MB';
}

function buildDemoWorkflow(name) {
  return {
    workflow: name,
    gasLimit: CONFIG.vmGasLimit,
    steps: [
      { id: 's1', type: 'compute', gas: 500,  params: { input: name, algo: 'hash' } },
      { id: 's2', type: 'store',   gas: 300,  params: { key: 'result', value: name } },
      { id: 's3', type: 'verify',  gas: 200,  params: { expected: true } },
      { id: 's4', type: 'emit',    gas: 400,  params: { type: 'workflow_complete', workflow: name } },
      { id: 's5', type: 'assert',  gas: 100,  params: { condition: true, msg: 'post-condition ok' } },
    ],
  };
}

export default CLI;
