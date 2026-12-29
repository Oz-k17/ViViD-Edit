import { useEffect, useRef, useState } from 'react';
import { fitSourceToAspect, type KitBands } from '../../model/kit';
import { goldenBands, type SourceRect } from '../../model/layout';

const W = 1080;
const H = 1920;
const BANDS = goldenBands(H);
const ASPECT = { middle: W / BANDS.middle.h, bottom: W / BANDS.bottom.h };
type Part = 'middle' | 'bottom';
const LABEL: Record<Part, string> = { middle: 'ゲーム', bottom: '顔' };

/**
 * 録画の 1 コマの上で、「ゲーム」と「顔」に使う所を枠で決める。横に、縦の画面でどう見えるかを出す。
 * 枠の形は帯の形に固定（絵が伸びないように）。中をつまむと動き、右下をつまむと大きさが変わる。
 */
export function BandPicker({ url, time, media, value, onChange }: { url: string; time: number; media: { width: number; height: number }; value: KitBands; onChange: (next: KitBands) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(0);

  useEffect(() => {
    const el = videoRef.current;
    if (el && el.readyState >= 1) el.currentTime = time;
  }, [time]);

  useEffect(() => {
    const el = videoRef.current;
    const ctx = previewRef.current?.getContext('2d');
    if (!el || !ctx || el.readyState < 2) return;
    const { width, height } = ctx.canvas;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, width, height);
    const draw = (src: SourceRect, y: number, h: number) =>
      ctx.drawImage(el, src.sx * el.videoWidth, src.sy * el.videoHeight, src.sw * el.videoWidth, src.sh * el.videoHeight, 0, (y / H) * height, width, (h / H) * height);
    ctx.globalAlpha = 0.35;
    draw(fitSourceToAspect(value.middle, media, W / BANDS.top.h), BANDS.top.y, BANDS.top.h);
    ctx.globalAlpha = 1;
    draw(value.middle, BANDS.middle.y, BANDS.middle.h);
    draw(value.bottom, BANDS.bottom.y, BANDS.bottom.h);
  }, [value, media, ready]);

  const drag = (part: Part, resize: boolean) => (event: React.PointerEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const box = boxRef.current!.getBoundingClientRect();
    const from = value[part];
    const x0 = event.clientX;
    const y0 = event.clientY;
    const ratio = (media.width / media.height) / ASPECT[part]; // 幅 1（割合）あたりの高さ（割合）
    const move = (e: PointerEvent) => {
      const dx = (e.clientX - x0) / box.width;
      const dy = (e.clientY - y0) / box.height;
      let next: SourceRect;
      if (resize) {
        const sw = Math.max(0.06, Math.min(from.sw + Math.max(dx, dy / ratio), 1 - from.sx, (1 - from.sy) / ratio));
        next = { ...from, sw, sh: sw * ratio };
      } else {
        next = { ...from, sx: Math.max(0, Math.min(1 - from.sw, from.sx + dx)), sy: Math.max(0, Math.min(1 - from.sh, from.sy + dy)) };
      }
      onChange({ ...value, [part]: next });
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  return (
    <div className="band-picker">
      <div className="band-source" ref={boxRef} style={{ aspectRatio: `${media.width} / ${media.height}` }}>
        <video
          ref={videoRef}
          src={url}
          muted
          playsInline
          preload="auto"
          onLoadedMetadata={(e) => {
            e.currentTarget.currentTime = time;
          }}
          onSeeked={() => setReady((n) => n + 1)}
          onLoadedData={() => setReady((n) => n + 1)}
        />
        {(['middle', 'bottom'] as const).map((part) => (
          <div
            key={part}
            className={`band-box ${part}`}
            style={{ left: `${value[part].sx * 100}%`, top: `${value[part].sy * 100}%`, width: `${value[part].sw * 100}%`, height: `${value[part].sh * 100}%` }}
            onPointerDown={drag(part, false)}
          >
            <span>{LABEL[part]}</span>
            <i onPointerDown={drag(part, true)} aria-label={`${LABEL[part]}の枠の大きさ`} />
          </div>
        ))}
      </div>
      <canvas ref={previewRef} width={216} height={384} aria-label="縦の画面での見え方" />
    </div>
  );
}

/** はじめの切り取り位置（1920×1080 の録画で、ゲームは中央、顔は右下）。帯の形にちょうど合わせて返す。 */
export function initialBands(media: { width: number; height: number }, saved?: Partial<KitBands>): KitBands {
  const middle = saved?.middle ?? { sx: 443 / 1920, sy: 30 / 1080, sw: 1035 / 1920, sh: 920 / 1080 };
  const bottom = saved?.bottom ?? { sx: 1500 / 1920, sy: 664 / 1080, sw: 420 / 1920, sh: 231 / 1080 };
  return bandsFrom(media, middle, bottom);
}

/** 上の帯（見出しの後ろ）は、ゲームの所をぼかして使う。 */
export function bandsFrom(media: { width: number; height: number }, middle: SourceRect, bottom: SourceRect): KitBands {
  const m = fitSourceToAspect(middle, media, ASPECT.middle);
  return { top: fitSourceToAspect(m, media, W / BANDS.top.h), middle: m, bottom: fitSourceToAspect(bottom, media, ASPECT.bottom) };
}
