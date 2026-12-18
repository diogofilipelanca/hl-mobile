import { importZip, installedGames, wipe } from './store.js';
import { REMOTE_GAMES, downloadRemoteZip } from './dl.js';

const $ = (id) => document.getElementById(id);
const SETTINGS_KEY = 'hlmobile.settings';
const APP_VERSION = 8; // bump together with VERSION in sw.js

const ui = {
  dataStatus: $('dataStatus'),
  remoteSel: $('remoteSel'),
  remoteBtn: $('remoteBtn'),
  zipInput: $('zipInput'),
  importBtn: $('importBtn'),
  importProgress: $('importProgress'),
  importBar: $('importBar'),
  importText: $('importText'),
  gameSel: $('gameSel'),
  qualitySel: $('qualitySel'),
  rendererSel: $('rendererSel'),
  argsInput: $('argsInput'),
  logChk: $('logChk'),
  playBtn: $('playBtn'),
  wipeBtn: $('wipeBtn'),
  storageInfo: $('storageInfo'),
  launcher: $('launcher'),
  stage: $('stage'),
  canvas: $('canvas'),
  loading: $('loading'),
  loadingText: $('loadingText'),
  log: $('log'),
  mpFab: $('mpFab'),
};

const GAME_NAMES = {
  valve: 'Half-Life',
  gearbox: 'Opposing Force (experimental)',
  bshift: 'Blue Shift (experimental)',
};

const mb = (b) => (b / 1048576).toFixed(0) + ' MB';

// ---------- settings ----------
function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    if (s.quality) ui.qualitySel.value = s.quality;
    if (s.renderer) ui.rendererSel.value = s.renderer;
    if (s.args) ui.argsInput.value = s.args;
    if (s.mpName) $('mpName').value = s.mpName;
    ui.logChk.checked = !!s.log;
    return s;
  } catch {
    return {};
  }
}
function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify({
    quality: ui.qualitySel.value,
    renderer: ui.rendererSel.value,
    args: ui.argsInput.value,
    log: ui.logChk.checked,
    game: ui.gameSel.value,
    mpName: $('mpName').value.trim(),
    mpRelay: $('mpRelay').value.trim(),
  }));
}

// ---------- status ----------
async function refresh() {
  const settings = loadSettings();
  let info;
  try {
    info = await installedGames();
  } catch (e) {
    ui.dataStatus.textContent = 'Erro a ler o armazenamento: ' + e.message;
    return;
  }

  ui.gameSel.innerHTML = '';
  for (const g of info.games) {
    ui.gameSel.add(new Option(GAME_NAMES[g] || g, g));
  }
  if (settings.game && info.games.includes(settings.game)) ui.gameSel.value = settings.game;
  else if (info.games.includes('valve')) ui.gameSel.value = 'valve';

  if (info.games.length) {
    ui.dataStatus.innerHTML = `✅ Instalado: <b>${info.games.map((g) => GAME_NAMES[g] || g).join(', ')}</b>` +
      ` · ${info.files} ficheiros · ${info.saves} save(s)`;
    ui.importBtn.firstChild.textContent = 'Substituir / adicionar ZIP da pasta ';
  } else {
    ui.dataStatus.textContent = 'Ainda não há dados. Importa um ZIP com a pasta "valve" da tua cópia do Half-Life.';
  }
  ui.playBtn.disabled = !info.games.length || !info.games.includes('valve');
  if (info.games.length && !info.games.includes('valve')) {
    ui.dataStatus.innerHTML += '<br>⚠️ Falta a pasta <code>valve</code> (é sempre necessária).';
  }

  if (navigator.storage?.estimate) {
    const { usage, quota } = await navigator.storage.estimate();
    const persisted = await navigator.storage.persisted?.();
    ui.storageInfo.textContent = `Usado: ${mb(usage)} de ${mb(quota)} disponíveis.` +
      (persisted ? ' Armazenamento persistente ativo.' : ' (O browser pode apagar os dados se ficar sem espaço.)');
  }
}

// ---------- import ----------
let busy = false;
function setBusy(on) {
  busy = on;
  ui.importBtn.classList.toggle('disabled', on);
  ui.remoteBtn.classList.toggle('disabled', on);
  ui.remoteSel.disabled = on;
  ui.playBtn.disabled = on || ui.playBtn.disabled;
  ui.importProgress.hidden = !on;
}

