/**
 * ソフト版を実際に起動して、開く → 取り込む → 書き出す → 閉じて開き直す → 文字起こし まで通す。
 *
 *   node test/e2e.mjs                      … 手元の electron で main.cjs を動かす
 *   node test/e2e.mjs <ViViD Edit.exe>     … 組み立てたもの・入れたものを動かす
 *   VIVID_SPEECH=1 を付けると、本物のモデル（約 200MB）を取ってきて文字起こしまでする
 *
 * sample.mp4 の声は Open JTalk（音声: HTS Voice "NIT ATR503 M001"、名古屋工業大学、CC BY 3.0）で作ったもの。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const here = import.meta.dirname;
const exe = process.argv[2];
const shots = path.join(here, '..', 'out', 'shots');
mkdirSync(shots, { recursive: true });
const data = mkdtempSync(path.join(tmpdir(), 'vivid-data-'));
// Windows では、はじめの保存先（本物の「ビデオ」）をそのまま見る。ほかでは一時の場所を保存先に選んでおく。
const windows = process.platform === 'win32';
const saved = windows ? path.join(homedir(), 'Videos', 'ViViD Edit') : mkdtempSync(path.join(tmpdir(), 'vivid-videos-'));
if (!windows) writeFileSync(path.join(data, 'desktop.json'), JSON.stringify({ saveDir: saved }));
const PORT = 9333;

let failed = 0;
const ok = (name, good, detail = '') => {
  if (!good) failed += 1;
  console.log(`${good ? 'PASS' : 'FAIL'}  ${name}${detail ? `  :: ${detail}` : ''}`);
};
const errors = [];
const until = async (test, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) if (await test()) return true;
  return false;
};
/** 画面に中身が出ていて、応えるか。 */
const alive = async (list) => {
  const target = (await list()).find((t) => t.type === 'page' && t.url.startsWith('vivid://app/index.html'));
  if (!target) return false;
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    return await new Promise((resolve) => {
      setTimeout(() => resolve(false), 8000);
      socket.onerror = () => resolve(false);
      socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: "document.querySelector('#root > *') !== null", returnByValue: true } }));
      socket.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.id === 1) resolve(message.result?.result?.value === true);
      };
    });
  } finally {
    socket.close();
  }
};

