/**
 * ViViD Edit の Windows 版。Web 版（docs/ と同じもの）を、専用の窓で開くだけの薄い入れ物。
 *
 * - 中身は `vivid://app/` という自分だけの住所で配る。`file://` では Worker も fetch も通らず、文字起こしが動かないため。
 *   ポートを開かないので、ほかのアプリやネットワークからは触れない
 * - 画面側には Node の機能を渡さない（sandbox・contextIsolation）。preload も無い
 * - 新しい版は裏で取っておき、閉じたときに入れ替える。書き出し中に閉じようとしたら、先に聞く
 * - 書き出した動画などは、聞かずに決めたフォルダへ保存する（はじめは「ビデオ」の中の ViViD Edit）
 */
const { app, BrowserWindow, Menu, Notification, desktopCapturer, dialog, protocol, screen, session, shell } = require('electron');
const { autoUpdater } = require('electron-updater');
const fs = require('node:fs');
const path = require('node:path');

const ORIGIN = 'vivid://app';
const WEB = path.join(__dirname, 'web');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'vivid', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } },
]);
app.setAppUserModelId('com.oz-k17.vivid-edit');

// ---- 設定（保存先・窓の大きさ） ----

const settingsFile = () => path.join(app.getPath('userData'), 'desktop.json');
function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  } catch {
    return {};
  }
}
function writeSettings(change) {
  try {
    fs.writeFileSync(settingsFile(), JSON.stringify({ ...readSettings(), ...change }));
  } catch {
    /* 覚えられなくても動く */
  }
}

