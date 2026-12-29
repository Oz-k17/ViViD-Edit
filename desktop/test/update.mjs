/**
 * 自動更新を最後まで通す（Windows だけ）: 古い版を動かす → 裏で新しい版を取る → 閉じる → 入れ替わっている。
 *
 *   node test/update.mjs <入れた ViViD Edit.exe> <新しい版の番号>
 *
 * 配布ページの代わりに、手元の out/（新しい版）と out-old/（古い版の blockmap）を配る。
 * 入れたソフトの、更新の見に行き先（app-update.yml）だけを書き換える。
 */
import { execFileSync, spawn } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';

const here = import.meta.dirname;
const [, , exe, wanted] = process.argv;
const PORT = 5377;
const DEBUG = 9334;
const roots = ['out', 'out-old'].map((d) => path.join(here, '..', d));
let sent = 0;
const server = createServer((req, res) => {
  const name = path.basename(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  const file = roots.map((r) => path.join(r, name)).find((f) => existsSync(f));
  if (!file) return res.writeHead(404).end();
  const { size } = statSync(file);
  const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
  const start = range ? Number(range[1]) : 0;
  const end = range && range[2] ? Number(range[2]) : size - 1;
  if (name.endsWith('.exe')) sent += end - start + 1;
  res.writeHead(range ? 206 : 200, { 'content-length': end - start + 1, 'accept-ranges': 'bytes', ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}) });
  createReadStream(file, { start, end }).pipe(res);
}).listen(PORT, '127.0.0.1');

const yml = path.join(path.dirname(exe), 'resources', 'app-update.yml');
writeFileSync(yml, readFileSync(yml, 'utf8').replace(/^url:.*$/m, `url: http://127.0.0.1:${PORT}/`));
const version = () => {
  try {
    return execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Item '${exe}').VersionInfo.ProductVersion`], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};
const until = async (test, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 1000))) if (await test()) return true;
  return false;
};
let failed = 0;
const ok = (name, good, detail = '') => {
  if (!good) failed += 1;
  console.log(`${good ? 'PASS' : 'FAIL'}  ${name}${detail ? `  :: ${detail}` : ''}`);
};

const before = version();
console.log(`入っている版 ${before} → 新しい版 ${wanted}`);
const child = spawn(exe, [`--remote-debugging-port=${DEBUG}`], { stdio: 'ignore' });
const exited = new Promise((resolve) => child.once('exit', () => resolve(true)));
const log = path.join(process.env.APPDATA, 'vivid-edit-desktop', 'updater.log');
const altLog = path.join(process.env.APPDATA, 'ViViD Edit', 'updater.log');
const text = () => [log, altLog].filter((f) => existsSync(f)).map((f) => readFileSync(f, 'utf8')).join('');
ok('起動して、新しい版を裏で取り終える', await until(() => /has been downloaded to/.test(text()), 180000), `取った量 ${(sent / 1e6).toFixed(1)}MB`);
ok('変わった所だけを取る（丸ごとの半分より少ない）', sent > 0 && sent < 60e6, `${(sent / 1e6).toFixed(1)}MB`);
ok('使っている間は入れ替えない', version() === before);
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${DEBUG}`);
await browser.contexts()[0].pages()[0].close();
await browser.close().catch(() => {});
await Promise.race([exited, new Promise((r) => setTimeout(r, 15000))]);
ok('閉じると、新しい版に入れ替わる', await until(() => version().startsWith(wanted), 120000), version());
await new Promise((r) => setTimeout(r, 4000)); // インストーラの後片付けを待つ
console.log(text().split('\n').slice(-25).join('\n'));
server.close();
server.closeAllConnections?.();
process.exit(failed ? 1 : 0);
