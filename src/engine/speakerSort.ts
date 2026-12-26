/**
 * テロップを「誰が喋っているか」で振り分ける。
 *
 * 手順書と同じ組み立てにしてある。**人が手本を示し、残りをそれとの近さで決める**。
 * 手本無しに 2 つへ割る（クラスタリング）のは、手順書自身が「両者が同じ側に寄る」と
 * 書いているので採らない。
 *
 * 近さの計算そのものは `voiceprint.ts`（画面にも WebAudio にも依存しない）。
 * こちらは「タイムラインのどこの音を渡すか」を受け持つ。
 */

import type { Clip, Sequence } from '../model/types';
import { createRowCollector, readingRuns, speakerRows, type SpeakerRow } from '../model/speakerRows';
import { decodeAssetAudio, streamAssetAudio } from './offline-export';
import { pickSpeaker, voicePrint, type Anchor, type Decision, type VoicePrint } from './voiceprint';

/** 判定が済んだ 1 行ぶん。 */
export interface SpeakerResult {
  clipId: string;
  /** 手本のどれに近かったか。null は音が取れなかった行。 */
  decision: Decision<string> | null;
  /** 音が取れなかった理由。 */
  reason?: string;
}

/** AudioBuffer の一部を、モノラルの列として取り出す。 */
function monoSlice(buffer: AudioBuffer, from: number, to: number): Float32Array | null {
  const start = Math.max(0, Math.floor(from * buffer.sampleRate));
  const end = Math.min(buffer.length, Math.ceil(to * buffer.sampleRate));
  const length = end - start;
  if (length <= 0) return null;
  const out = new Float32Array(length);
  for (let ch = 0; ch < buffer.numberOfChannels; ch += 1) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i += 1) out[i] += data[start + i] / buffer.numberOfChannels;
  }
  return out;
}

/** 読み始めを、最初の行よりどれだけ手前にするか（秒）。 */
const LEAD_SECONDS = 0.1;

/**
 * 行ごとの声の指紋を、素材を前から 1 回読むだけで取る。
 * 持つのは、いま読んでいる行の音だけ。以前は素材ごとに録画全体を展開して持っていたので、長い配信では溢れた。
 * 返すのは、読めた行だけ（指紋が取れなければ null。読めなかった行は入らない）。
 */
async function readPrints(mediaId: string, rows: SpeakerRow[]): Promise<Map<string, VoicePrint | null>> {
  const prints = new Map<string, VoicePrint | null>();
  for (const run of readingRuns(rows)) {
    const collector = createRowCollector(run, (row, samples, rate) => prints.set(row.clipId, samples ? voicePrint(samples, rate) : null));
    // 途中から解くと、始めの数十ミリ秒は音が整わない（Opus・AAC）。少し手前から読む。
    const end = await streamAssetAudio(mediaId, Math.max(0, run[0].from - LEAD_SECONDS), Math.max(...run.map((r) => r.to)), collector.push);
    if (end === 'done') {
      collector.finish();
      continue;
    }
    // mp3・wav など。こちらは全部を読むしかない。
    const buffer = await decodeAssetAudio(mediaId);
    if (!buffer) return prints;
    for (const row of rows) {
      const samples = monoSlice(buffer, row.from, row.to);
      prints.set(row.clipId, samples ? voicePrint(samples, buffer.sampleRate) : null);
    }
    return prints;
  }
  return prints;
}

export interface SortOptions {
  /** 手本。テロップの id と、その人の名札。 */
  anchors: { clipId: string; speaker: string }[];
  /** 振り分ける相手。手本に挙げたものは除く。 */
  targets: Clip[];
}

/**
 * 手本を元に、テロップを話者へ振り分ける。
 *
 * 手本の音が取れなければ、その手本は使わない（黙って全部を残りの 1 人に
 * 寄せてしまうより、足りないことを伝えたほうがよい）。
 */
export async function sortSpeakers(
  sequence: Sequence,
  options: SortOptions,
): Promise<{ results: SpeakerResult[]; anchorsUsed: string[]; missing: string[] }> {
  const anchorClips = options.anchors.map((entry) => ({ entry, clip: sequence.clips.find((c) => c.id === entry.clipId) }));
  const rows = speakerRows(sequence, [...anchorClips.flatMap((a) => a.clip ?? []), ...options.targets]);

  const prints = new Map<string, VoicePrint | null>();
  const byMedia = new Map<string, SpeakerRow[]>();
  for (const row of rows.values()) byMedia.set(row.mediaId, [...(byMedia.get(row.mediaId) ?? []), row]);
  for (const [mediaId, list] of byMedia) for (const [id, print] of await readPrints(mediaId, list)) prints.set(id, print);

  const anchors: Anchor<string>[] = [];
  const missing: string[] = [];
  for (const { entry, clip } of anchorClips) {
    if (!clip) continue;
    const print = prints.get(clip.id);
    if (print) anchors.push({ id: entry.speaker, print });
    else missing.push(entry.speaker);
  }

  const results: SpeakerResult[] = [];
  if (anchors.length >= 2) {
    for (const clip of options.targets) {
      const print = prints.get(clip.id);
      const reason = !rows.has(clip.id)
        ? 'この時間に鳴っている声がありません'
        : print === undefined
          ? '素材から音を取り出せませんでした'
          : '声が見つかりませんでした（間や効果音だけの区間）';
      results.push(print ? { clipId: clip.id, decision: pickSpeaker(print, anchors) } : { clipId: clip.id, decision: null, reason });
    }
  }

  return { results, anchorsUsed: anchors.map((a) => a.id), missing };
}
