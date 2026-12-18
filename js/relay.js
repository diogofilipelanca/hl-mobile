// Transporte de rede do multijogador: liga o motor (que dentro do WASM só sabe
// falar "sendo/recvendo" datagramas) a um bridge WebSocket→UDP.
//
// O motor chama Module.net para TODA a rede (socket/sendto/recvfrom...). A
// classe Net do engine/ já trata da conversão de endereços; nós só damos o
// "sender" (para onde enviar) e alimentamos a fila de entrada.
//
// Protocolo do bridge: tools/bridge.py (quadro binário: ver+af+ip+port+dados;
// texto JSON para controlo ping/info/close).
import { Net } from '../engine/index.js';

const DEFAULT_BRIDGE_PORT = 8090;
const CONNECT_TIMEOUT_MS = 3000;
const A2S = 0xffffffff;

// Net do motor + nome do lote que a colagem emscripten usa (sendto_batch).
// O wasm chama sendto_batch(fd, bufs, lens, count, flags, addr, addrlen) —
// os 6 primeiros argumentos chegam por posição exatamente como sendtoBatch espera.
class RelayNet extends Net {
  sendto_batch(fd, bufsPtr, lensPtr, count, flags, sockaddrPtr, socklenPtr) {
    return this.sendtoBatch(fd, bufsPtr, lensPtr, count, flags, sockaddrPtr, socklenPtr);
  }
}

export class Relay {
  constructor() {
    this.state = 'offline'; // offline | connecting | online
    this.info = null;       // última resposta {"op":"info"} do bridge
    this.lastError = '';
    this.ws = null;
    this.wsUrl = '';
    this.stats = { sent: 0, recv: 0, dropped: 0 };
    this.listeners = new Set();
    this.probes = new Map();   // "ip:port" -> { timer, resolve }
    this.windows = [];         // janelas de varrimento (LAN): { until, list }
    this.backoff = 500;
    this.settings = { relayUrl: '', bridgePort: DEFAULT_BRIDGE_PORT };
    this._retryTimer = 0;
    this._connectId = 0;       // invalida tentativas de ligação antigas
    // Identidade da página: o bridge mantém o socket UDP "quente" entre
    // reconexões com o mesmo sid, para o servidor de jogo não nos ver mudar
    // de endereço a meio de uma partida. (Em navegação privada o sessionStorage
    // pode reprovar gravações — sobrevivemos sem persistir o sid.)
    this.sid = 'hl-' + Math.random().toString(36).slice(2, 10);
    try {
      this.sid = sessionStorage.getItem('hlmobile.sid') || this.sid;
      sessionStorage.setItem('hlmobile.sid', this.sid);
    } catch { /* privado/indisponível */ }
    // Fila do motor com um desvio à frente: respostas A2S que as sondas do
    // painel estão à espera ficam no painel; o resto segue para o motor.
    this.net = new RelayNet({ sendto: (p) => this.send(p) });
    const q = this.net.incoming;
    const realEnqueue = q.enqueue.bind(q);
    q.enqueue = (pkt) => {
      if (!this._consumeForPanel(pkt)) realEnqueue(pkt);
    };
  }