/** 保存先。前に選んだフォルダが無くなっていたら（外した USB など）、はじめの場所へ戻す。 */
function saveDir() {
  const chosen = readSettings().saveDir;
  if (chosen && fs.existsSync(chosen)) return chosen;
  const dir = path.join(app.getPath('videos'), 'ViViD Edit');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 同じ名前があれば「名前 (2).mp4」にする。書いている最中のものとも重ねない。 */
const writing = new Set();
function freePath(dir, filename) {
  const { name, ext } = path.parse(path.basename(filename) || 'vivid-edit');
  for (let n = 1; ; n += 1) {
    const file = path.join(dir, n === 1 ? `${name}${ext}` : `${name} (${n})${ext}`);
    if (!writing.has(file) && !fs.existsSync(file)) return file;
  }
}

// ---- 中身を配る ----

async function serve(request) {
  const url = new URL(request.url);
  let relative;
  try {
    relative = decodeURIComponent(url.pathname);
  } catch {
    return new Response('', { status: 400 });
  }
  const file = path.join(WEB, relative.endsWith('/') ? `${relative}index.html` : relative);
  if (url.host !== 'app' || !file.startsWith(WEB + path.sep)) return new Response('', { status: 404 });
  let body;
  try {
    body = await fs.promises.readFile(file);
  } catch {
    // 「置いてあるか」を HEAD で確かめる所があるので、無いものは無いと返す。
    return new Response('', { status: 404 });
  }
  return new Response(request.method === 'HEAD' ? null : body, {
    headers: {
      'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      // CPU での文字起こしを、複数のコアで回せるようにする（SharedArrayBuffer に要る）。
      'cross-origin-opener-policy': 'same-origin',
      'cross-origin-embedder-policy': 'credentialless',
    },
  });
}

// ---- 終わりかた ----

/** 窓を 1 つ閉じるのではなく、ソフトごと終わろうとしているか。 */
let quitting = false;
/** 終わるときに新しい版へ入れ替え、そのまま開き直すか（ふつうは入れ替えるだけ）。 */
let restartToUpdate = false;
app.on('before-quit', () => {
  quitting = true;
});

const waiting = [];
/** フォルダへ書いている最中のものが無くなったら呼ぶ。 */
function whenSaved(work) {
  if (writing.size === 0) work();
  else waiting.push(work);
}

// ---- 窓 ----

const inside = (url) => url.startsWith(`${ORIGIN}/`);
function openOutside(url) {
  if (/^https:\/\//.test(url)) void shell.openExternal(url);
}

const webPreferences = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  spellcheck: false,
  // 最小化したり裏に回したりしても、書き出しを遅くしない。
  backgroundThrottling: false,
};

function createWindow() {
  const { width = 1440, height = 900, maximized = false } = readSettings().window ?? {};
  const win = new BrowserWindow({ width, height, minWidth: 900, minHeight: 600, backgroundColor: '#141717', show: false, webPreferences });
  win.once('ready-to-show', () => (maximized ? win.maximize() : win.show()));
  win.on('close', (event) => {
    const { width: w, height: h } = win.getNormalBounds();
    writeSettings({ window: { width: w, height: h, maximized: win.isMaximized() } });
    // 動画をフォルダへ書いている最中に閉じると、途中までのファイルになる。書き終えてから閉じる。
    if (writing.size === 0) return;
    event.preventDefault();
    whenSaved(() => (quitting ? app.quit() : win.isDestroyed() || win.close()));
  });
  void win.loadURL(`${ORIGIN}/index.html`);
}

function openManual() {
  const win = new BrowserWindow({ width: 1000, height: 860, webPreferences });
  void win.loadURL(`${ORIGIN}/${encodeURIComponent('使い方.html')}`);
}

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (inside(url)) return { action: 'allow', overrideBrowserWindowOptions: { width: 1280, height: 860, backgroundColor: '#141717', webPreferences } };
    openOutside(url);
    return { action: 'deny' };
  });
  // 書き出し中（画面側が beforeunload で止めている）。何もしなければ窓は残る。答えを待つ間も、書き出しは進む。
  let asking = false;
  contents.on('will-prevent-unload', () => {
    const win = BrowserWindow.fromWebContents(contents);
    if (!win || asking) return;
    asking = true;
    void dialog
      .showMessageBox(win, {
        type: 'warning',
        title: 'ViViD Edit',
        message: '書き出しの途中です',
        detail: 'いま閉じると、書き出しはやり直しになります。',
        buttons: ['書き出しを続ける', '閉じる'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      .then(({ response }) => {
        asking = false;
        if (response === 0) {
          quitting = false;
          restartToUpdate = false;
          return;
        }
        whenSaved(() => {
          if (!win.isDestroyed()) win.destroy();
          if (quitting) app.quit();
        });
      });
  });
  // 画面の外へファイルを落としたときなどに、編集画面ごと別のものへ移らないようにする。
  contents.on('will-navigate', (event) => {
    if (inside(event.url)) return;
    event.preventDefault();
    openOutside(event.url);
  });
  contents.on('render-process-gone', (_e, details) => {
    if (details.reason === 'clean-exit') return;
    console.error(`render-process-gone: ${details.reason} ${details.exitCode}`);
    // 答えを待つ間も、ほかの窓や保存は止めない（Sync のほうを使うと、全部が固まる）。
    const asked = dialog.showMessageBox({
      type: 'error',
      message: '画面が止まりました',
      detail: `編集の内容は自動で控えてあります。開き直してください。（${details.reason}）`,
      buttons: ['開き直す', '終了'],
    });
    void asked.then(({ response }) => {
      if (response !== 0) app.quit();
      else if (!contents.isDestroyed()) contents.reload();
    });
  });
});

// ---- 保存 ----

const notices = new Set(); // 押されるまで手放さない（片付けられると、押しても何も起きなくなる）
function notify(title, body, onClick) {
  if (!Notification.isSupported()) return;
  const notice = new Notification({ title, body });
  notices.add(notice);
  notice.on('click', () => {
    onClick?.();
    notices.delete(notice);
  });
  notice.on('close', () => notices.delete(notice));
  notice.show();
}

function setupDownloads(ses) {
  ses.on('will-download', (_event, item) => {
    let file;
    try {
      file = freePath(saveDir(), item.getFilename());
    } catch {
      return; // 保存先を作れないときは、Windows の「名前を付けて保存」に任せる
    }
    writing.add(file);
    item.setSavePath(file);
    item.once('done', (_e, state) => {
      writing.delete(file);
      if (writing.size === 0) for (const work of waiting.splice(0)) setImmediate(work);
      if (state === 'cancelled') return;
      if (state !== 'completed') {
        dialog.showErrorBox('保存できませんでした', `${file}\n\n空き容量と、保存先のフォルダに書き込めるかを確かめてください。`);
        return;
      }
      notify('保存しました', `${path.basename(file)}\n押すと、フォルダを開きます`, () => shell.showItemInFolder(file));
    });
  });
}

async function chooseSaveDir() {
  const picked = await dialog.showOpenDialog({ title: '書き出した動画の保存先', defaultPath: saveDir(), properties: ['openDirectory', 'createDirectory'] });
  if (!picked.canceled && picked.filePaths[0]) writeSettings({ saveDir: picked.filePaths[0] });
}

// ---- 自動更新 ----

const CHECK_EVERY = 6 * 60 * 60 * 1000;
/** 'none' … 入れたものではない（開発用） / 'idle' / 'loading' … 取っている / 'ready' … 閉じれば入れ替わる */
let updateState = 'none';

function updateLog(level, message) {
  try {
    const file = path.join(app.getPath('userData'), 'updater.log');
    if (fs.existsSync(file) && fs.statSync(file).size > 200_000) fs.rmSync(file);
    fs.appendFileSync(file, `${new Date().toISOString()} ${level} ${message}\n`);
  } catch {
    /* 記録できなくても動く */
  }
}

/** 裏で取っておき、ソフトを閉じたときに入れ替える。作業の途中で止めたり、開き直したりはしない。 */
function setupUpdates() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  updateState = 'idle';
  autoUpdater.logger = { info: (m) => updateLog('info', m), warn: (m) => updateLog('warn', m), error: (m) => updateLog('error', m), debug: () => undefined };
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  const set = (state) => {
    if (updateState === 'ready') return;
    updateState = state;
    setupMenu();
  };
  autoUpdater.on('update-available', () => set('loading'));
  autoUpdater.on('update-not-available', () => set('idle'));
  autoUpdater.on('error', () => set('idle'));
  autoUpdater.on('update-downloaded', () => {
    if (updateState === 'ready') return;
    set('ready');
    notify('新しい版の用意ができました', 'ソフトを閉じると、入れ替わります');
  });
  // つながらないときは黙って次を待つ。
  const check = () => updateState === 'ready' || void autoUpdater.checkForUpdates().catch(() => undefined);
  setTimeout(check, 5000);
  setInterval(check, CHECK_EVERY);
}