/** 使う人と同じように起動し、画面のほうへだけつなぐ（playwright の _electron は、Windows でつながらないまま止まる）。 */
const launch = async () => {
  const command = exe ?? createRequire(import.meta.url)('electron');
  const args = [...(exe ? [] : [path.join(here, '..')]), `--user-data-dir=${data}`, `--remote-debugging-port=${PORT}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];
  const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'] });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const list = () => fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json(), () => []);
  if (!(await until(async () => (await list()).some((t) => t.url.startsWith('vivid://')), 60000))) throw new Error('窓が開きません');
  // 先に、画面が本当に出ているかを playwright を通さずに見る（ソフトが固まっていれば、ここで落ちる）。
  if (!(await until(() => alive(list), 45000))) throw new Error('窓は開いたが、画面が応えません');
  // 出ていても、playwright がまれにつながらないまま止まる（2027-01-01 の Windows）。画面が応えている間だけ、つなぎ直す。
  let browser = null;
  for (let n = 1; !browser; n += 1) {
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 20000 }).catch(async (error) => {
      if (n === 3 || !(await alive(list))) throw error;
      console.log(`（画面は応えているので、つなぎ直します ${n}）`);
      return null;
    });
  }
  const context = browser.contexts()[0];
  // playwright はダウンロードを自分の置き場へ横取りする。ソフトの保存を確かめたいので、やめさせる。
  await (await browser.newBrowserCDPSession()).send('Browser.setDownloadBehavior', { behavior: 'default' });
  const main = context.pages().find((p) => p.url().startsWith('vivid://app/index.html'));
  main.on('pageerror', (e) => errors.push(String(e)));
  await main.waitForSelector('#root > *', { timeout: 30000 });
  const close = async () => {
    await main.close(); // 窓の × と同じ。最後の窓なので、ソフトも終わる
    const done = await Promise.race([exited.then(() => true), new Promise((r) => setTimeout(() => r(false), 15000))]);
    ok('窓を閉じると、ソフトも終わる', done);
    if (!done) child.kill();
    await browser.close().catch(() => {});
  };
  const gone = (ms) => Promise.race([exited.then(() => true), new Promise((r) => setTimeout(() => r(false), ms))]);
  return { app: { context, close, gone }, page: main };
};
const step = async (name, work) => {
  try {
    await work();
  } catch (error) {
    ok(name, false, String(error).slice(0, 500));
  }
};
const clipsOf = (page) => page.locator('.tl-clip').count();

let { app, page } = await launch();
await step('起動', async () => {
  const env = await page.evaluate(async () => ({
    url: location.href,
    secure: isSecureContext,
    isolated: crossOriginIsolated,
    node: typeof window.require,
    opfs: await navigator.storage.getDirectory().then(() => true, () => false),
    h264: (await VideoEncoder.isConfigSupported({ codec: 'avc1.640028', width: 1080, height: 1920, bitrate: 8e6, framerate: 30 })).supported,
    aac: (await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 })).supported,
  }));
  console.log('環境', JSON.stringify(env));
  ok('専用の窓で開く', env.url.startsWith('vivid://app/') && env.secure);
  ok('CPU を複数使える（SharedArrayBuffer）', env.isolated);
  ok('画面側に Node の機能が漏れていない', env.node === 'undefined');
  ok('大きい書き出しに使うファイル領域（OPFS）がある', env.opfs);
  if (process.platform === 'win32') ok('H.264 で書き出せる', env.h264);
  const parts = await page.evaluate(async () => Promise.all(['whisper/worker.js', 'whisper/transformers.min.js', 'whisper/ort/ort-wasm-simd-threaded.asyncify.wasm', '%2e%2e/main.cjs', '..%2fmain.cjs', '..%5cmain.cjs', 'nai.js'].map(async (u) => (await fetch(u, { method: 'HEAD' })).status)));
  ok('文字起こしの部品が入っている。外側のファイルと無いものは 404', parts.join() === '200,200,200,404,404,404,404', parts.join());
});

/** 作品がある人は、選ぶ画面から始まる。いちばん新しいものを開く。 */
const reopen = async () => {
  const card = page.locator('.project-open').first();
  await card.waitFor({ timeout: 15000 });
  await card.click();
};

await step('取り込み', async () => {
  await page.waitForSelector('.getting-started', { timeout: 20000 });
  await page.locator('.getting-started input[type=file]').setInputFiles(path.join(here, 'sample.mp4'));
  await page.locator('.auto-finish').waitFor({ timeout: 60000 });
  await page.locator('.auto-finish').getByRole('button', { name: '自分で編集する' }).click();
  ok('H.264・AAC の MP4 を取り込める', (await clipsOf(page)) > 0);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(shots, 'editor.png') });
});

const exportOnce = async () => {
  await page.getByRole('button', { name: /書き出/ }).first().click();
  await page.locator('.modal.wide-modal').waitFor();
  await page.screenshot({ path: path.join(shots, 'export.png') });
  const files = () => (existsSync(saved) ? readdirSync(saved) : []);
  const before = new Set(files());
  await page.locator('.modal.wide-modal').getByRole('button', { name: /^書き出す|書き出しを始める|書き出し開始/ }).first().click();
  const fresh = () => files().filter((f) => !before.has(f) && /\.(mp4|webm)$/.test(f));
  // できあがると、聞かずに保存する（「もう一度ダウンロード」は押さない）。
  await until(() => fresh().length > 0, 150000);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(shots, 'exported.png') });
  return fresh().map((f) => path.join(saved, f));
};
await step('書き出し', async () => {
  const made = await exportOnce();
  const [file] = made;
  ok(windows ? '書き出した動画が「ビデオ\\ViViD Edit」に入る' : '書き出した動画が、選んだ保存先に入る', !!file, file ? `${path.basename(file)} ${statSync(file).size}` : 'できていない');
  ok('1 回の書き出しで、1 つだけ保存する', made.length === 1, made.map((f) => path.basename(f)).join());
  if (!file) return;
  const bytes = readFileSync(file).toString('latin1');
  const codecs = ['avc1', 'hvc1', 'vp09', 'av01', 'mp4a', 'Opus'].filter((c) => bytes.includes(c));
  // Linux の electron は AAC を書けず WebM になるので、中身は Windows でだけ見る。
  if (process.platform === 'win32') ok('中身は H.264・AAC の MP4', bytes.slice(4, 8) === 'ftyp' && codecs.includes('avc1') && codecs.includes('mp4a'), codecs.join());
  await page.keyboard.press('Escape');
});

if (windows) {
  await step('書き出し中に閉じる', async () => {
    const press = (button) => {
      const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'dialog.ps1'), '-Button', button], { encoding: 'utf8' });
      return { good: r.status === 0, text: `${r.stdout} ${r.stderr}`.trim().slice(0, 300) };
    };
    const cdp = await page.context().newCDPSession(page);
    const begin = async () => {
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 12 }); // 答える前に書き出しが終わらないように
      if (!(await page.locator('.modal.wide-modal').isVisible())) await page.getByRole('button', { name: /書き出/ }).first().click();
      await page.locator('.modal.wide-modal').getByRole('button', { name: /^書き出す|書き出しを始める|書き出し開始/ }).first().click();
      await page.waitForTimeout(1500);
    };
    const count = () => readdirSync(saved).filter((f) => /\.mp4$/.test(f)).length;
    const had = count();
    await begin();
    const stay = press('書き出しを続ける');
    await page.waitForTimeout(1000);
    ok('書き出し中に窓を閉じようとすると聞かれ、「続ける」で残る', stay.good && (await clipsOf(page)) > 0, stay.text);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    ok('続けた書き出しは、最後まで終わって保存される', await until(() => count() === had + 1, 120000), `${had} → ${count()}`);
    await page.waitForTimeout(1500);
    await begin();
    const leave = press('閉じる');
    ok('「閉じる」なら、書き出しをやめて終わる', leave.good && (await app.gone(20000)) && count() === had + 1, `${leave.text} ${count()}`);
    ({ app, page } = await launch());
    await reopen();
    await until(async () => (await clipsOf(page)) > 0, 15000);
  });
}

await step('開き直し', async () => {
  const count = await clipsOf(page);
  await page.waitForTimeout(2500);
  await app.close();
  ({ app, page } = await launch());
  await reopen();
  await until(async () => (await clipsOf(page)) === count, 15000);
  ok('閉じて開き直しても、作品と素材が残っている', count > 0 && (await clipsOf(page)) === count, `${count} → ${await clipsOf(page)}`);
  const named = async () => (await page.locator('.tl-clip').allInnerTexts()).every((t) => t.includes('sample.mp4'));
  ok('開き直した直後から、タイムラインに素材の名前が出る', await until(named, 5000), (await page.locator('.tl-clip').allInnerTexts()).join().replace(/\n/g, ' '));
});

if (process.env.VIVID_SPEECH) {
  await step('文字起こし', async () => {
    const go = page.getByRole('button', { name: '音から文字を起こす' });
    if (!(await go.isVisible().catch(() => false))) await page.getByRole('button', { name: /字幕を付ける/ }).first().click();
    await go.scrollIntoViewIfNeeded({ timeout: 10000 });
    await page.getByText('くわしい設定（精度').click();
    await page.locator('select').filter({ hasText: 'whisper-base' }).or(page.locator('.field', { hasText: 'モデル' }).locator('select')).first().selectOption('onnx-community/whisper-base');
    await page.getByRole('button', { name: 'CPU', exact: true }).click();
    const count = await clipsOf(page);
    const began = Date.now();
    await go.click();
    let note = '';
    const done = await until(async () => {
      const text = await page.locator('body').innerText();
      note = /文字起こしに失敗[^\n]*|言葉が見つかりません[^\n]*/.exec(text)?.[0] ?? '';
      return note !== '' || (await clipsOf(page)) > count;
    }, 420000);
    const seconds = Math.round((Date.now() - began) / 1000);
    await page.screenshot({ path: path.join(shots, 'speech.png') });
    const lines = await page.locator('.tl-clip').allInnerTexts();
    ok('NAS なしで文字起こしができ、字幕が並ぶ', done && !note && lines.join('').match(/ゲーム|洞窟|宝/) !== null, `${seconds} 秒 ${note} ${lines.join(' / ').replace(/\n/g, ' ')}`);
  });
}

if (process.env.VIVID_SPEECH) {
  await step('切り抜きを自動編集', async () => {
    await page.getByRole('link', { name: 'プロジェクト' }).click();
    await page.getByRole('button', { name: '切り抜きを自動編集' }).click();
    const d = page.locator('.clip-maker');
    await d.locator('select').first().selectOption({ index: 1 });
    await d.locator('.clip-consent input').check();
    await d.getByRole('button', { name: '次へ' }).click();
    await d.locator('.clip-lines li').first().waitFor({ timeout: 420000 });
    await d.getByRole('button', { name: 'るみ', exact: true }).click();
    await d.getByLabel('見出し（2 行）').fill('宝箱を探すだけなのに\nなぜか全員ついてくる');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(shots, 'clip-maker.png') });
    const heard = await d.locator('.clip-lines li').count();
    await d.getByRole('button', { name: /組み立てる/ }).click();
    await d.waitFor({ state: 'detached', timeout: 20000 });
    await page.waitForTimeout(2000);
    await page.screenshot({ path: path.join(shots, 'clip-made.png') });
    const labels = (await page.locator('.tl-clip').allInnerTexts()).join(' / ').replace(/\n/g, ' ');
    ok('切り抜きを自動編集: 起こして、3 段・字幕・見出し・締めまで組む', heard > 0 && (await clipsOf(page)) >= 8 && /Twitch/.test(labels) && /宝箱を探す/.test(labels), `${heard} 行 / ${labels.slice(0, 300)}`);
  });
}

// 移ろうとして止められたあとは playwright が待ち続けることがあるので、最後にやる。
await step('別の窓', async () => {
  const [peak] = await Promise.all([app.context.waitForEvent('page', { timeout: 15000 }), page.evaluate(() => void window.open('./peak/index.html', '_blank', 'noopener'))]);
  await peak.waitForSelector('#root > *', { timeout: 15000 });
  ok('見どころを探すページが、ソフトの中の別の窓で開く', peak.url().startsWith('vivid://app/peak/'), peak.url());
  await peak.close();
  await page.evaluate(() => void window.open('https://example.com/', '_blank'));
  await page.evaluate(() => { location.href = 'https://example.com/moved'; });
  await page.waitForTimeout(1500);
  ok('外のページは、ソフトの中では開かない（編集画面が残る）', page.url().startsWith('vivid://') && app.context.pages().length === 1 && (await clipsOf(page)) > 0, app.context.pages().map((p) => p.url()).join());
});

ok('画面のエラーなし', errors.length === 0, errors.join(' | ').slice(0, 500));
await app.close();
for (const dir of windows ? [data] : [data, saved]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
console.log(failed ? `${failed} 件 落ちました` : 'すべて通りました');
process.exit(failed ? 1 : 0);
