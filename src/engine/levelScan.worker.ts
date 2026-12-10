/**
 * 録画の一部（[from, to) 秒）の音を起こして、秒ごとに数える下働き（levelScanParallel.ts から使う）。
 *
 * 音を起こす（デコードする）のがいちばん重いので、録画をいくつかに分けて、この下働きを何本も並べて動かす。
 * AudioBuffer は下働きの中では作れないので、WebCodecs の音（AudioSample）から直接数える。
 * 同じ録画の仕事が続くあいだは、読み込んだ入れ物（Input）を使い回す（頭の目次を読み直さない）。
 */
import { AudioSampleSink, BlobSource, Input, type InputAudioTrack } from 'mediabunny';
import { VIDEO_INPUT_FORMATS } from './formats';
import { createLevelAccumulator } from './levelScan';

interface Job {
  id: number;
  blob: Blob;
  seconds: number;
  from: number;
  to: number;
}

const post = (message: unknown, transfer: Transferable[] = []) =>
  (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(message, transfer);

let current: { blob: Blob; input: Input; track: InputAudioTrack } | null = null;

async function trackFor(blob: Blob): Promise<InputAudioTrack> {
  if (current && current.blob === blob) return current.track;
  current?.input.dispose();
  current = null;
  const input = new Input({ source: new BlobSource(blob), formats: VIDEO_INPUT_FORMATS });
  const track = await input.getPrimaryAudioTrack();
  if (!track) {
    input.dispose();
    throw new Error('音のトラックがありません');
  }
  if (!(await track.canDecode())) {
    input.dispose();
    throw new Error('この音の形式は、ここでは起こせません');
  }
  current = { blob, input, track };
  return track;
}

self.onmessage = async (event: MessageEvent<Job>) => {
  const { id, blob, seconds, from, to } = event.data;
  try {
    const track = await trackFor(blob);
    const acc = createLevelAccumulator(seconds);
    const sink = new AudioSampleSink(track);
    let planes: Float32Array[] = [];
    let reported = from;
    for await (const sample of sink.samples(from, to)) {
      const channels = sample.numberOfChannels;
      const frames = sample.numberOfFrames;
      if (planes.length !== channels || planes[0].length < frames) planes = Array.from({ length: channels }, () => new Float32Array(frames));
      for (let c = 0; c < channels; c++) sample.copyTo(planes[c], { planeIndex: c, format: 'f32-planar' });
      acc.add(
        planes.map((plane) => (plane.length === frames ? plane : plane.subarray(0, frames))),
        sample.sampleRate,
        sample.timestamp,
        from,
        to,
      );
      const end = sample.timestamp + sample.duration;
      sample.close();
      if (end - reported >= 5) {
        reported = end;
        post({ id, type: 'progress', at: Math.min(to, end) });
      }
    }
    const { sum, count, high } = acc.raw();
    post({ id, type: 'done', sum, count, high }, [sum.buffer, count.buffer, high.buffer]);
  } catch (error) {
    post({ id, type: 'error', message: error instanceof Error ? error.message : String(error) });
  }
};
