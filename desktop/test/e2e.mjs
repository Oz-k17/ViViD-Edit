/**
 * ソフト版を実際に起動して、開く → 取り込む → 書き出す → 閉じて開き直す → 文字起こし まで通す。
 *
 *   node test/e2e.mjs                      … 手元の electron で main.cjs を動かす
 *   node test/e2e.mjs <ViViD Edit.exe>     … 組み立てたもの・入れたものを動かす
 *   VIVID_SPEECH=1 を付けると、本物のモデル（約 200MB）を取ってきて文字起こしまでする
 *
 * sample.mp4 の声は Open JTalk（音声: HTS Voice "NIT ATR503 M001"、名古屋工業大学、CC BY 3.0）で作ったもの。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const here = import.meta.dirname;
const exe = process.argv[2];
const shots = path.join(here, '..', 'out', 'shots');
mkdirSync(shots, { recursive: true });
const data = mkdtempSync(path.join(tmpdir(), 'vivid-data-'));
const saved = mkdtempSync(path.join(tmpdir(), 'vivid-videos-'));

let failed = 0;
const ok = (name, good, detail = '') => {
  if (!good) failed += 1;
  console.log(`${good ? 'PASS' : 'FAIL'}  ${name}${detail ? `  :: ${detail}` : ''}`);
};
const errors = [];
const launch = async () => {
  const args = [...(exe ? [] : [path.join(here, '..')]), `--user-data-dir=${data}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];
  const app = await _electron.launch({ executablePath: exe, args, timeout: 120000 });
  await app.evaluate(({ app: a }, dir) => a.setPath('videos', dir), saved);
  const page = await app.firstWindow();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.waitForSelector('#root > *', { timeout: 30000 });
  return { app, page };
};
const step = async (name, work) => {
  try {
    await work();
  } catch (error) {
    ok(name, false, String(error).slice(0, 500));
  }
};
const until = async (test, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) if (await test()) return true;
  return false;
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
  const before = new Set(readdirSync(saved, { recursive: true }));
  await page.locator('.modal.wide-modal').getByRole('button', { name: /^書き出す|書き出しを始める|書き出し開始/ }).first().click();
  const fresh = () => readdirSync(saved, { recursive: true }).filter((f) => !before.has(f) && /\.(mp4|webm)$/.test(f));
  // 保存のボタンが出る作りなら押す
  await until(async () => {
    const save = page.locator('.modal.wide-modal').getByRole('button', { name: /保存する|ダウンロード|^保存/ }).first();
    if (fresh().length === 0 && (await save.isVisible().catch(() => false)) && (await save.isEnabled())) await save.click().catch(() => {});
    return fresh().length > 0;
  }, 150000);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(shots, 'exported.png') });
  return fresh().map((f) => path.join(saved, f));
};
await step('書き出し', async () => {
  const [file] = await exportOnce();
  ok('書き出した動画が「ビデオ\\ViViD Edit」に入る', !!file && path.basename(path.dirname(file)) === 'ViViD Edit', file ? `${path.basename(file)} ${statSync(file).size}` : 'できていない');
  if (!file) return;
  const bytes = readFileSync(file).toString('latin1');
  const codecs = ['avc1', 'hvc1', 'vp09', 'av01', 'mp4a', 'Opus'].filter((c) => bytes.includes(c));
  // Linux の electron は AAC を書けず WebM になるので、中身は Windows でだけ見る。
  if (process.platform === 'win32') ok('中身は H.264・AAC の MP4', bytes.slice(4, 8) === 'ftyp' && codecs.includes('avc1') && codecs.includes('mp4a'), codecs.join());
  await page.keyboard.press('Escape');
});

await step('開き直し', async () => {
  const count = await clipsOf(page);
  await page.waitForTimeout(2500);
  await app.close();
  ({ app, page } = await launch());
  await until(async () => (await clipsOf(page)) === count, 15000);
  ok('閉じて開き直しても、作品と素材が残っている', count > 0 && (await clipsOf(page)) === count, `${count} → ${await clipsOf(page)}`);
});

await step('別の窓', async () => {
  const [peak] = await Promise.all([app.waitForEvent('window'), page.evaluate(() => void window.open('./peak/index.html', '_blank', 'noopener'))]);
  await peak.waitForSelector('#root > *', { timeout: 15000 });
  ok('見どころを探すページが、ソフトの中の別の窓で開く', peak.url().startsWith('vivid://app/peak/'));
  await peak.close();
  const opened = await app.evaluate(({ shell }) => { globalThis.opened = []; shell.openExternal = async (u) => void globalThis.opened.push(u); return true; });
  await page.evaluate(() => void window.open('https://example.com/', '_blank'));
  await page.evaluate(() => { location.href = 'https://example.com/moved'; });
  await page.waitForTimeout(800);
  const urls = await app.evaluate(() => globalThis.opened);
  ok('外のページは、いつものブラウザに任せる', opened && urls.length === 2 && page.url().startsWith('vivid://') && app.windows().length === 1, urls.join());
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

ok('画面のエラーなし', errors.length === 0, errors.join(' | ').slice(0, 500));
await app.close();
for (const dir of [data, saved]) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
console.log(failed ? `${failed} 件 落ちました` : 'すべて通りました');
process.exit(failed || !existsSync(shots) ? 1 : 0);