ui.zipInput.addEventListener('change', async () => {
  const file = ui.zipInput.files[0];
  ui.zipInput.value = '';
  if (!file || busy) return;

  navigator.storage?.persist?.().catch(() => {});
  setBusy(true);
  ui.importBar.value = 0;
  ui.importText.textContent = 'A ler o ZIP…';
  const t0 = performance.now();

  try {
    const res = await importZip(file, (done, total, name) => {
      ui.importBar.value = total ? done / total : 0;
      ui.importText.textContent = `${mb(done)} / ${mb(total)} · ${name}`;
    });
    const s = ((performance.now() - t0) / 1000).toFixed(0);
    ui.importText.textContent = `Concluído: ${res.files} ficheiros (${mb(res.bytes)}) em ${s}s.`;
  } catch (e) {
    console.error(e);
    ui.importText.textContent = '❌ ' + (e.message || e);
  } finally {
    setBusy(false);
    refresh();
  }
});

// ---------- download from Pixelsuft/hl ----------
for (const g of REMOTE_GAMES) ui.remoteSel.add(new Option(`${g.label} (${mb(g.bytes)})`, g.id));

ui.remoteBtn.addEventListener('click', async () => {
  const game = REMOTE_GAMES.find((g) => g.id === ui.remoteSel.value);
  if (!game || busy) return;
  if (!confirm(`Descarregar ${game.label} (${mb(game.bytes)}) da internet?\n` +
    'Só é preciso uma vez: os ficheiros ficam guardados no browser.')) return;

  navigator.storage?.persist?.().catch(() => {});
  setBusy(true);
  ui.importBar.value = 0;
  const t0 = performance.now();

  try {
    const zip = await downloadRemoteZip(game, (done, total, name) => {
      ui.importBar.value = total ? done / total : 0;
      ui.importText.textContent = `⬇ ${mb(done)} / ${mb(total)} · ${name}`;
    });
    ui.importBar.value = 0;
    const res = await importZip(zip, (done, total, name) => {
      ui.importBar.value = total ? done / total : 0;
      ui.importText.textContent = `📦 ${mb(done)} / ${mb(total)} · ${name}`;
    });
    const s = ((performance.now() - t0) / 1000).toFixed(0);
    ui.importText.textContent = `Concluído: ${res.files} ficheiros (${mb(res.bytes)}) em ${s}s.`;
  } catch (e) {
    console.error(e);
    ui.importText.textContent = '❌ ' + (e.message || e);
  } finally {
    setBusy(false);
    refresh();
  }
});

ui.wipeBtn.addEventListener('click', async () => {
  if (busy) return;
  if (!confirm('Apagar todos os ficheiros do jogo, saves e configurações guardados neste browser?')) return;
  try {
    await wipe();
  } catch (e) {
    alert(e.message);
  }
  refresh();
});

// ---------- play ----------
// Engine log, kept in localStorage so it survives a crash or a reload: after a problem
// the launcher shows it and it can be copied.
const LASTLOG_KEY = 'hlmobile.lastlog';
const logBuf = [];
let logTimer = 0;
function saveLog() {
  clearTimeout(logTimer);
  logTimer = 0;
  try {
    localStorage.setItem(LASTLOG_KEY, JSON.stringify({ at: Date.now(), version: APP_VERSION, lines: logBuf }));
  } catch { /* storage full: keep going */ }
}

// The engine writes straight to console.log (emscripten_console_log), not to the
// Module.print callback, so the console itself is captured while playing.
const consoleLog = console.log.bind(console);
function captureConsole() {
  for (const k of ['log', 'warn', 'error']) {
    const orig = console[k].bind(console);
    console[k] = (...a) => {
      orig(...a);
      pushLine((k === 'log' ? '' : `[${k}] `) + a.map((x) => (x instanceof Error ? x.stack || x.message : String(x))).join(' '));
    };
  }
}

function log(line) {
  consoleLog(line);
  pushLine(line);
}

function pushLine(line) {
  logBuf.push(String(line));
  // keep the first 80 lines (startup diagnosis) and the most recent ones
  if (logBuf.length > 3000) logBuf.splice(80, logBuf.length - 2500);
  if (!logTimer) logTimer = setTimeout(saveLog, 1500);
  if (ui.log.hidden) return;
  ui.log.textContent += line + '\n';
  if (ui.log.textContent.length > 20000) ui.log.textContent = ui.log.textContent.slice(-15000);
  ui.log.scrollTop = ui.log.scrollHeight;
}

function setLoading(text) {
  ui.loading.hidden = !text;
  ui.loadingText.textContent = text;
}

function nextFrame(ms = 0) {
  return new Promise((r) => setTimeout(r, ms));
}

