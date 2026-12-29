/**
 * 音から文字を起こす（アプリの中だけで完結する側）。
 *
 * 重い部分（transformers.js と onnxruntime、そしてモデル）は**同梱しない**。
 * 押されたときに `whisper/worker.js` を読み、そこから先を取りに行く。
 * 置いていなければ、その旨を返して素通りさせる。
 *
 * `file://` から開いた場合（iOS 版）は Worker も fetch も通らないので、
 * ここは必ず「使えません」を返す。
 */

import { cuesFromSegments, cuesFromWords, dropHallucinations, type CleanResult, type Cue, type ResultChunk } from '../model/transcript';
import { condense, highpass, normalize, restoreTime, voiceSpans } from './speech';

/** whisper 一式を置く場所（index.html から見た相対）。 */
export const WHISPER_DIR = 'whisper/';
/** onnxruntime の wasm を置く場所（`whisper/` からの相対）。 */
export const WASM_DIR = 'ort/';

/**
 * transformers.js の版と、既定の取り寄せ先。
 *
 * リポジトリには入れていない。**最小化された JS には 32 文字の綴りが大量にあり、
 * GitHub の秘密検知が API 鍵と読み違えて push を止める**（中身はクラス名）。
 * 使う人が使うときだけ取りに行く形なら、その問題も起きない。
 * 手元に置きたい場合は `npm run whisper:pack` で `whisper/` へ写せる。
 */
export const TRANSFORMERS_VERSION = '4.3.0';
const CDN_LIBRARY = `https://cdn.jsdelivr.net/npm/@huggingface/transformers@${TRANSFORMERS_VERSION}/dist/transformers.min.js`;

/** 既定のモデル。日本語で使いものになる下限がこのあたり。 */
export const WHISPER_MODELS = [
  { id: 'onnx-community/whisper-large-v3-turbo', label: 'large-v3-turbo（重い・いちばん良い）' },
  { id: 'onnx-community/whisper-small', label: 'small（軽い・ぎりぎり）' },
  { id: 'onnx-community/whisper-base', label: 'base（いちばん軽い・粗い）' },
] as const;

/** モデルの準備にかけてよい時間。これを超えたら固まったとみなす。 */
const LOAD_TIMEOUT_MINUTES = 10;

export type WhisperDevice = 'webgpu' | 'wasm';

/** いまの環境で回せそうかどうか。 */
export interface WhisperSupport {
  /** `whisper/worker.js` が置いてあるか。 */
  installed: boolean;
  /** WebGPU が使えるか。使えないと large は現実的でない。 */
  webgpu: boolean;
  /** transformers.js も手元に置いてあるか。無ければ CDN から取る。 */
  localLibrary: boolean;
  /** onnxruntime の wasm も手元に置いてあるか（ソフト版は入っている）。無ければ CDN から取る。 */
  localWasm: boolean;
  /** 使えないときの理由。 */
  reason: string | null;
}

/** 置いてあるかどうかだけ見る。無くても困らないものに使う。 */
async function exists(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { method: 'HEAD', cache: 'no-store' });
    return response.ok;
  } catch {
    return false;
  }
}

/** whisper 一式の場所（このページから見た相対）。別のページ（peak/）から使うときは、そこから見た場所に変える。 */
let whisperDir = WHISPER_DIR;
export function setWhisperDir(dir: string): void {
  whisperDir = dir.endsWith('/') ? dir : `${dir}/`;
}

function baseUrl(): string {
  return new URL(whisperDir, document.baseURI).href;
}

export async function checkWhisper(): Promise<WhisperSupport> {
  const webgpu = 'gpu' in navigator;
  const no = (reason: string): WhisperSupport => ({ installed: false, webgpu, localLibrary: false, localWasm: false, reason });
  if (location.protocol === 'file:') {
    return no('ファイルから直接開いているときは使えません（NAS かサーバー越しに開いてください）');
  }
  const base = baseUrl();
  if (!(await exists(new URL('worker.js', base).href))) return no('whisper/worker.js が見つかりません');
  return {
    installed: true,
    webgpu,
    localLibrary: await exists(new URL('transformers.min.js', base).href),
    localWasm: await exists(new URL(`${WASM_DIR}ort-wasm-simd-threaded.asyncify.wasm`, base).href),
    reason: null,
  };
}

/**
 * whisper が要る形（16kHz・モノラル）へ直す。
 * 見どころを探すページ（peak/）が、20 分ずつ起こすのに使う。編集画面は、読みながら縮める `readAssetSpeech` を使う。
 * 元の音をそのまま渡すと、そもそも受け取ってもらえない。
 */
export async function toMono16k(buffer: AudioBuffer): Promise<Float32Array> {
  const rate = 16000;
  const length = Math.max(1, Math.ceil((buffer.duration || 0) * rate));
  const offline = new OfflineAudioContext(1, length, rate);
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.connect(offline.destination);
  source.start();
  const rendered = await offline.startRendering();
  return rendered.getChannelData(0).slice();
}

