import { useMemo, useState } from 'react';
import { textMeasurer } from '../../engine/checkMeasure';
import { formatTime } from '../../engine/media';
import { sampleGrayFrames, streamAudioMix } from '../../engine/offline-export';
import { player } from '../../engine/player';
import { createAudioChecker, motionChecks, motionSampleTimes, timelineChecks, type AudioChecker, type CheckItem } from '../../model/checks';
import { removeMarker } from '../../model/markers';
import { sequenceDuration } from '../../model/ops';
import type { Sequence } from '../../model/types';
import { useEditor } from '../../store/editor';

/** 音を調べるのは、これより短い作品だけ（全体の音を作るので、長いと時間とメモリを食う）。 */
const AUDIO_CHECK_LIMIT_SECONDS = 10 * 60;

/**
 * 確かめリスト。書き出す前に、仕上がりの穴を時刻つきで並べる。押せばその場所へ飛ぶ。
 * `sequence` はまとめを展開したもの（書き出すものと同じ）。
 */
export function CheckList({ sequence, onJump }: { sequence: Sequence; onJump: () => void }) {
  const { nestPath, setSelection, apply } = useEditor();
  const timeline = useMemo(() => timelineChecks(sequence, textMeasurer(sequence, player.renderSources())), [sequence]);
  const [audio, setAudio] = useState<CheckItem[] | null>(null);
  const [audioState, setAudioState] = useState<'idle' | 'running' | 'failed'>('idle');
  const [open, setOpen] = useState(true);
  const duration = sequenceDuration(sequence);

  const items = useMemo(() => [...timeline, ...(audio ?? [])].sort((a, b) => a.time - b.time), [timeline, audio]);
  const warns = items.filter((i) => i.level === 'warn').length;
  const infos = items.length - warns;

  const checkAudio = async () => {
    setAudioState('running');
    try {
      // 頭の動きも、ここで一緒に見る（コマを取り出すので、文字の確かめより重い）。音が無い作品でも見る。
      const frames = await sampleGrayFrames(sequence, motionSampleTimes(duration)).catch(() => null);
      const motion = frames ? motionChecks(frames, duration) : [];
      // 混ぜながら調べて、混ぜた音はすぐ捨てる（全体を 1 本にすると、10 分で 500MB ほどになる）。
      let checker: AudioChecker | null = null;
      const heard = await streamAudioMix(sequence, duration, (channels, frames, rate) => (checker ??= createAudioChecker(rate)).push(channels, frames));
      if (!heard) {
        setAudio(motion);
        setAudioState(frames ? 'idle' : 'failed');
        return;
      }
      setAudio([...((checker as AudioChecker | null)?.finish() ?? []), ...motion]);
      setAudioState('idle');
    } catch {
      setAudioState('failed');
    }
  };

  const jump = (item: CheckItem) => {
    onJump();
    player.seek(item.time);
    // いちばん外を見ているときだけ選ぶ（まとめの中身は、外から見るとまとめたクリップ）。
    if (item.clipId && nestPath.length === 0) setSelection([item.clipId.split('/')[0]]);
  };

  const summary =
    items.length === 0
      ? audio
        ? '気になる所はありません'
        : '映像と文字に気になる所はありません'
      : [warns > 0 ? `直したほうがよい所 ${warns}` : '', infos > 0 ? `好みで ${infos}` : ''].filter(Boolean).join('・');

  return (
    <section className={`check-list${warns > 0 ? ' has-warn' : ''}`}>
      <button type="button" className="check-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="check-title">確かめリスト</span>
        <span className="check-summary">{summary}</span>
      </button>
      {open && (
        <>
          {items.length > 0 && (
            <ul className="check-items">
              {items.map((item, i) => (
                <li key={`${item.kind}-${item.markerId ?? item.time}-${i}`} className={item.markerId ? 'has-done' : undefined}>
                  <button type="button" className={`check-item ${item.level}`} onClick={() => jump(item)}>
                    <span className="check-time">{formatTime(item.time)}</span>
                    <span className="check-text">
                      <span className="check-message">{item.message}</span>
                      <span className="check-hint">{item.hint}</span>
                    </span>
                  </button>
                  {/* まとめたクリップの中にいるときは、外の印を触れない（apply は中の作品に効く）。 */}
                  {item.markerId && nestPath.length === 0 && (
                    <button type="button" className="check-done" onClick={() => apply((seq) => removeMarker(seq, item.markerId!))}>
                      確かめた
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {audio === null && duration > 0 && (
            <div className="check-audio">
              {duration <= AUDIO_CHECK_LIMIT_SECONDS ? (
                <button type="button" onClick={checkAudio} disabled={audioState === 'running'}>
                  {audioState === 'running' ? '音と頭の動きを調べています…' : '音と頭の動きも調べる（無音・音割れ・頭 3 秒の動き）'}
                </button>
              ) : (
                <span className="muted small">10 分を超える作品は、音は調べません。</span>
              )}
              {audioState === 'failed' && <span className="muted small">音を調べられませんでした。</span>}
            </div>
          )}
          <p className="muted small">押すと、その場所へ飛びます。直さなくても書き出せます。</p>
        </>
      )}
    </section>
  );
}