async function checkNow() {
  let message = '新しい版が見つかりました';
  let detail = '裏で取っています。終わったら知らせます。';
  try {
    const found = await autoUpdater.checkForUpdates();
    if (!found?.isUpdateAvailable) [message, detail] = ['いちばん新しい版です', ''];
  } catch {
    [message, detail] = ['確かめられませんでした', 'ネットにつながっているかを見て、もう一度試してください。'];
  }
  await dialog.showMessageBox({ type: 'info', title: 'ViViD Edit', message, detail, buttons: ['OK'] });
}

app.on('will-quit', () => {
  if (updateState === 'ready' && restartToUpdate) autoUpdater.quitAndInstall(true, true);
});

// ---- 許可 ----

const ALLOWED = new Set(['media', 'display-capture', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'persistent-storage', 'fileSystem', 'local-fonts']);
function setupPermissions(ses) {
  ses.setPermissionRequestHandler((contents, permission, callback) => callback(inside(contents.getURL()) && ALLOWED.has(permission)));
  ses.setPermissionCheckHandler((_contents, permission, origin) => origin.replace(/\/$/, '') === ORIGIN && ALLOWED.has(permission));
  // 画面の録画: 窓を選ぶ画面は無いので、いまカーソルのある画面を丸ごと録る（パソコンの音も入る）。
  ses.setDisplayMediaRequestHandler((request, callback) => {
    if (!inside(`${request.securityOrigin.replace(/\/$/, '')}/`)) return callback({});
    const here = String(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id);
    desktopCapturer
      .getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } })
      .then((sources) => {
        const video = sources.find((s) => s.display_id === here) ?? sources[0];
        callback(video ? { video, ...(request.audioRequested ? { audio: 'loopback' } : {}) } : {});
      })
      .catch(() => callback({}));
  });
}

// ---- メニュー（編集画面のショートカットとぶつかるので、キーは割り当てない） ----

function setupMenu() {
  const build = () => {
    try {
      return JSON.parse(fs.readFileSync(path.join(WEB, 'version.json'), 'utf8')).stamp;
    } catch {
      return '不明';
    }
  };
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'ファイル',
        submenu: [
          { label: '保存先のフォルダを開く', click: () => void shell.openPath(saveDir()) },
          { label: '保存先を変える…', click: () => void chooseSaveDir() },
          { type: 'separator' },
          { label: '終了', click: () => app.quit() },
        ],
      },
      {
        label: 'ヘルプ',
        submenu: [
          { label: '使い方', click: openManual },
          updateState === 'ready'
            ? {
                label: '新しい版に入れ替えて開き直す',
                click: () => {
                  restartToUpdate = true;
                  app.quit();
                },
              }
            : { label: updateState === 'loading' ? '新しい版を取っています…' : '新しい版を確かめる', enabled: updateState === 'idle', click: () => void checkNow() },
          { label: '配布ページを開く', click: () => openOutside('https://github.com/Oz-k17/ViViD-Edit/releases/tag/windows-preview') },
          { label: `この版: ${build()} / ${app.getVersion()}`, enabled: false },
        ],
      },
    ]),
  );
}

// ---- 起動 ----

// 2 つ開くと、同じ素材の置き場を取り合う。2 つ目は開かず、いまの窓を前に出す。
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.on('window-all-closed', () => app.quit());
  void app.whenReady().then(() => {
    protocol.handle('vivid', serve);
    setupPermissions(session.defaultSession);
    setupDownloads(session.defaultSession);
    setupMenu();
    createWindow();
    setupUpdates();
  });
}