export interface TranscribeOptions {
  modelId: string;
  device: WhisperDevice;
  language?: string;
  /** 単語ごとの時刻も取る。行を割る位置が言った所と合うが、日本語では当てにならないこともある。 */
  words?: boolean;
  /** 探す道の数。1 で速く、5 で丁寧に。 */
  beams?: number;
  /** 声の無い所を渡さない。既定は入り。 */
  trimSilence?: boolean;
  /** transformers.js を手元に置いているか。置いていなければ CDN から取る。 */
  localLibrary?: boolean;
  /** モデルを手元に置いている場合の場所（`whisper/` からの相対）。 */
  localModels?: string | null;
  /** onnxruntime の wasm を手元に置いている場合の場所。 */
  localWasm?: string | null;
  maxChars?: number;
  onStage?: (stage: string) => void;
  onProgress?: (percent: number, file: string) => void;
}

interface ProgressPayload {
  status?: string;
  file?: string;
  progress?: number;
}

export interface TranscribeResult {
  cues: Cue[];
  /** 声があると見なして渡した割合（0〜1）。 */
  kept: number;
  /** 落とした幻の行の内訳。 */
  clean: Omit<CleanResult, 'cues'>;
}

/**
 * 1 本の音を文字にする。
 *
 * 渡す前に整える。**声の無い所を渡すと、whisper はそこを埋めてくる**ので、
 * まずそこを落とす。戻ってきた行からは、癖の分かっている幻だけを落とす。
 *
 * Worker は 1 回ごとに作って捨てる。読み込んだモデルは持ち越せないが、
 * ブラウザがファイルを覚えているので 2 回目以降は取り直しにならない。
 */
export function transcribe(input: Float32Array, options: TranscribeOptions): Promise<TranscribeResult> {
  const base = baseUrl();
  const rate = 16000;

  // 1) 低い所を落として、音量を揃える。
  let audio = normalize(highpass(input, rate));
  // 2) 声のある所だけを繋ぐ。落とした所のぶん時刻が詰まるので、戻す表を持っておく。
  let map: { at: number; shift: number }[] = [{ at: 0, shift: 0 }];
  let kept = 1;
  if (options.trimSilence !== false) {
    const spans = voiceSpans(audio, rate);
    // 全部落ちるようなら、当てにせずそのまま渡す。
    if (spans.length > 0) {
      const packed = condense(audio, rate, spans);
      audio = packed.audio;
      map = packed.map;
      kept = packed.kept;
    }
  }

  return new Promise<TranscribeResult>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('worker.js', base).href, { type: 'module' });
    } catch (error) {
      reject(new Error(`whisper を起動できませんでした: ${error instanceof Error ? error.message : error}`));
      return;
    }

    // モデルの組み立てが終わらないまま固まったとき、永遠に待たせない。
    let loadTimer: number | null = null;
    const done = (finish: () => void) => {
      if (loadTimer !== null) window.clearTimeout(loadTimer);
      worker.terminate();
      finish();
    };

    worker.addEventListener('error', (event) => done(() => reject(new Error(event.message || 'whisper が落ちました'))));
    worker.addEventListener('message', (event: MessageEvent) => {
      const data = event.data as { type: string; [key: string]: unknown };
      if (data.type === 'stage') {
        if (data.stage === 'model' && loadTimer === null) {
          loadTimer = window.setTimeout(
            () =>
              done(() =>
                reject(
                  new Error(
                    `モデルの準備が ${LOAD_TIMEOUT_MINUTES} 分たっても終わりませんでした。` +
                      'メモリが足りないか、onnxruntime の部品（wasm）を取れていない可能性があります。' +
                      '軽いモデル（base）にするか、「処理する場所」を切り替えて試してください',
                  ),
                ),
              ),
            LOAD_TIMEOUT_MINUTES * 60_000,
          );
        }
        options.onStage?.(String(data.stage));
        return;
      }
      if (data.type === 'progress') {
        const p = data.progress as ProgressPayload | undefined;
        if (p && p.status === 'progress' && typeof p.progress === 'number') {
          options.onProgress?.(p.progress, p.file ?? '');
        }
        return;
      }
      if (data.type === 'ready') {
        if (loadTimer !== null) {
          window.clearTimeout(loadTimer);
          loadTimer = null;
        }
        worker.postMessage(
          {
            type: 'run',
            audio,
            language: options.language ?? 'ja',
            words: options.words === true,
            beams: options.beams ?? 1,
          },
          [audio.buffer],
        );
        return;
      }
      if (data.type === 'result') {
        const chunks = (data.chunks ?? []) as ResultChunk[];
        const raw = options.words
          ? cuesFromWords(chunks, { maxChars: options.maxChars })
          : cuesFromSegments(chunks);
        // 繋いだあとの時刻で返ってくるので、元の時刻へ戻す。
        const moved = raw.map((cue) => ({
          ...cue,
          start: restoreTime(map, cue.start),
          end: restoreTime(map, cue.end),
          words: cue.words?.map((w) => ({ ...w, start: restoreTime(map, w.start), end: restoreTime(map, w.end) })),
        }));
        const { cues, ...clean } = dropHallucinations(moved);
        done(() => resolve({ cues, kept, clean }));
        return;
      }
      if (data.type === 'error') {
        done(() => reject(new Error(String(data.message))));
      }
    });

    worker.postMessage({
      type: 'load',
      modelId: options.modelId,
      device: options.device,
      libraryUrl: options.localLibrary ? new URL('transformers.min.js', base).href : CDN_LIBRARY,
      localPath: options.localModels ? new URL(options.localModels, base).href : undefined,
      wasmPath: options.localWasm ? new URL(options.localWasm, base).href : undefined,
    });
  });
}
