/**
 * 切り抜きを自動編集: 録画の一部を読んで、間・音量・言葉・声を調べる（組み立ての計算は model/clipMaker.ts）。
 * 音は少しずつ読む（長い録画を丸ごと展開しない）。
 */

import { textClip, baseClip, createSequence, uid } from '../model/factory';
import { loudSignal, findCandidates, voiceSignal, type Candidate } from '../model/candidates';
import { ADVICE_SCHEMA, ADVICE_SYSTEM, adviceContent, parseAdvice, type ClipAdvice } from '../model/clipAdvice';
import { splitSentences, volumeUnderPeak, type ClipLine } from '../model/clipMaker';
import { volumeFor } from '../model/audioFinish';
import { loudnessOfSpans } from '../model/audioMeter';
import { tracksOf } from '../model/ops';
import type { TimeRange } from '../model/tempo';
import { askJson } from './chatEditor';
import { scanAudio } from './highlightScan';
import { SPEECH_RATE, measureAssetAudio, readAssetSpeech } from './offline-export';
import { sortSpeakers } from './speakerSort';
import { tempoPlan } from './tempoPlan';
import { WASM_DIR, WHISPER_MODELS, transcribe, type WhisperDevice, type WhisperSupport } from './transcribe';

/** 長い録画から、見どころの候補を拾う。拾うだけで、どれを使うかは人が決める。 */
export async function findScenes(
  asset: { id: string; duration: number },
  length: number,
  onProgress: (ratio: number) => void,
  cancelled: () => boolean,
): Promise<Candidate[]> {
  const { levels, bright } = await scanAudio(asset.id, asset.duration, onProgress, cancelled);
  const signals = [loudSignal(levels), voiceSignal(bright, levels)];
  const strong = findCandidates(levels, signals, { length, count: 6 });
  return strong.length > 0 ? strong : findCandidates(levels, signals, { length, count: 6, minSignals: 1 });
}

export interface SoundCheck {
  /** 間を詰めたあとに残る範囲（素材の秒）。測れなければ null。 */
  keep: TimeRange[] | null;
  volume: number;
}

/** 間と音量を決める。音が無い・読めないときは、そのまま。 */
export async function checkSound(mediaId: string, range: TimeRange, tempo: boolean, onProgress: (ratio: number) => void, cancelled: () => boolean): Promise<SoundCheck> {
  const measured = await measureAssetAudio(mediaId, range.start, range.end, { onProgress, cancelled }).catch(() => null);
  if (!measured) return { keep: null, volume: 1 };
  // 話のつながりを残したいので、詰め方は控えめ（ふつうより長い間だけ）。
  const keep = tempo ? tempoPlan(measured.track, 0.35, null).keep.map((r) => ({ start: r.start + measured.start, end: r.end + measured.start })) : null;
  const loud = loudnessOfSpans(measured.blocks, null);
  return { keep, volume: volumeUnderPeak(volumeFor(loud).volume, loud.truePeakDb) };
}

/** 文字に起こす。時刻は素材の秒。 */
export async function hearLines(
  mediaId: string,
  range: TimeRange,
  support: WhisperSupport,
  options: { modelId?: string; device: WhisperDevice; fix: (text: string) => string; onNote: (note: string) => void },
): Promise<ClipLine[]> {
  options.onNote('音を取り出しています…');
  const speech = await readAssetSpeech(mediaId, range.start, range.end);
  if (!speech || speech.samples.length < SPEECH_RATE / 4) return [];
  const { cues } = await transcribe(speech.samples, {
    modelId: options.modelId ?? WHISPER_MODELS[1].id,
    device: options.device,
    maxChars: 24,
    // 取り違えを減らすため、丁寧に起こす。
    beams: 5,
    localLibrary: support.localLibrary,
    localWasm: support.localWasm ? WASM_DIR : null,
    onStage: (stage) => options.onNote(stage === 'run' ? '言葉を起こしています…' : '文字起こしの準備をしています…（はじめの 1 回は時間がかかります）'),
    onProgress: (percent) => options.onNote(`文字起こしのモデルを取っています… ${Math.round(percent)}%`),
  });
  return cues
    .flatMap(splitSentences)
    .map((c) => ({ id: uid('ln'), start: c.start + speech.start, end: c.end + speech.start, text: options.fix(c.text.trim()), speaker: null, use: true, punch: null }))
    .filter((l) => l.text && l.start < range.end && l.end > range.start);
}

/** これより差が小さい行は、言い切らない（色を付けず、「たぶんこの人」だけ覚える）。 */
const UNSURE_MARGIN = 0.03;

/** 人を選んだ行を手本に、残りの行を声の近さで分ける。 */
export async function hearSpeakers(mediaId: string, lines: ClipLine[]): Promise<{ lines: ClipLine[]; sorted: number; unsure: number; missing: string[] }> {
  // 振り分けの部品はタイムラインの字幕を見るので、素材の秒 = タイムラインの秒になる仮の作品を渡す。
  const base = createSequence();
  const end = Math.max(...lines.map((l) => l.end)) + 1;
  const video = { ...baseClip('video', tracksOf(base, 'video')[0].id), mediaId, start: 0, sourceIn: 0, duration: end };
  const rows = lines.map((l) => ({ ...textClip(tracksOf(base, 'text')[0].id, l.start, Math.max(0.1, l.end - l.start)), id: l.id }));
  // 手本は、人ごとにいちばん長い行（短い相づちは、声の特徴が出にくい）。
  const samples = new Map<string, ClipLine>();
  for (const l of lines) if (l.speaker && (!samples.has(l.speaker) || l.end - l.start > samples.get(l.speaker)!.end - samples.get(l.speaker)!.start)) samples.set(l.speaker, l);
  const targets = rows.filter((r) => !lines.find((l) => l.id === r.id)?.speaker);
  const { results, anchorsUsed, missing } = await sortSpeakers(
    { ...base, clips: [video, ...rows] },
    { anchors: [...samples].map(([speaker, l]) => ({ clipId: l.id, speaker })), targets },
  );
  if (anchorsUsed.length < 2) return { lines, sorted: 0, unsure: 0, missing };
  const by = new Map(results.map((r) => [r.clipId, r.decision]));
  let sorted = 0;
  let unsure = 0;
  const next = lines.map((l) => {
    const decision = by.get(l.id);
    if (l.speaker || !decision) return l;
    if (decision.margin < UNSURE_MARGIN) {
      unsure += 1;
      return { ...l, guess: decision.id };
    }
    sorted += 1;
    return { ...l, speaker: decision.id, guess: null };
  });
  return { lines: next, sorted, unsure, missing };
}

/** 使う所と見出しを考えてもらう。送るのは起こした文字だけ。 */
export async function askAdvice(apiKey: string, lines: ClipLine[], nameOf: (speaker: string) => string): Promise<ClipAdvice> {
  const text = await askJson(apiKey, { system: ADVICE_SYSTEM, schema: ADVICE_SCHEMA, content: `文字起こし:\n${adviceContent(lines, nameOf)}`, effort: 'medium' });
  return parseAdvice(text, lines.length);
}
