import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/** 画面の数字を書き直す間隔（ミリ秒）。絵は毎コマ描くが、つまみまで毎コマ描き直さない。 */
const TICK_MS = 50;

/**
 * 見本を繰り返し流す時計。止める・好きな時刻へ動かすことができる（キーフレームを打つため）。
 * 絵を描く側は `now()` で毎コマ読み、画面の部品は `time` を見る。
 */
export function useLoop(length: number, speed = 1) {
  const clock = useRef({ time: 0, playing: true });
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(true);

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let told = 0;
    const step = (at: number) => {
      const c = clock.current;
      if (c.playing) c.time = (c.time + (Math.max(0, at - last) / 1000) * speed) % Math.max(0.1, length);
      last = at;
      if (c.playing && at - told > TICK_MS) {
        told = at;
        setTime(c.time);
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [length, speed]);

  const play = useCallback((on: boolean) => {
    clock.current.playing = on;
    setPlaying(on);
    setTime(clock.current.time);
  }, []);
  const seek = useCallback(
    (t: number) => {
      clock.current.time = Math.max(0, t);
      play(false);
    },
    [play],
  );
  const now = useCallback(() => clock.current.time, []);
  /** 止めて、いまの時刻を返す。 */
  const hold = useCallback(() => {
    if (clock.current.playing) play(false);
    return clock.current.time;
  }, [play]);
  return useMemo(() => ({ time, playing, play, seek, now, hold }), [time, playing, play, seek, now, hold]);
}