async function enterFullscreenLandscape() {
  try {
    if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    }
  } catch { /* iOS Safari: no fullscreen API for elements, the PWA mode covers it */ }
  try {
    await screen.orientation?.lock?.('landscape');
  } catch { /* not supported / not in fullscreen */ }
}

async function waitForLandscape() {
  if (innerWidth >= innerHeight) return;
  await new Promise((resolve) => {
    const check = () => {
      if (innerWidth >= innerHeight) {
        removeEventListener('resize', check);
        resolve();
      }
    };
    addEventListener('resize', check);
  });
}

// Phones/tablets: the main input is a finger (coarse pointer, no hover). A PC with a
// touchscreen still has a mouse as main input, so it gets no virtual controls.
function isTouchDevice() {
  return matchMedia('(pointer: coarse) and (hover: none)').matches ||
    (navigator.maxTouchPoints > 0 && !matchMedia('(any-pointer: fine)').matches);
}

ui.playBtn.addEventListener('click', async () => {
  saveSettings();
  ui.playBtn.disabled = true;

  // Must run inside the tap (user gesture) for fullscreen + audio to be allowed.
  await enterFullscreenLandscape();

  ui.launcher.hidden = true;
  ui.stage.hidden = false;
  ui.stage.classList.add('playing');
  ui.log.hidden = !ui.logChk.checked;
  setLoading('Roda para a horizontal…');

  await waitForLandscape();
  await nextFrame(350); // let the viewport settle after rotating

  const scale = Math.min(parseFloat(ui.qualitySel.value), devicePixelRatio || 1);
  const width = Math.round(innerWidth * scale);
  const height = Math.round(innerHeight * scale);
  log(`Resolução: ${width}x${height} (ecrã ${innerWidth}x${innerHeight}, escala ${scale})`);

  window.addEventListener('beforeunload', (e) => {
    e.preventDefault();
    e.returnValue = '';
  });

  try {
    const { startGame, diagnose } = await import('./game.js');
    logBuf.length = 0;
    captureConsole();
    log(`HL Mobile versão ${APP_VERSION} · ${navigator.userAgent}`);

    // The engine reports problems with alert() ("Xash Warning"/"Xash Error"). Record the
    // message plus a filesystem diagnosis in the log before the popup blocks the page.
    const nativeAlert = window.alert.bind(window);
    let xash;
    window.alert = (msg) => {
      log('[POPUP] ' + String(msg).replace(/\n+/g, ' | '));
      try { diagnose(xash, ui.gameSel.value || 'valve', log); } catch (e) { log('diagnose: ' + e); }
      saveLog();
      // Put the relevant lines in the popup itself, so a screenshot is enough.
      nativeAlert(`${msg}\n\n— Diagnóstico HL Mobile v${APP_VERSION} —\n${summarize(logBuf).join('\n')}`);
      // engine command output can only be asked for once the engine is not mid-frame
      setTimeout(() => { try { xash?.Cmd_ExecuteString('fs_path'); } catch { /* engine gone */ } saveLog(); }, 0);
      setTimeout(saveLog, 3000);
    };

    xash = window.hlMobile = await startGame({
      canvas: ui.canvas,
      game: ui.gameSel.value || 'valve',
      width,
      height,
      renderer: ui.rendererSel.value,
      touch: isTouchDevice(),
      extraArgs: ui.argsInput.value.split(/\s+/).filter(Boolean),
      relay: { relayUrl: $('mpRelay').value.trim() },
      log,
      status: setLoading,
    });
    // search paths (shows which folder the engine writes to); logged a moment after start
    setTimeout(() => { try { xash.Cmd_ExecuteString('fs_path'); } catch { /* ignore */ } }, 8000);
    // multijogador: o botão MP só aparece quando o motor está de pé, e uma
    // ligação pedida no launcher é executada assim que o motor arranca.
    ui.mpFab.hidden = false;
    if (pendingConnect) {
      const addr = pendingConnect;
      pendingConnect = '';
      setTimeout(() => execConnect(addr), 1500);
    }
    ui.canvas.focus();
  } catch (e) {
    console.error(e);
    ui.log.hidden = false;
    log('ERRO: ' + (e?.stack || e));
    setLoading('❌ ' + (e?.message || e) + ' — vê a consola em baixo. Toca para voltar.');
    ui.loading.style.pointerEvents = 'auto';
    ui.loading.addEventListener('click', () => location.reload(), { once: true });
  }
});

// Block pinch-zoom / double-tap zoom / long-press menu while playing.
ui.stage.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('gesturestart', (e) => e.preventDefault());

