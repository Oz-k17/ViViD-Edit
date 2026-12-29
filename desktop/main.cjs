/**
 * ViViD Edit の Windows 版。Web 版（docs/ と同じもの）を、専用の窓で開くだけの薄い入れ物。
 *
 * - 中身は `vivid://app/` という自分だけの住所で配る。`file://` では Worker も fetch も通らず、文字起こしが動かないため。
 *   ポートを開かないので、ほかのアプリやネットワークからは触れない
 * - 画面側には Node の機能を渡さない（sandbox・contextIsolation）。preload も無い
 * - 書き出した動画などは、聞かずに決めたフォルダへ保存する（はじめは「ビデオ」の中の ViViD Edit）
 */
const { app, BrowserWindow, Menu, Notification, desktopCapturer, dialog, protocol, screen, session, shell } = require('electron');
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
  win.on('close', () => {
    const { width: w, height: h } = win.getNormalBounds();
    writeSettings({ window: { width: w, height: h, maximized: win.isMaximized() } });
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
      if (state === 'cancelled') return;
      if (state !== 'completed') {
        dialog.showErrorBox('保存できませんでした', `${file}\n\n空き容量と、保存先のフォルダに書き込めるかを確かめてください。`);
        return;
      }
      if (!Notification.isSupported()) return;
      const notice = new Notification({ title: '保存しました', body: `${path.basename(file)}\n押すと、フォルダを開きます` });
      notices.add(notice);
      notice.on('click', () => {
        shell.showItemInFolder(file);
        notices.delete(notice);
      });
      notice.on('close', () => notices.delete(notice));
      notice.show();
    });
  });
}

async function chooseSaveDir() {
  const picked = await dialog.showOpenDialog({ title: '書き出した動画の保存先', defaultPath: saveDir(), properties: ['openDirectory', 'createDirectory'] });
  if (!picked.canceled && picked.filePaths[0]) writeSettings({ saveDir: picked.filePaths[0] });
}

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
          { label: '新しい版を見る', click: () => openOutside('https://github.com/Oz-k17/ViViD-Edit/releases/tag/windows-preview') },
          { label: `この版: ${build()}`, enabled: false },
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
  });
}
