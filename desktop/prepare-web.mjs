/**
 * ソフト版に入れる中身（desktop/web/）を作る。
 *
 *  - docs/（組み立て済みの Web 版）をそのまま写す。ラボ（試作置き場）は入れない
 *  - 文字起こしの部品（transformers.js と onnxruntime の wasm）を入れる。モデルは入れない（使うときに取ってくる）
 *
 * 部品は node_modules から写すだけで、リポジトリには入れない（最小化された JS は GitHub の秘密検知に引っかかる）。
 */
import { cp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';

const here = import.meta.dirname;
const docs = path.join(here, '..', 'docs');
const web = path.join(here, 'web');
const modules = path.join(here, 'node_modules');

await rm(web, { recursive: true, force: true });
await cp(docs, web, { recursive: true, filter: (from) => path.relative(docs, from).split(path.sep)[0] !== 'lab' });

// 画面側が決め打ちしている版と、入れる部品の版がずれていたら止める（モデルの読み込みで初めて落ちるのを防ぐ）。
const wanted = /TRANSFORMERS_VERSION = '([^']+)'/.exec(await readFile(path.join(here, '..', 'src', 'engine', 'transcribe.ts'), 'utf8'))?.[1];
const got = JSON.parse(await readFile(path.join(modules, '@huggingface', 'transformers', 'package.json'), 'utf8')).version;
if (wanted !== got) throw new Error(`transformers.js の版が違います（画面 ${wanted} / 部品 ${got}）。desktop/package.json を合わせてください`);

const whisper = path.join(web, 'whisper');
await mkdir(path.join(whisper, 'ort'), { recursive: true });
await cp(path.join(modules, '@huggingface', 'transformers', 'dist', 'transformers.min.js'), path.join(whisper, 'transformers.min.js'));
// transformers.js が読むのは asyncify 版だけ（CPU・GPU とも）。
for (const ext of ['mjs', 'wasm']) {
  const name = `ort-wasm-simd-threaded.asyncify.${ext}`;
  await cp(path.join(modules, 'onnxruntime-web', 'dist', name), path.join(whisper, 'ort', name));
}
for (const name of ['index.html', 'whisper/worker.js', 'peak/index.html']) await stat(path.join(web, name));
console.log(`ソフト版の中身を作りました: desktop/web（transformers.js ${got}）`);
