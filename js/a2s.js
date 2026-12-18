// A2S — o pedido de informação que os servidores GoldSrc/Xash respondem.
// Formato confirmado em hlsdk-portable/xash-fork (sv_query.c) e na documentação
// do ServerBrowsing da Valve:
//   pedido:  FF FF FF FF "TSource Engine Query\0"
//   resposta:'I' (servidores Xash) ou 'm' (GoldSrc antigos) + campos:
//     proto, nome, mapa, pasta, jogo, id(short), jogadores, máximos, bots,
//     dedicado, SO, password, secure, ... (o resto é ignorado)
// Respostas partidas (alguns HLDS com muitos mods) são remontadas melhor
// esforço; compressão zlib usa DecompressionStream quando existe.

const A2S_HEADER = 0xffffffff;
export const A2S_INFO_REQUEST = /* @__PURE__ */ (() => {
  const s = new TextEncoder().encode('TSource Engine Query\0');
  const out = new Uint8Array(4 + s.length);
  out.set([0xff, 0xff, 0xff, 0xff]);
  out.set(s, 4);
  return out;
})();

function readString(bytes, off) {
  let end = off;
  while (end < bytes.length && bytes[end] !== 0) end++;
  let s = '';
  for (let i = off; i < end; i++) s += String.fromCharCode(bytes[i]); // latin1: nomes de servidores são ASCII
  return [s, end + 1];
}

// Um payload de resposta -> objeto info, ou null se o formato não bater certo.
export function parseInfoReply(data) {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 12 || dv.getUint32(0) !== A2S_HEADER) return null;
  const kind = data[4];
  if (kind !== 0x49 /* I */ && kind !== 0x6d /* m */) return null;
  let o = 5;
  const info = { kind: String.fromCharCode(kind) };
  info.proto = data[o++];
  [info.name, o] = readString(data, o);
  [info.map, o] = readString(data, o);
  [info.folder, o] = readString(data, o);
  [info.game, o] = readString(data, o);
  if (o + 6 > data.length) return null;
  o += 2; // steam id (short)
  info.players = data[o++];
  info.max = data[o++];
  info.bots = data[o++];
  info.dedicated = String.fromCharCode(data[o++] || 0);
  info.os = String.fromCharCode(data[o++] || 0);
  info.password = !!(data[o] & 1);
  o++;
  info.secure = !!(data[o] & 1);
  return info;
}

export function isSplitReply(data) {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return data.length >= 12 && dv.getUint32(0) === A2S_HEADER && dv.getInt32(4) === -1;
}

// Remonta fragmentos partidos: cada um é FF*|FFFFFFFF|-1|número|total|dados.
// Se o bit 0x8000 do "total" estiver posto, a mensagem junta está em zlib
// (deflate) — descomprimimos quando o browser sabe fazê-lo.
export async function assembleSplit(chunks) {
  const parts = new Map();
  let total = 0;
  let compressed = false;
  for (const c of chunks) {
    const dv = new DataView(c.buffer, c.byteOffset, c.byteLength);
    if (c.length < 12 || dv.getUint32(0) !== A2S_HEADER || dv.getInt32(4) !== -1) continue;
    let number = dv.getUint16(8, true);
    let count = dv.getUint16(10, true);
    if (count & 0x8000) { compressed = true; count &= 0x7fff; }
    if (number & 0x8000) number &= 0x7fff; // some servers echo the flag here too
    total = count || total;
    parts.set(number, c.subarray(12));
  }
  if (!parts.size) return null;
  // some GoldSrc servers number fragments from 1, others from 0: normalise
  const idx = [...parts.keys()];
  const base = idx.includes(0) ? 0 : Math.min(...idx);
  const ordered = [...parts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, p]) => p);
  let joined = new Uint8Array(ordered.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of ordered) { joined.set(p, at); at += p.length; }
  if (compressed || joined[0] === 0x78) {
    try {
      const ds = new DecompressionStream('deflate');
      joined = new Uint8Array(await new Response(
        new Blob([joined]).stream().pipeThrough(ds),
      ).arrayBuffer());
    } catch {
      return null; // sem zlib neste browser: resposta partida perde-se
    }
  }
  return joined;
}

// Pede A2S_INFO a um servidor através do relay. Resolve com os dados de info
// ou null (sem resposta/erro). Respostas simples voltam logo; só as partidas
// é que esperam por fragmentos até ao timeout.
export async function queryInfo(relay, ipArr, port, timeoutMs = 2500) {
  const deadline = performance.now() + timeoutMs;
  let pkt = await relay.probe(ipArr, port, A2S_INFO_REQUEST, Math.min(timeoutMs, 2000));
  if (!pkt) return null;
  if (!isSplitReply(pkt.data)) return parseInfoReply(pkt.data);
  const chunks = [pkt.data];
  while (performance.now() < deadline) {
    const t0 = performance.now();
    // payload vazio: o bridge nem o envia — serve só para manter a escuta
    const extra = await relay.probe(ipArr, port, new Uint8Array(0), Math.max(1, deadline - t0));
    if (extra) chunks.push(extra.data); else break;
  }
  const joined = await assembleSplit(chunks);
  return joined ? parseInfoReply(joined) : null;
}
