// Painel de multijogador: listas de servidores (pública e LAN) e ligações.
// A lista pública é a do projeto FWGS (https://xash.su/server-list), a mesma
// que o próprio motor usa como master: CORS aberto, gerada à noite, com
// servidores testados. Formato por linha: "ip <addr>" (Xash) ou "gs <addr>"
// (GoldSrc/Steam — podem recusar clientes sem Steam).
import { relay } from './relay.js';
import { queryInfo, parseInfoReply, A2S_INFO_REQUEST } from './a2s.js';

const $ = (id) => document.getElementById(id);
const MASTERLIST_URL = (gamedir) => `https://xash.su/server-list/v1/servers/${gamedir}`;
const LAN_PORTS = Array.from({ length: 10 }, (_, i) => 27015 + i); // como o motor
const LIST_CACHE_MS = 3 * 60 * 1000;
const PROBE_PARALLEL = 4;
const HIST_KEY = 'hlmobile.mp.hist';

const GAME_DIRS = { valve: 'valve', gearbox: 'gearbox', bshift: 'bshift' };

export function initMultiplayer({ log, getGame, onConnect, getName }) {
  const ui = {
    panel: $('mp'), tabs: $('mpTabs'), status: $('mpStatus'),
    netView: $('mpNetView'), lanView: $('mpLanView'), manView: $('mpManView'),
    netList: $('mpNetList'), lanList: $('mpLanList'), hist: $('mpHist'),
    relayInput: $('mpRelay'), addrInput: $('mpAddr'),
    refreshBtn: $('mpRefreshBtn'), scanBtn: $('mpLanScanBtn'), connectBtn: $('mpConnectBtn'),
    closeBtn: $('mpClose'), fab: $('mpFab'), bridgeInfo: $('mpBridgeInfo'),
  };
  let listCache = { key: '', at: 0, entries: [] };
  let keepAlive = 0;
  let open = false;

  // ---------- estado do bridge ----------
  function renderStatus() {
    if (relay.state === 'online') {
      const host = relay.wsUrl.replace(/^wss?:\/\//, '').replace(/\/relay.*$/, '');
      const port = relay.info?.udp_port ? ` · udp :${relay.info.udp_port}` : '';
      ui.status.textContent = `Bridge ligado (${host})${port}`;
      if (ui.bridgeInfo) ui.bridgeInfo.textContent = '✅ Bridge ligado — podes ligar-te a servidores.';
    } else if (relay.state === 'connecting') {
      ui.status.textContent = 'A ligar ao bridge…';
      if (ui.bridgeInfo) ui.bridgeInfo.textContent = 'A procurar o bridge…';
    } else {
      ui.status.textContent = 'Bridge desligado — corre `python3 serve.py` (ou `python3 tools/bridge.py`) ' +
        'neste aparelho e toca em ↻. Sem bridge não há UDP: a lista carrega, mas não entras em servidores.';
      if (ui.bridgeInfo) ui.bridgeInfo.textContent = '⚠️ Multijogador precisa do bridge (ajuda em "Como funciona").';
    }
  }
  relay.onChange(renderStatus);

  // ---------- lista pública ----------
  function parseMasterlist(text) {
    const entries = [];
    let skipped6 = 0;
    for (let line of text.split(/\r?\n/)) {
      line = line.split('#')[0].split('//')[0].trim();
      if (!line) continue;
      const [kind, addr] = line.split(/\s+/);
      if ((kind !== 'ip' && kind !== 'gs') || !addr) continue;
      if (addr.startsWith('[')) { skipped6++; continue; } // IPv6 não passa do bridge
      const [ip, port] = addr.split(':');
      const ipArr = ip.split('.').map(Number);
      if (ipArr.length !== 4 || ipArr.some((n) => !(n >= 0 && n <= 255))) continue;
      entries.push({ kind, addr, ipArr, port: Number(port) || 27015 });
    }
    return { entries, skipped6 };
  }

  async function fetchList(force) {
    const gamedir = GAME_DIRS[getGame()] || 'valve';
    const now = Date.now();
    if (!force && listCache.key === gamedir && now - listCache.at < LIST_CACHE_MS) return listCache.entries;
    const res = await fetch(MASTERLIST_URL(gamedir), { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { entries, skipped6 } = parseMasterlist(await res.text());
    listCache = { key: gamedir, at: now, entries };
    if (skipped6) log(`Lista: ${skipped6} servidor(es) IPv6 ignorados (o bridge só fala IPv4).`);
    return entries;
  }

  function rowEl(addr, label) {
    const el = document.createElement('button');
    el.className = 'mp-row';
    el.innerHTML = `<b></b><span class="muted small"></span>`;
    el.dataset.addr = addr;
    el.firstChild.textContent = label;
    el.lastChild.textContent = 'a sonder…';
    el.addEventListener('click', () => connect(addr, el.firstChild.textContent));
    return el;
  }

  async function probeInto(el, entry) {
    const t0 = performance.now();
    const info = await queryInfo(relay, entry.ipArr, entry.port, 2500);
    const ms = Math.round(performance.now() - t0);
    const sub = el.lastChild;
    if (!info) {
      sub.textContent = entry.kind === 'gs' ? 'sem resposta (servidor Steam)' : 'sem resposta';
      el.classList.add('dead');
      return;
    }
    const tags = [];
    if (entry.kind === 'gs') tags.push('Steam');
    if (info.password) tags.push('🔒');
    el.firstChild.textContent = info.name || entry.addr;
    sub.textContent = `${info.map} · ${info.players}/${info.max} · ${ms} ms${tags.length ? ' · ' + tags.join(' ') : ''}`;
  }

  async function refreshInternet(force = true) {
    await relay.ensure(); // sondas precisam do bridge; a lista em si não
    ui.netList.innerHTML = '';
    ui.refreshBtn.disabled = true;
    try {
      const entries = await fetchList(force);
      if (!entries.length) {
        ui.netList.innerHTML = '<p class="muted small">A lista pública está vazia para este jogo.</p>';
        return;
      }
      const rows = entries.map((e) => {
        const el = rowEl(e.addr, e.addr);
        ui.netList.appendChild(el);
        return { el, e };
      });
      // pool simples: PROBE_PARALLEL sondas em simultâneo
      const queue = rows.slice();
      const workers = Array.from({ length: PROBE_PARALLEL }, async () => {
        while (queue.length) {
          const { el, e } = queue.shift();
          try { await probeInto(el, e); } catch (err) { el.lastChild.textContent = 'erro: ' + err.message; }
        }
      });
      await Promise.all(workers);
    } catch (e) {
      ui.netList.innerHTML = '';
      const p = document.createElement('p');
      p.className = 'muted small';
      p.textContent = 'Não consegui descarregar a lista pública: ' + e.message;
      ui.netList.appendChild(p);
    } finally {
      ui.refreshBtn.disabled = false;
    }
  }

  // ---------- LAN ----------
  async function scanLan() {
    await relay.ensure();
    if (relay.state !== 'online') { renderStatus(); return; }
    ui.scanBtn.disabled = true;
    ui.scanBtn.textContent = '⏳ A procurar…';
    ui.lanList.innerHTML = '';
    try {
      const replies = await relay.lanScan(A2S_INFO_REQUEST, LAN_PORTS, 2500);
      const byAddr = new Map();
      for (const r of replies) byAddr.set(r.from, r.data);
      if (!byAddr.size) {
        ui.lanList.innerHTML = '<p class="muted small">Nada na rede local. O servidor está nesta rede ' +
          'e o bridge está a correr no mesmo WiFi/aparelho?</p>';
        return;
      }
      for (const [addr, data] of byAddr) {
        const info = parseInfoReply(data);
        const el = rowEl(addr, addr);
        if (info) {
          el.firstChild.textContent = info.name || addr;
          el.lastChild.textContent = `${info.map} · ${info.players}/${info.max}`;
        } else {
          el.lastChild.textContent = 'servidor encontrado (sem info)';
        }
        ui.lanList.appendChild(el);
      }
    } finally {
      ui.scanBtn.disabled = false;
      ui.scanBtn.textContent = '📡 Procurar na rede local';
    }
  }

  // ---------- manual ----------
  function loadHist() {
    try { return JSON.parse(localStorage.getItem(HIST_KEY) || '[]'); } catch { return []; }
  }
  function saveHist(addr) {
    const h = [addr, ...loadHist().filter((a) => a !== addr)].slice(0, 10);
    localStorage.setItem(HIST_KEY, JSON.stringify(h));
  }
  function renderHist() {
    ui.hist.innerHTML = '';
    for (const addr of loadHist()) {
      const el = rowEl(addr, addr);
      el.lastChild.remove();
      ui.hist.appendChild(el);
    }
  }

  function connect(addr, label) {
    saveHist(addr);
    close();
    onConnect(addr, label || addr);
  }

  // ---------- abrir/fechar ----------
  function showTab(name) {
    for (const b of ui.tabs.querySelectorAll('.tab')) b.classList.toggle('active', b.dataset.tab === name);
    ui.netView.hidden = name !== 'net';
    ui.lanView.hidden = name !== 'lan';
    ui.manView.hidden = name !== 'man';
    if (name === 'net') refreshInternet(false);
    if (name === 'man') renderHist();
  }

  function openPanel() {
    open = true;
    ui.panel.hidden = false;
    renderStatus();
    relay.configure({ relayUrl: ui.relayInput.value });
    // enquanto o painel está aberto: manter o bridge vivo e detetar o bridge
    // que o utilizador acabou de lançar (ensure() reconecta sozinho a cada 8s)
    clearInterval(keepAlive);
    keepAlive = setInterval(() => { if (open) relay.ensure(); }, 8000);
    showTab('net');
  }

  function close() {
    open = false;
    clearInterval(keepAlive);
    ui.panel.hidden = true;
  }

  // ---------- ligações ----------
  ui.closeBtn.addEventListener('click', close);
  if (ui.fab) ui.fab.addEventListener('click', openPanel);
  ui.tabs.addEventListener('click', (e) => {
    const t = e.target.closest('.tab');
    if (t) showTab(t.dataset.tab);
  });
  ui.refreshBtn.addEventListener('click', () => refreshInternet(true));
  ui.scanBtn.addEventListener('click', scanLan);
  ui.connectBtn.addEventListener('click', () => {
    const addr = ui.addrInput.value.trim();
    if (addr) connect(addr, addr);
  });
  ui.addrInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') ui.connectBtn.click();
  });
  ui.relayInput.addEventListener('change', () => {
    relay.configure({ relayUrl: ui.relayInput.value });
    relay.close();
    relay.ensure();
  });

  // arranque: o campo do relay vem das definições guardadas
  try {
    const s = JSON.parse(localStorage.getItem('hlmobile.settings') || '{}');
    if (s.mpRelay) ui.relayInput.value = s.mpRelay;
  } catch { /* defaults */ }

  return { open: openPanel, close, refreshStatus: renderStatus };
}
