/**
 * 手元の録画ファイルから「1 秒ごとの音の大きさ」と「高い成分の割合」を測る。
 *
 * 3 時間の録画の音を丸ごと起こすと 2GB 近くになるので、2 分ずつ起こしては数え、起こした音はすぐ手放す。
 * 数え方は ViViD Edit と同じもの（src/engine/levelScan.ts）を使うので、同じ録画なら同じ数字になる。
 */
import { AudioBufferSink, BlobSource, Input } from 'mediabunny';
import { VIDEO_INPUT_FORMATS } from '../../src/engine/formats';
import { createLevelAccumulator, type LevelScan } from '../../src/engine/levelScan';

const CHUNK_SECONDS = 120;

export class ScanCancelled extends Error {}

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

export async function scanFile(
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
