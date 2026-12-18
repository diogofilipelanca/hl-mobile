// Starts the Xash3D FWGS WebAssembly engine with the game data stored by store.js.
import { Xash3D } from '../engine/index.js';
import { MOUNT } from './store.js';
import { relay } from './relay.js';

const ENGINE = new URL('../engine/', import.meta.url).href;
const HL_SERVER = ENGINE + 'hl/hl_emscripten_wasm32.wasm';

// Names the engine asks for -> where they live in this site.
const FILES = {
  'xash.wasm': ENGINE + 'xash.wasm',
  'filesystem_stdio.wasm': ENGINE + 'filesystem_stdio.wasm',
  'libref_webgl2.wasm': ENGINE + 'libref_webgl2.wasm',
  'libref_soft.wasm': ENGINE + 'libref_soft.wasm',
  'cl_dlls/menu_emscripten_wasm32.wasm': ENGINE + 'libmenu.wasm',
  'cl_dlls/client_emscripten_wasm32.wasm': ENGINE + 'hl/client_emscripten_wasm32.wasm',
  'dlls/hl_emscripten_wasm32.wasm': HL_SERVER,
  // Expansions use the Half-Life game code as a fallback (experimental).
  'dlls/opfor_emscripten_wasm32.wasm': HL_SERVER,
  'dlls/bshift_emscripten_wasm32.wasm': HL_SERVER,
};

const EXTRA_LIBS = {
  gearbox: ['dlls/opfor_emscripten_wasm32.wasm'],
  bshift: ['dlls/bshift_emscripten_wasm32.wasm'],
};

function syncfs(FS, populate) {
  return new Promise((resolve, reject) => FS.syncfs(populate, (err) => (err ? reject(err) : resolve())));
}

/**
 * Makes every game file writable, so saves never fail with "permission denied".
 * Files can come back from IndexedDB with read-only modes (older imports, archives
 * that carried their own permissions, other tools writing the same database), and
 * the engine needs to overwrite saves, autosaves (rotated by rename) and the .HL1–.HL3
 * level-transition files. In a browser sandbox Unix permissions protect nothing.
 */
function fixPermissions(FS, game, log) {
  // Emscripten turns permission checks back on when main() starts (initRuntime sets
  // FS.ignorePermissions = false), so pin it to true.
  Object.defineProperty(FS, 'ignorePermissions', { get: () => true, set: () => {}, configurable: true });

  let fixed = 0;
  const walk = (dir) => {
    for (const name of FS.readdir(dir)) {
      if (name === '.' || name === '..') continue;
      const path = `${dir}/${name}`;
      const { mode } = FS.lstat(path);
      if (FS.isDir(mode)) {
        if ((mode & 0o777) !== 0o777) { FS.chmod(path, 0o777); fixed++; }
        walk(path);
      } else if (FS.isFile(mode) && (mode & 0o666) !== 0o666) {
        FS.chmod(path, 0o666);
        fixed++;
      }
    }
  };
  walk(MOUNT);

  // The save folder must be a real directory (a file or a differently-cased "SAVE"
  // left over from an archive would break saving).
  for (const g of new Set(['valve', game])) {
    const base = `${MOUNT}/${g}`;
    if (!FS.analyzePath(base).exists) continue;
    const save = `${base}/save`;
    // The engine's filesystem ignores case, so any entry called "save"/"SAVE"/"Save"
    // that is not a folder can be picked instead of save/ (the Pixelsuft/hl ZIPs ship
    // an empty FILE "valve/SAVE"): then every save fails with "Not a directory".
    for (const name of FS.readdir(base)) {
      if (name.toLowerCase() !== 'save') continue;
      const path = `${base}/${name}`;
      const st = FS.lstat(path);
      if (FS.isDir(st.mode)) continue;
      if (st.size === 0) FS.unlink(path);
      else FS.rename(path, `${path}.broken-${Date.now()}`);
      log(`Corrigido: "${g}/${name}" era um ficheiro, não uma pasta; foi removido.`);
    }
    if (!FS.analyzePath(save).exists) FS.mkdir(save, 0o777);
  }
  if (fixed) log(`Permissões corrigidas em ${fixed} ficheiro(s)/pasta(s).`);

  // Write test where the engine puts saves and level-transition (.HL1) files.
  const probe = `${MOUNT}/${game}/save/.write_test`;
  try {
    FS.writeFile(probe, 'ok');
    FS.unlink(probe);
    log(`Pasta de saves OK: ${MOUNT}/${game}/save`);
  } catch (e) {
    const msg = `Não consigo gravar em ${game}/save (${errName(e)}).`;
    log('ERRO: ' + msg);
    throw new Error(msg + ' Experimenta "Apagar dados" e voltar a instalar o jogo.');
  }
}

function readText(FS, path, max = 600) {
  try {
    return new TextDecoder().decode(FS.readFile(path)).slice(0, max).replace(/\s+/g, ' ').trim();
  } catch {
    return null;
  }
}

function listDir(FS, path) {
  try {
    return FS.readdir(path)
      .filter((n) => n !== '.' && n !== '..')
      .map((n) => {
        const st = FS.lstat(`${path}/${n}`);
        return `${n}${FS.isDir(st.mode) ? '/' : ''}(${(st.mode & 0o777).toString(8)}${FS.isDir(st.mode) ? '' : ',' + st.size})`;
      });
  } catch (e) {
    return [`<erro: ${e?.code || e?.message || e}>`];
  }
}

