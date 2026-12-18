// End-to-end with the REAL client modules (relay.js + a2s.js) in Node:
// fetches the public list, probes live servers through a running bridge.
//   python3 serve.py 8123 &      # ou: python3 tools/bridge.py 8123
//   BRIDGE=ws://127.0.0.1:8123/relay node tests/e2e_node.mjs
// This is the closest we get to the phone without a phone: same code, same
// frames, real UDP out of the bridge.
globalThis.location = { protocol: 'https:', host: 'shy-doge.github.io' };
const store = new Map();
globalThis.sessionStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
};

const { Relay } = await import('../js/relay.js');
const { queryInfo, A2S_INFO_REQUEST } = await import('../js/a2s.js');

const bridge = process.env.BRIDGE || 'ws://127.0.0.1:8123/relay';
const relay = new Relay();
// força só o bridge de teste (o ambiente Node não tem 127.0.0.1:8090 nem Pages)
relay.configure({ relayUrl: bridge });
relay.candidates = () => [bridge + '?sid=' + relay.sid];

const ok = await relay.ensure();
if (!ok) {
  console.error('E2E FAIL: sem bridge em ' + bridge + ' (corre `python3 serve.py 8123` primeiro)');
  process.exit(1);
}
console.log('ligado ao bridge:', relay.wsUrl.replace(/\?sid=.*/, ''), 'udp :' + relay.info.udp_port);

// 1) lista pública real
const res = await fetch('https://xash.su/server-list/v1/servers/valve');
if (!res.ok) { console.error('E2E FAIL: lista HTTP ' + res.status); process.exit(1); }
const entries = res.text().then((t) => t.split(/\r?\n/)
  .map((l) => l.split('#')[0].trim()).filter((l) => /^(ip|gs)\s/.test(l))
  .map((l) => { const [, a] = l.split(/\s+/); const [ip, p] = a.split(':'); return { ip, port: +p, kind: l.split(/\s+/)[0] }; }));
const list = await entries;
console.log(`lista: ${list.length} servidores`);

// 2) sonda A2S real através do relay (mesmo código do painel)
let answered = 0;
for (const e of list.slice(0, 4)) {
  const info = await queryInfo(relay, e.ip.split('.').map(Number), e.port, 4000);
  if (info) {
    answered++;
    console.log(`  ${e.kind} ${e.ip}:${e.port} -> ${JSON.stringify(info.name)} map=${info.map} ${info.players}/${info.max} proto=${info.proto}`);
  } else {
    console.log(`  ${e.kind} ${e.ip}:${e.port} -> sem resposta`);
  }
}
if (answered === 0) {
  console.error('E2E FAIL: nenhum servidor respondeu');
  process.exit(1);
}

// 3) o tráfego do motor não é engolido pelas sondas: nada pendente = fila livre
console.log(`relayed ok (${answered} respostas A2S), probes pendentes: ${relay.probes.size}`);
console.log('E2E PASS');
process.exit(0);
