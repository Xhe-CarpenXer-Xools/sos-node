# SOVEREIGN OS v9.1.0 — Node Anchor Peer

> The Node.js instance acts as **bootstrap + relay + persistence layer** for browser peers.  
> One `npm start` and every browser that connects gets instant state sync — no STUN/TURN, no signaling SaaS.

---

## What's new in v9.1 (vs v9.0 Node-only)

| v9.0 (Node-only) | v9.1 (Node + Browser Hub) |
|---|---|
| TCP only | **TCP + WebSocket** |
| `peer-manager.js` owned the protocol | **`mesh.js`** owns the protocol — transport-agnostic |
| No browser support | **`hub.js`** accepts browser peers over WS |
| `transport.js` = TCP only | **`transport.js`** exports `FramedSocket` (TCP) + `FramedWS` (WS) |
| mDNS discovers TCP nodes | mDNS announces **both TCP and WS ports** |

---

## Architecture

```
[ Browser A ] \
[ Browser B ] ──WS──▶ [ Node (this repo) ] ◀──TCP──▶ [ Other Nodes ]
[ Browser C ] /             │ persistence
                             │ bootstrap
                             │ relay
```

The Node is an **anchor peer** — always online, full event log, accepts
connections from both TCP node peers and WebSocket browser peers. Both
connection types use the identical message protocol defined in `mesh.js`.

Optional mesh overlay (future):

```
Browser A ◀──WebRTC──▶ Browser B ◀──WebRTC──▶ Browser C
```

---

## Quick Start

```bash
npm install        # installs 'ws' — the only new dependency
npm start          # TCP peer on :8567, WS hub on :8569, mDNS discovery
```

First run auto-generates an ephemeral identity.

### Custom ports

```bash
node src/index.js --port 8567 --ws-port 8569
```

### Headless daemon (deploy on a VPS)

```bash
node src/index.js --daemon
# or
node src/index.js --daemon --port 8567 --ws-port 8569
```

### TCP only (no browser hub)

```bash
node src/index.js --no-hub
```

### Connect to a known peer on start

```bash
node src/index.js --connect seed.example.com:8567
```

---

## Browser connection

From a browser peer, connect to the WS hub:

```js
// browser peer connects to the node
const ws = new WebSocket('ws://<node-ip>:8569');

ws.onopen = () => {
  // Handshake — send hello
  ws.send(JSON.stringify({
    type:     'hello',
    protocol: 'sos/9.1',
    did:      myDID,
    pubHex:   myPubHex,
  }));

  // Request sync from tip
  ws.send(JSON.stringify({ type: 'sync_request', from: myLastCid ?? null }));
};

ws.onmessage = ({ data }) => {
  const msg = JSON.parse(data);
  // msg.type: 'hello' | 'event' | 'sync_complete' | 'state_snapshot' | 'peer_exchange' | 'ping' | 'pong'
};

// Emit an event
ws.send(JSON.stringify({
  type:  'event',
  event: { cid, payload, author, ts, sig },
}));

// Request full derived state snapshot
ws.send(JSON.stringify({ type: 'state_request' }));
```

The Node hub fans every event out to **all** connected browsers and TCP peers.

---

## Repository structure

```
sovereign-os/
├── package.json
├── src/
│   ├── index.js                  # Boot: TCP + WS hub + mDNS + CLI
│   ├── cli.js                    # Interactive readline CLI
│   ├── core/
│   │   ├── config.js             # CONFIG (now includes wsPort, maxBrowserPeers)
│   │   ├── crypto.js             # ECDSA P-256, AES-GCM-256, SHA-256, PBKDF2
│   │   ├── state.js              # Global nodeState + replay()
│   │   ├── storage.js            # Filesystem persistence + shard store
│   │   └── ethics.js             # Ethics constraint engine
│   ├── network/
│   │   ├── transport.js          # FramedSocket (TCP) + FramedWS (WS) — shared framing
│   │   ├── mesh.js               # Protocol layer (hello/event/sync/ping) — transport-agnostic
│   │   ├── hub.js                # WebSocket server — bridges browser peers into mesh
│   │   ├── peer-manager.js       # TCP dial + reconnect + bootstrap (delegates to mesh.js)
│   │   ├── discovery.js          # UDP mDNS multicast — announces TCP + WS ports
│   │   └── bloom-filter.js       # 2048-bit Bloom filter for gossip dedup
│   └── features/
│       ├── events.js             # Build + sign + validate events
│       ├── identity.js           # DID, vault, key splitting
│       ├── ledger.js             # Hash-chained Merkle ledger
│       ├── tokens.js             # SVGT mint / transfer / stake
│       └── governance.js         # Proposals, voting, timelock
```

---

## Module responsibilities

| Module | Owns |
|---|---|
| `transport.js` | Wire framing only — `FramedSocket` (TCP NDJSON) and `FramedWS` (WS JSON) |
| `mesh.js` | **Protocol** — `attachMesh()`, message handlers, `broadcastEvent()`, `meshBus` |
| `hub.js` | **WebSocket server** — accepts browser peers, registers them in `meshPeers`, delegates to `mesh.js` |
| `peer-manager.js` | **TCP lifecycle** — dial, reconnect, bootstrap; delegates protocol to `mesh.js` |
| `discovery.js` | UDP multicast — announces both ports, fires `onPeer` callback |

---

## Wire protocol

Same message format over TCP (NDJSON) and WS (JSON frames):

```jsonc
{ "type": "hello",          "protocol": "sos/9.1", "did": "…", "pubHex": "…", "port": 8567 }
{ "type": "event",          "event": { "cid": "…", "payload": {}, "sig": "…" } }
{ "type": "sync_request",   "from": "<last-cid|null>" }
{ "type": "sync_complete",  "count": 42 }
{ "type": "peer_exchange",  "peers": [{ "host": "…", "port": 8567, "transport": "tcp" }] }
{ "type": "ping",           "ts": 1700000000000 }
{ "type": "pong",           "ts": 1700000000000 }
{ "type": "state_request" }                              // browser → node only
{ "type": "state_snapshot", "state": {}, "logLen": 42 } // node → browser only
```

---

## Key design choices

**A. Transport split**
- Browser ↔ Node: WebSocket (reliable, firewall-friendly)
- Node ↔ Node: raw TCP (lower overhead, existing protocol)
- Browser ↔ Browser: WebRTC (future mesh overlay, not in this repo)

**B. Identity**
- Each browser still holds its own ECDSA keypair
- Node is just another peer — not an authority

**C. Sync model**
- Browser connects → sends `sync_request` with its head CID
- Node responds with missing events, then `sync_complete`
- Standard CRDT merge after

**D. Failure mode**
- Node down: browsers stall (hub-and-spoke trade-off)
- Enable WebRTC mesh overlay in browser code to survive node failure

---

## Dependencies

| Package | Why |
|---|---|
| `ws` | WebSocket server for browser hub — the only new dep |

Everything else uses Node.js built-ins: `net`, `dgram`, `crypto`, `fs`, `worker_threads`.

---

## Storage layout (unchanged from v9.0)

```
~/.sovereign-os/
├── identity.json
├── event-log.json
├── state.json
├── ledger-blocks.json
├── known-peers.json
├── shard-index.json
└── shards/
```