const ERRNO = { 2: 'EACCES (sem permissão)', 20: 'EEXIST', 31: 'EISDIR', 44: 'ENOENT (não existe)', 54: 'ENOTDIR (não é pasta)', 63: 'EPERM (operação não permitida)', 48: 'ENOMEM?', 51: 'ENOSPC (sem espaço)' };
function errName(e) {
  if (e?.errno !== undefined) return `${e.errno} ${ERRNO[e.errno] || ''}`.trim();
  return String(e?.message || e);
}

/** Logs what matters for "can't write" problems: folders, modes, game config, a write test. */
export function diagnose(xash, game, log) {
  const FS = xash?.em?.FS;
  if (!FS) return log('[DIAG] motor ainda não iniciado');
  log(`[DIAG] cwd=${FS.cwd()} ignorePermissions=${FS.ignorePermissions}`);
  log(`[DIAG] ${MOUNT}: ${listDir(FS, MOUNT).join(' ')}`);
  for (const g of new Set(['valve', game])) {
    const base = `${MOUNT}/${g}`;
    const top = listDir(FS, base);
    log(`[DIAG] ${g}/ (${top.length}): ${top.slice(0, 80).join(' ')}`);
    log(`[DIAG] ${g}/save: ${listDir(FS, base + '/save').slice(0, 40).join(' ')}`);
    for (const f of ['liblist.gam', 'gameinfo.txt']) {
      const t = readText(FS, `${base}/${f}`);
      if (t !== null) log(`[DIAG] ${g}/${f}: ${t}`);
    }
    const probe = `${base}/save/.diag_write`;
    try {
      FS.writeFile(probe, 'ok');
      FS.unlink(probe);
      log(`[DIAG] escrita em ${g}/save: OK`);
    } catch (e) {
      log(`[DIAG] escrita em ${g}/save FALHOU: ${errName(e)}`);
    }
  }
}

/**
 * @param {object} o
 * @param {HTMLCanvasElement} o.canvas
 * @param {string} o.game       game folder, e.g. "valve"
 * @param {number} o.width
 * @param {number} o.height
 * @param {'gles3compat'|'soft'} o.renderer
 * @param {boolean} o.touch     show the engine's on-screen touch controls
 * @param {string[]} o.extraArgs
 * @param {(line:string)=>void} o.log
 * @param {(text:string)=>void} o.status
 */
export async function startGame(o) {
  const args = [
    '-windowed',
    '-width', String(o.width),
    '-height', String(o.height),
    '+touch_enable', o.touch ? '1' : '0',
    // developer mode makes the engine write its console to the browser console, which
    // is captured into the log; notify lines stay off the screen (con_notifytime 0).
    '-dev', '1', '+con_notifytime', '0',
    ...(o.game && o.game !== 'valve' ? ['-game', o.game] : []),
    ...o.extraArgs,
  ];

  o.status('A carregar o motor…');
  const xash = new Xash3D({
    canvas: o.canvas,
    renderer: o.renderer,
    arguments: args,
    filesMap: { ...FILES },
    dynamicLibraries: [...(EXTRA_LIBS[o.game] || [])],
    module: {
      locateFile: (p) => FILES[p] ?? ENGINE + p,
      print: o.log,
      printErr: o.log,
      onExit: () => location.reload(),
    },
  });
  // Rede do multijogador: todas as chamadas de rede do WASM passam a ir ter ao
  // relay (bridge WebSocket→UDP). Sem bridge ligado o motor nota apenas a falta
  // de UDP (os pacotes são simplesmente descartados) — o modo solo não muda.
  relay.configure(o.relay || {});
  xash.net = relay.net;
  relay.ensure();
  await xash.init();

  const { FS } = xash.em;
  o.status('A ler os ficheiros do jogo…');
  FS.mkdir(MOUNT);
  FS.mount(FS.filesystems.IDBFS, { autoPersist: true }, MOUNT);
  await syncfs(FS, true);
  fixPermissions(FS, o.game || 'valve', o.log);
  o.log(`Argumentos: ${args.join(' ')}`);
  diagnose(xash, o.game || 'valve', o.log);

  // Engine add-ons (menu graphics, touch button icons). Only written once so it is not
  // re-saved to IndexedDB on every launch.
  if (!FS.analyzePath(MOUNT + '/extras.pk3').exists) {
    const r = await fetch(ENGINE + 'valve/extras.pk3');
    if (!r.ok) throw new Error('Falha ao descarregar extras.pk3');
    FS.writeFile(MOUNT + '/extras.pk3', new Uint8Array(await r.arrayBuffer()));
  }

  FS.chdir(MOUNT);

  // Saves and settings are persisted automatically (autoPersist); flush again when the
  // app goes to the background, because the phone may kill the tab.
  const flush = () => syncfs(FS, false).catch((e) => o.log('Erro a gravar: ' + e));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush();
  });
  window.addEventListener('pagehide', flush);

  o.status('');
  xash.main();
  return xash;
}
