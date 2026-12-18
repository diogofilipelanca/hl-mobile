// Unit tests for js/a2s.js and js/relay.js — run with plain node:
//   node tests/js_test.mjs
// (relay.js normally lives in a browser; we shim just enough of one here.)
import assert from 'node:assert/strict';

// ---- minimal browser shims (must exist before importing relay.js) ----
globalThis.location = { protocol: 'http:', host: 'localhost:8080' };
const store = new Map();
globalThis.sessionStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
};

// fake WebSocket that records frames and echoes them back as replies
const sentFrames = [];
class FakeWS {
  constructor(url) { this.url = url; this.readyState = 1; FakeWS.last = this; }
  send(data) { sentFrames.push(data); }
  close() { this.readyState = 3; }
}
globalThis.WebSocket = FakeWS;

const { Relay } = await import('../js/relay.js');
const { parseInfoReply, assembleSplit, isSplitReply, A2S_INFO_REQUEST } = await import('../js/a2s.js');

// ------------------------------------------------------------------ a2s
function buildInfo(kind = 0x49, fields = {}) {
  const f = { name: 'Test Server', map: 'crossfire', folder: 'valve', game: 'Half-Life',
              players: 3, max: 16, bots: 1, proto: 49, ...fields };
  const bytes = [];
  const pushStr = (s) => { for (const c of s) bytes.push(c.charCodeAt(0) & 0xff); bytes.push(0); };
  bytes.push(0xff, 0xff, 0xff, 0xff, kind, f.proto);
  pushStr(f.name); pushStr(f.map); pushStr(f.folder); pushStr(f.game);
  bytes.push(0, 0); // steam id short
  bytes.push(f.players, f.max, f.bots, 0x64 /* d */, 0x6c /* l */, 0, 1);
  pushStr('0.21');
  return new Uint8Array(bytes);
}

{
  const info = parseInfoReply(buildInfo());
  assert.equal(info.name, 'Test Server');
  assert.equal(info.map, 'crossfire');
  assert.equal(info.folder, 'valve');
  assert.equal(info.game, 'Half-Life');
  assert.equal(info.players, 3);
  assert.equal(info.max, 16);
  assert.equal(info.bots, 1);
  assert.equal(info.password, false);
  assert.equal(info.secure, true);
  console.log('a2s: parse Xash (I) reply ok');

  // legacy GoldSrc reply uses 'm' with the same prefix
  const legacy = parseInfoReply(buildInfo(0x6d, { name: 'HLDS 48', proto: 48 }));
  assert.equal(legacy.name, 'HLDS 48');
  assert.equal(legacy.proto, 48);
  console.log('a2s: parse GoldSrc (m) reply ok');

  assert.equal(parseInfoReply(new Uint8Array([1, 2, 3])), null);
  assert.equal(parseInfoReply(buildInfo(0x58)), null); // tipo desconhecido
  console.log('a2s: garbage rejected ok');

  assert.deepEqual([...A2S_INFO_REQUEST.slice(0, 4)], [255, 255, 255, 255]);
  assert.equal(new TextDecoder().decode(A2S_INFO_REQUEST.subarray(4)), 'TSource Engine Query\0');
  console.log('a2s: request format ok');
}

// ------------------------------------------------------------------ split
{
  // parte uma resposta em 2 fragmentos no esquema GoldSrc (índices 0,1)
  const full = buildInfo();
  const mid = Math.floor(full.length / 2);
  const frag = (n, total, data) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0xffffffff);
    dv.setInt32(4, -1);
    dv.setUint16(8, n, true);
    dv.setUint16(10, total, true);
    out.set(data, 12);
    return out;
  };
  assert.ok(isSplitReply(frag(0, 2, full.subarray(0, mid))));
  const joined = await assembleSplit([frag(1, 2, full.subarray(mid)), frag(0, 2, full.subarray(0, mid))]);
  const info = parseInfoReply(joined);
  assert.equal(info.name, 'Test Server');
  console.log('a2s: split reassembly ok');
}

// ------------------------------------------------------------------ relay
{
  const relay = new Relay();
  relay.configure({ bridgePort: 8090 });
  // liga manualmente o fake ws (o ensure() precisa de um servidor real)
  relay.ws = new FakeWS('ws://127.0.0.1:8090/relay');
  relay.state = 'online';

  // 1. send() produz o quadro binário correto
  relay.send({ ip: [192, 168, 1, 50], port: 27015, data: new Uint8Array([1, 2, 3]) });
  const fr = sentFrames[0];
  assert.deepEqual([...fr], [1, 1, 192, 168, 1, 50, 0x69, 0x87, 1, 2, 3]);
  console.log('relay: outgoing frame layout ok');

  // 2. entrada normal vai para a fila do motor
  const reply = new Uint8Array(8 + 4);
  reply.set([1, 1, 10, 0, 0, 1, 0x69, 0x87]);
  reply.set([9, 8, 7, 6], 8);
  relay._onDatagram(reply.buffer);
  assert.equal(relay.net.incoming.size(), 1);
  const pkt = relay.net.incoming.pull();
  assert.deepEqual(pkt.ip, [10, 0, 0, 1]);
  assert.equal(pkt.port, 27015);
  console.log('relay: engine queue ok');

  // 3. sonda A2S captura a resposta do endereço certo...
  const infoBytes = buildInfo();
  const probeP = relay.probe([10, 0, 0, 2], 27015, new Uint8Array([7]), 2000);
  const a2s = new Uint8Array(8 + infoBytes.length);
  a2s.set([1, 1, 10, 0, 0, 2, 0x69, 0x87]);
  a2s.set(infoBytes, 8);
  relay._onDatagram(a2s.buffer);
  const got = await probeP;
  assert.ok(got, 'probe should resolve');
  assert.equal(parseInfoReply(got.data).name, 'Test Server');
  // ... e não a mete na fila do motor
  assert.equal(relay.net.incoming.size(), 0);
  // tráfego que não é A2S do mesmo endereço NÃO é capturado
  const noise = new Uint8Array(8 + 4);
  noise.set([1, 1, 10, 0, 0, 2, 0x69, 0x87]);
  noise.set([1, 2, 3, 4], 8);
  relay._onDatagram(noise.buffer);
  assert.equal(relay.net.incoming.size(), 1);
  relay.net.incoming.pull();
  console.log('relay: probe capture/demux ok');

  // 4. janelas de LAN scan recolhem vários servidores
  const scanP = relay.lanScan(new Uint8Array([7]), [27015], 300);
  for (const last of [51, 52]) {
    const d = new Uint8Array(8 + infoBytes.length);
    d.set([1, 1, 192, 168, 1, last, 0x69, 0x87]);
    d.set(infoBytes, 8);
    relay._onDatagram(d.buffer);
  }
  const found = await scanP;
  assert.equal(found.length, 2);
  assert.equal(found[0].from, '192.168.1.51:27015');
  console.log('relay: lan scan window ok');

  // 5. candidatos de ligação: custom + 127.0.0.1 + mesma origem
  relay.configure({ relayUrl: 'wss://example.org/relay' });
  const c = relay.candidates();
  assert.match(c[0], /^wss:\/\/example\.org\/relay\?sid=/);
  assert.match(c[1], /^ws:\/\/127\.0\.0\.1:8090\/relay\?sid=/);
  assert.ok(c.some((u) => u.startsWith('ws://localhost:8080/relay')));
  console.log('relay: candidate order ok');
}

console.log('js: all tests passed');
