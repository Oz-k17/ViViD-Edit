/**
 * 手元の録画ファイルから「1 秒ごとの音の大きさ」と「高い成分の割合」を測る。
 *
 * 速く調べるため、録画を 5 分ずつに分けて、下働き（src/engine/levelScan.worker.ts）を何本も並べて起こす。
 * 下働きが使えないとき（WebCodecs が無い・音の形式が起こせない）は、1 本道（scanFileSingle）に切り替える。
 * 数え方はどちらも ViViD Edit と同じもの（src/engine/levelScan.ts）なので、同じ録画なら同じ数字になる。
 */
import { AudioBufferSink, BlobSource, Input } from 'mediabunny';
import { VIDEO_INPUT_FORMATS } from '../../src/engine/formats';
import { createLevelAccumulator, type LevelScan } from '../../src/engine/levelScan';
import { ScanCancelled, canScanInParallel, scanBlobParallel } from '../../src/engine/levelScanParallel';

export { ScanCancelled };

const CHUNK_SECONDS = 120;

/** 録画の長さ（秒）。動画の要素に読ませる（いちばん確か）。読めなければ 0。 */
export function durationOf(url: string): Promise<number> {
  return new Promise((resolve) => {
    const el = document.createElement('video');
    el.preload = 'metadata';
    el.onloadedmetadata = () => resolve(Number.isFinite(el.duration) ? el.duration : 0);
    el.onerror = () => resolve(0);
    el.src = url;
  });
}

/** 並べて調べる。使えなければ 1 本道。`workers` は何本並べたか（1 本道なら 1）。 */
export async function scanFile(
  file: File,
  duration: number,
  onProgress: (ratio: number) => void,
  cancelled: () => boolean,
): Promise<{ scan: LevelScan; workers: number }> {
  if (canScanInParallel()) {
    try {
      return await scanBlobParallel(file, duration, onProgress, cancelled);
    } catch (error) {
      if (error instanceof ScanCancelled) throw error;
      // 下働きで起こせなかった。1 本道でやり直す。
    }
  }
  onProgress(0);
  return { scan: await scanFileSingle(file, duration, onProgress, cancelled), workers: 1 };
}

/** 1 本道で調べる（画面と同じ所で、2 分ずつ起こす）。 */
export async function scanFileSingle(
  file: File,
  duration: number,
  onProgress: (ratio: number) => void,
  cancelled: () => boolean,
): Promise<LevelScan> {
  const acc = createLevelAccumulator(duration);
  const seconds = acc.seconds;
  const input = new Input({ source: new BlobSource(file), formats: VIDEO_INPUT_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack().catch(() => null);
    if (track) {
      const sink = new AudioBufferSink(track);
      for (let from = 0; from < seconds; from += CHUNK_SECONDS) {
        if (cancelled()) throw new ScanCancelled();
        const to = Math.min(seconds, from + CHUNK_SECONDS);
        for await (const wrapped of sink.buffers(from, to)) {
          const b = wrapped.buffer;
          acc.add(Array.from({ length: b.numberOfChannels }, (_, c) => b.getChannelData(c)), b.sampleRate, wrapped.timestamp, from, to);
        }
        onProgress(to / Math.max(1, seconds));
        // 画面が固まらないよう、ひと区切りごとに描画へ譲る。
        await new Promise((r) => setTimeout(r, 0));
      }
      return acc.finish();
    }
  } finally {
    input.dispose();
  }
  // mp3・wav など、映像の入れ物でないもの。こちらは全部を読むしかない（短い音声向け）。
  const context = new AudioContext();
  try {
    const buffer = await context.decodeAudioData(await file.arrayBuffer());
    acc.add(Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c)), buffer.sampleRate, 0);
    onProgress(1);
    return acc.finish();
  } finally {
    void context.close();
  }
}

/** 録画の一部（[from, to) 秒）の音（全編の文字起こし用）。起こせなければ null。 */
export async function decodeFileRange(file: File, from: number, to: number): Promise<{ buffer: AudioBuffer; start: number } | null> {
  const input = new Input({ source: new BlobSource(file), formats: VIDEO_INPUT_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack().catch(() => null);
    if (!track) return null;
    const sink = new AudioBufferSink(track);
    const parts: AudioBuffer[] = [];
    let start = from;
    for await (const wrapped of sink.buffers(from, to)) {
      if (parts.length === 0) start = wrapped.timestamp;
      parts.push(wrapped.buffer);
    }
    if (parts.length === 0) return null;
    const rate = parts[0].sampleRate;
    const channels = parts[0].numberOfChannels;
    const length = parts.reduce((n, p) => n + p.length, 0);
    const merged = new AudioBuffer({ length, numberOfChannels: channels, sampleRate: rate });
    let offset = 0;
    for (const part of parts) {
      for (let c = 0; c < channels; c++) merged.getChannelData(c).set(part.getChannelData(Math.min(c, part.numberOfChannels - 1)), offset);
      offset += part.length;
    }
    return { buffer: merged, start };
  } finally {
    input.dispose();
  }
}