  configure(settings) {
    this.settings = { ...this.settings, ...settings };
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit() { for (const fn of this.listeners) { try { fn(this); } catch { /* UI não pode rebentar a rede */ } } }
  _setState(s, err) {
    if (this.state !== s || (err !== undefined && err !== this.lastError)) {
      this.state = s;
      if (err !== undefined) this.lastError = err;
      this._emit();
    }
  }

  // ---------- ligação ----------
  // Lista de endereços a tentar: relay personalizado, bridge local (127.0.0.1,
  // sempre permitido mesmo de páginas https) e o /relay da própria origem
  // (servido por serve.py).
  candidates() {
    const out = [];
    const custom = (this.settings.relayUrl || '').trim();
    if (/^wss?:\/\//i.test(custom)) out.push(this._withSid(custom));
    const port = this.settings.bridgePort || DEFAULT_BRIDGE_PORT;
    out.push(this._withSid(`ws://127.0.0.1:${port}/relay`));
    const here = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/relay`;
    if (!out.includes(here.split('?')[0])) out.push(this._withSid(here));
    return out;
  }

  _withSid(url) {
    return url + (url.includes('?') ? '&' : '?') + 'sid=' + this.sid;
  }

  // Garante uma ligação; resolve true=online, false=tudo falhou.
  ensure() {
    if (this.state === 'online') return Promise.resolve(true);
    if (this.state === 'connecting') {
      return new Promise((resolve) => {
        const off = this.onChange(() => {
          if (this.state !== 'connecting') { off(); resolve(this.state === 'online'); }
        });
      });
    }
    return this._tryAll();
  }

  async _tryAll() {
    clearTimeout(this._retryTimer);
    this._setState('connecting');
    for (const url of this.candidates()) {
      if (await this._tryOne(url)) return true;
    }
    this._setState('offline', 'bridge não encontrado');
    return false;
  }

  _tryOne(url) {
    return new Promise((resolve) => {
      const myId = ++this._connectId;
      let done = false;
      let ws;
      try {
        ws = new WebSocket(url);
      } catch (e) {
        resolve(false);
        return;
      }
      ws.binaryType = 'arraybuffer';
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (!ok) {
          try { ws.close(); } catch { /* já fechado */ }
        }
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), CONNECT_TIMEOUT_MS);
      ws.onopen = () => { /* espera o "info" para considerar online */ };
      ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          let msg;
          try { msg = JSON.parse(ev.data); } catch { return; }
          if (msg.op === 'info' && this._connectId === myId) {
            this.ws = ws;
            this.wsUrl = url;
            this.info = msg;
            this.backoff = 500;
            this._installWsHandlers(ws, myId);
            this._setState('online', '');
            finish(true);
          }
        }
      };
      ws.onerror = () => finish(false);
      ws.onclose = () => finish(false);
    });
  }

  _installWsHandlers(ws, myId) {
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.op === 'info') this.info = msg;
          else if (msg.op === 'error') console.warn('bridge:', msg.msg);
        } catch { /* ruído */ }
      } else {
        this._onDatagram(ev.data);
      }
    };
    ws.onclose = () => {
      if (this._connectId !== myId) return; // substituída por uma ligação nova
      this.ws = null;
      this._setState('offline', 'ligação ao bridge perdida');
      // reconexão com backoff: durante o jogo cada segundo conta, e o sid
      // garante que voltamos com o MESMO porto UDP se o bridge permitir.
      clearTimeout(this._retryTimer);
      this._retryTimer = setTimeout(() => {
        this.backoff = Math.min(this.backoff * 2, 5000);
        this.ensure();
      }, this.backoff);
    };
    ws.onerror = () => { /* onclose trata disto */ };
  }

  close() {
    clearTimeout(this._retryTimer);
    this._connectId++;
    if (this.ws) {
      try {
        if (this.ws.readyState === 1) this.ws.send(JSON.stringify({ op: 'close' }));
        this.ws.close();
      } catch { /* já fechado */ }
      this.ws = null;
    }
    this._setState('offline', '');
  }

  // ---------- datagramas ----------
  send({ data, ip, port }) {
    if (!this.ws || this.ws.readyState !== 1) {
      this.stats.dropped++;
      return;
    }
    // Quadro: [1 versão][1 família][ip 4B][porto 2B BE][dados]
    const frame = new Uint8Array(8 + data.length);
    frame[0] = 1;
    frame[1] = 1;
    frame[2] = ip[0];
    frame[3] = ip[1];
    frame[4] = ip[2];
    frame[5] = ip[3];
    frame[6] = (port >> 8) & 0xff;
    frame[7] = port & 0xff;
    frame.set(data, 8);
    try {
      this.ws.send(frame);
      this.stats.sent++;
    } catch {
      this.stats.dropped++;
    }
  }

  _onDatagram(buffer) {
    const f = new Uint8Array(buffer);
    if (f.length < 8 || f[0] !== 1 || f[1] !== 1) return;
    const data = f.subarray(8).slice(); // cópia: o buffer pode ser reciclado
    const pkt = { ip: [f[2], f[3], f[4], f[5]], port: (f[6] << 8) | f[7], data };
    this.stats.recv++;
    this.net.incoming.enqueue(pkt); // a fila embrulhada desvia o que é do painel
  }

  // true = o pacote pertence ao painel (sonda/resposta de varrimento).
  // Só capturamos pacotes de query (marcador A2S 0xFFFFFFFF...): o tráfego de
  // jogo do motor passa sempre direito.
  _consumeForPanel(pkt) {
    const d = pkt.data;
    const isA2S = d.length > 5 && ((d[0] << 24 | d[1] << 16 | d[2] << 8 | d[3]) >>> 0) === A2S
      && (d[4] === 0x49 /* I */ || d[4] === 0x6d /* m */ || d[4] === 0xff /* dividido */
        || d[4] === 0x64 /* d players */ || d[4] === 0x45 /* E rules */);
    if (!isA2S) return false;
    const key = `${pkt.ip.join('.')}:${pkt.port}`;
    const probe = this.probes.get(key);
    if (probe) {
      clearTimeout(probe.timer);
      this.probes.delete(key);
      probe.resolve({ from: key, data: pkt.data });
      return true;
    }
    for (const w of this.windows) {
      if (w.until > performance.now()) {
        w.list.push({ from: key, data: pkt.data });
        return true;
      }
    }
    return false;
  }

  // Sondar um servidor: envia `payload` e espera a resposta A2S desse endereço.
  probe(ipArr, port, payload, timeoutMs = 2500) {
    return new Promise((resolve) => {
      const key = `${ipArr.join('.')}:${port}`;
      const old = this.probes.get(key);
      if (old) { clearTimeout(old.timer); old.resolve(null); }
      const timer = setTimeout(() => {
        this.probes.delete(key);
        resolve(null);
      }, timeoutMs);
      this.probes.set(key, { timer, resolve });
      this.send({ data: payload, ip: ipArr, port });
    });
  }

  // Varrimento LAN: difusão de `payload` para cada porto; recolhe tudo o que
  // responder durante windowMs.
  lanScan(payload, ports, windowMs = 2500) {
    return new Promise((resolve) => {
      const w = { until: performance.now() + windowMs, list: [] };
      this.windows.push(w);
      for (const p of ports) this.send({ data: payload, ip: [255, 255, 255, 255], port: p });
      setTimeout(() => {
        w.until = 0;
        this.windows = this.windows.filter((x) => x !== w);
        resolve(w.list);
      }, windowMs);
    });
  }
}

export const relay = new Relay();