function showError(msg) {
  if (ui.stage.hidden) return console.error(msg);
  ui.log.hidden = false;
  log('ERRO: ' + msg);
}
window.addEventListener('error', (e) => showError(e.message));
window.addEventListener('unhandledrejection', (e) => showError(e.reason?.message || e.reason));

// ---------- multijogador ----------
let pendingConnect = '';
let mpUI = null;

// Nome do jogador (sem aspas, que rebentavam o comando) + ligação direta.
function mpPlayerName() {
  return ($('mpName').value.trim() || 'player').replace(/"/g, '');
}

function execConnect(addr) {
  const xash = window.hlMobile;
  if (!xash || xash.exited) return;
  log(`A ligar a ${addr}…`);
  try {
    xash.Cmd_ExecuteString(`name "${mpPlayerName()}"`);
    xash.Cmd_ExecuteString(`connect ${addr}`);
  } catch (e) {
    log('ERRO ao ligar: ' + e);
  }
}

$('mpOpenBtn').addEventListener('click', async () => {
  saveSettings();
  if (!mpUI) {
    const { initMultiplayer } = await import('./browser.js');
    mpUI = initMultiplayer({
      log,
      getGame: () => ui.gameSel.value || 'valve',
      onConnect: (addr, label) => {
        saveSettings();
        if (window.hlMobile && !window.hlMobile.exited) execConnect(addr);
        else if (!ui.playBtn.disabled) {
          pendingConnect = addr;
          log(`Ligação a ${label} em fila: o jogo vai arrancar.`);
          ui.playBtn.click();
        } else {
          alert('Instala primeiro os dados do jogo (⬇ Descarregar e instalar).');
        }
      },
    });
  }
  mpUI.open();
});

// ---------- offline / install ----------
if ('serviceWorker' in navigator && isSecureContext) {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW:', e));
}

// Lines that explain save/write problems, newest last, kept short for a screenshot.
const RELEVANT = /POPUP|escrita em|Permiss|FS_SysOpen|SaveGameState|can't open|couldn't|denied|errno|ENO[A-Z]+|EACCES|EPERM|rename|\bwrite\b| gamedir$|Argumentos|ignorePermissions|\[error\]/i;
const NOISE = /Could not load (model|sound)|FS_LoadSound|Localize_AddToDict|overviews\/|physics API|save data file|\(\d+ files\)/;
function summarize(lines, max = 14) {
  const out = [];
  for (const l of lines) {
    if (!RELEVANT.test(l) || NOISE.test(l)) continue;
    const short = l.replace(/^\[\d\d:\d\d:\d\d\] /, '').replace(/\[DIAG\] /, '');
    if (out[out.length - 1] !== short) out.push(short.length > 160 ? short.slice(0, 157) + '…' : short);
  }
  return out.slice(-max);
}

// ---------- last log ----------
function showLastLog() {
  let data;
  try { data = JSON.parse(localStorage.getItem(LASTLOG_KEY) || 'null'); } catch { data = null; }
  if (!data?.lines?.length) return;
  $('lastLogCard').hidden = false;
  const when = new Date(data.at).toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'short' });
  const popups = data.lines.filter((l) => l.startsWith('[POPUP]')).length;
  $('lastLogInfo').textContent = `Sessão de ${when} (versão ${data.version}) · ${data.lines.length} linhas` +
    (popups ? ` · ⚠️ ${popups} aviso(s) do motor` : '');
  $('lastLogSummary').textContent = summarize(data.lines, 20).join('\n') || '(sem erros relevantes)';
  $('lastLog').value = data.lines.join('\n');
  $('lastLog').scrollTop = $('lastLog').scrollHeight;
}
$('copyLogBtn').addEventListener('click', async () => {
  const text = $('lastLog').value;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    $('lastLog').select();
    document.execCommand('copy');
  }
  $('copyLogBtn').textContent = '✅ Copiado';
  setTimeout(() => { $('copyLogBtn').textContent = '📋 Copiar log'; }, 2000);
});
addEventListener('pagehide', () => { if (logBuf.length) saveLog(); });

// Shows when the site was last deployed: GitHub Pages (and serve.py) send the files'
// Last-Modified date. HEAD requests skip the service worker, so this is always live.
async function showVersion() {
  const el = $('version');
  try {
    const r = await fetch('js/app.js', { method: 'HEAD', cache: 'no-store' });
    const lm = r.headers.get('Last-Modified');
    const when = lm
      ? new Date(lm).toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'short' })
      : 'data desconhecida';
    el.textContent = `Versão ${APP_VERSION} · atualizado em ${when}`;
  } catch {
    el.textContent = `Versão ${APP_VERSION} · offline`;
  }
}

showVersion();
showLastLog();
refresh();
