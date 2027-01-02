/**
 * マルチトラックのフレーム合成器。
 * プレビューと書き出しで同じ関数を使うので、見た目がズレない。
 * 描画は常に「シーケンス座標（例 1080x1920）」で計算し、出力解像度の差は ctx のスケールで吸収する。
 */

import { CROP_CORNERS, CROP_HANDLES, handlePoint, handleRect, handleSizeFor, selectionRect, type CropHandle } from './crop';
import { clipAtTime, previousAdjacent } from '../model/ops';
import { effectIntensity, effectMotion } from '../model/effects';
import { offsetAt, valueAt } from '../model/keyframes';
import { DEFAULT_MOTION, entranceSeconds, glyphCount, graphemes, motionPose, motionTimes, type MotionPose } from '../model/textMotion';
import {
  clipEnd,
  contentAtomCount,
  sourceTimeAt,
  splitTextContent,
  truncateAtoms,
  type Clip,
  type ContentSegment,
  type Crop,
  type Effect,
  type Sequence,
  type TextProps,
  type Track,
} from '../model/types';
import { wrapJapanese } from './linebreak';
import { upscale } from './upscale';
import { drawCardIcon } from './cardIcons';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RenderSources {
  frameFor(clip: Clip): CanvasImageSource | null;
  sizeFor(clip: Clip): { width: number; height: number } | null;
  /** テロップ内の絵文字（アップロードした画像）を mediaId から解決する。 */
  emojiFor(mediaId: string): HTMLImageElement | null;
}

export interface RenderOptions {
  guides: boolean;
  /** 選択中のクリップに枠を出す（プレビューのみ）。 */
  selectedIds?: string[];
  /**
   * 範囲指定モード中のクリップ id。
   * このクリップだけは切り抜かずに元の絵をまるごと描き、選んでいる範囲を重ねて見せる。
   */
  cropTarget?: string | null;
  /**
   * 止まっているプレビュー: テロップの頭のコマ（出てくる動き・フェードインの始まり）は、出きった姿で描く。
   * 出てくる動きの始まりは透明（または小さい）なので、再生位置に足したばかりのテロップが、止まったままでは見えなかった
   * （どこに出たか分からず、文字を直せない）。頭の 1 コマだけなので、少し進めれば動きの途中も見られる。書き出し・再生には掛けない。
   */
  settleStart?: boolean;
  /** 素材より大きく描く映像を、きれいに拡大する（書き出しだけ。engine/upscale.ts）。 */
  upscale?: boolean;
}

/** settleStart で「頭のコマ」とみなす長さ（秒）。60fps の 1 コマより少し短く。 */
const SETTLE_WINDOW = 1 / 64;

/** テロップが出きる時刻（出てくる動き・タイプライター・フェードインが終わり、消えていく動きにはまだ入らない所）。 */
export function settledTime(clip: Clip, text: TextProps): number {
  const d = clip.duration;
  const typing = text.animation === 'typewriter' ? Math.min(d * 0.6, contentAtomCount(splitTextContent(text.content)) * 0.045) : 0;
  const wanted = Math.max(entranceSeconds(text, d), clip.fadeIn, typing);
  const leave = text.animation === 'custom' && text.motion?.out === 'reverse' ? Math.min(Math.max(0.25, text.animationDuration), d / 2) : Math.min(0.25, d / 2);
  const latest = d - Math.max(leave, clip.fadeOut) - 1e-3;
  return Math.max(0, Math.min(wanted, latest));
}

const supportsLetterSpacing = (() => {
  if (typeof document === 'undefined') return false;
  const ctx = document.createElement('canvas').getContext('2d');
  return ctx !== null && 'letterSpacing' in ctx;
})();

/** フェードイン / フェードアウトの係数（0〜1）。 */
export function fadeEnvelope(local: number, duration: number, fadeIn: number, fadeOut: number): number {
  let v = 1;
  if (fadeIn > 0) v = Math.min(v, local / fadeIn);
  if (fadeOut > 0) v = Math.min(v, (duration - local) / fadeOut);
  return Math.max(0, Math.min(1, v));
}

/**
 * その時刻のフィルタ文字列を組み立てる。
 * `local` と `clipDuration` を渡すと、エフェクトごとの時間指定が効く
 *（渡さなければ、これまでどおり掛けた強さのまま）。
 */
export function effectFilter(
  effects: Effect[],
  pixelScale: number,
  local = 0,
  clipDuration = 0,
): string {
  if (effects.length === 0) return 'none';
  const parts: string[] = [];
  for (const effect of effects) {
    const i = Math.max(0, Math.min(1, effectIntensity(effect, local, clipDuration)));
    switch (effect.type) {
      case 'brightness':
        parts.push(`brightness(${(0.4 + i * 1.2).toFixed(3)})`);
        break;
      case 'contrast':
        parts.push(`contrast(${(0.4 + i * 1.2).toFixed(3)})`);
        break;
      case 'saturate':
        parts.push(`saturate(${(i * 2).toFixed(3)})`);
        break;
      case 'grayscale':
        parts.push(`grayscale(${i.toFixed(3)})`);
        break;
      case 'sepia':
        parts.push(`sepia(${i.toFixed(3)})`);
        break;
      case 'hueRotate':
        parts.push(`hue-rotate(${Math.round(i * 360)}deg)`);
        break;
      case 'blur':
        parts.push(`blur(${(i * 30 * pixelScale).toFixed(2)}px)`);
        break;
      case 'invert':
        parts.push(`invert(${i.toFixed(3)})`);
        break;
    }
  }
  // 動きのエフェクトしか無いときは、フィルタは掛けない（空文字を渡すと無効な指定になる）。
  return parts.length > 0 ? parts.join(' ') : 'none';
}

/** フィルタが使えない端末で、ぼかしのエフェクトを代わりに描くときの半径（画角の座標）。無ければ 0。 */
export function softBlurRadius(effects: Effect[], local: number, clipDuration: number): number {
  let radius = 0;
  for (const effect of effects) {
    if (effect.type !== 'blur') continue;
    const i = Math.max(0, Math.min(1, effectIntensity(effect, local, clipDuration)));
    radius += i * 30;
  }
  return radius;
}

/** 素材を画角に収めたうえで、スケールと位置を適用した矩形。 */
export function fitRect(
  sequence: Sequence,
  clip: Clip,
  media: { width: number; height: number },
  mode: 'cover' | 'contain',
  applyTransform = true,
): Rect {
  const { width: W, height: H } = sequence;
  const mw = media.width || W;
  const mh = media.height || H;
  const base = mode === 'cover' ? Math.max(W / mw, H / mh) : Math.min(W / mw, H / mh);
  const scale = base * (applyTransform ? clip.scale || 1 : 1);
  const w = mw * scale;
  const h = mh * scale;
  return {
    x: (W - w) / 2 + (applyTransform ? clip.x * W : 0),
    y: (H - h) / 2 + (applyTransform ? clip.y * H : 0),
    w,
    h,
  };
}

/** クロップ有効時に、切り抜きを置く出力側の矩形。 */
export function cropDestRect(sequence: Sequence, clip: Clip): Rect {
  const { width: W, height: H } = sequence;
  const w = clip.crop.dw * W * (clip.scale || 1);
  const h = clip.crop.dh * H * (clip.scale || 1);
  const cx = (clip.crop.dx + clip.crop.dw / 2) * W + clip.x * W;
  const cy = (clip.crop.dy + clip.crop.dh / 2) * H + clip.y * H;
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

// ---------- フィルタが使えない端末（iPadOS 17 以前の Safari） ----------

/**
 * キャンバスの `ctx.filter`（ぼかし・明るさ・白黒など）が効くか。
 *
 * Safari が `CanvasRenderingContext2D.filter` に対応したのは 18（iPadOS 18）から。
 * それより前は、代入しても何も起きず（ただの飾りの値になる）、エフェクトと背景ぼかしが黙って効かない。
 * 名前があるかだけでは分からないので、赤い 1 点を白黒のフィルタで描いて、本当に灰色になるかで確かめる。
 */
let filterSupport: boolean | null = null;

export function canvasFilterSupported(): boolean {
  if (filterSupport !== null) return filterSupport;
  try {
    const red = document.createElement('canvas');
    red.width = red.height = 1;
    const rctx = red.getContext('2d');
    const out = document.createElement('canvas');
    out.width = out.height = 1;
    const octx = out.getContext('2d', { willReadFrequently: true });
    if (!rctx || !octx || !('filter' in octx)) {
      filterSupport = false;
    } else {
      rctx.fillStyle = '#ff0000';
      rctx.fillRect(0, 0, 1, 1);
      octx.filter = 'grayscale(1)';
      octx.drawImage(red, 0, 0);
      const [r, g] = octx.getImageData(0, 0, 1, 1).data;
      filterSupport = Math.abs(r - g) < 40;
    }
  } catch {
    filterSupport = false;
  }
  return filterSupport;
}

/** 試験用: フィルタが使えない端末のふりをする（null で調べ直す）。 */
export function setCanvasFilterSupportForTest(value: boolean | null): void {
  filterSupport = value;
}

/** フィルタが使えないとき、効かないエフェクトの種類（ぼかしは代わりの描き方があるので入れない）。 */
export function unsupportedEffectTypes(effects: Effect[]): Effect['type'][] {
  if (canvasFilterSupported()) return [];
  const colorTypes: Effect['type'][] = ['brightness', 'contrast', 'saturate', 'grayscale', 'sepia', 'hueRotate', 'invert'];
  return [...new Set(effects.map((e) => e.type).filter((t) => colorTypes.includes(t)))];
}

let softCanvas: HTMLCanvasElement | null = null;
let softSmall: HTMLCanvasElement | null = null;

/**
 * フィルタを使わずにぼかす（縮めてから引き伸ばす）。`blurPx` は描く先の大きさでのぼかしの半径。
 * 縮めるときに細部が消え、引き伸ばすときのなめらか補間で、ぼかしに近い見た目になる。
 * 小さく縮めすぎるとかくかくするので、2 段で縮める。
 */
function softenWithoutFilter(
  frame: CanvasImageSource,
  src: { sx: number; sy: number; sw: number; sh: number },
  destW: number,
  destH: number,
  blurPx: number,
): HTMLCanvasElement | null {
  if (destW < 1 || destH < 1) return null;
  // 縮める割合: 縮めて引き伸ばすと、ぼかしの半径はおよそ割合の半分になる。少し強めに縮めて、フィルタのぼかしに見た目を寄せる。
  const factor = Math.max(1, blurPx * 1.5);
  // 半径が小さいときに大きな絵を作らないよう、縮めた絵は長い辺 640 までにする。
  const cap = Math.min(1, 640 / (Math.max(destW, destH) / factor));
  const w = Math.max(1, Math.round((destW / factor) * cap));
  const h = Math.max(1, Math.round((destH / factor) * cap));
  const midW = Math.max(w, Math.min(Math.round(destW), w * 4));
  const midH = Math.max(h, Math.min(Math.round(destH), h * 4));
  if (!softSmall) softSmall = document.createElement('canvas');
  if (!softCanvas) softCanvas = document.createElement('canvas');
  const small = softSmall;
  const mid = softCanvas;
  if (small.width !== w || small.height !== h) {
    small.width = w;
    small.height = h;
  }
  if (mid.width !== midW || mid.height !== midH) {
    mid.width = midW;
    mid.height = midH;
  }
  const sctx = small.getContext('2d');
  const mctx = mid.getContext('2d');
  if (!sctx || !mctx) return null;
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = 'high';
  mctx.imageSmoothingEnabled = true;
  mctx.imageSmoothingQuality = 'high';
  sctx.clearRect(0, 0, w, h);
  sctx.drawImage(frame, src.sx, src.sy, src.sw, src.sh, 0, 0, w, h);
  mctx.clearRect(0, 0, midW, midH);
  mctx.drawImage(small, 0, 0, midW, midH);
  return mid;
}

// ---------- 背景ぼかし ----------

/**
 * 背景のぼかしを作る。
 *
 * 全解像度のまま ctx.filter = blur(...) をかけると、毎フレームその計算が走って
 * プレビューのコマ落ちの原因になる。ぼかした絵はもともと細部が無いので、
 * 小さく描いてからぼかし、拡大して使っても見た目はほとんど変わらない。
 * ぼかし半径も同じ比率で縮めるので結果は一致する。
 */
const BACKDROP_MAX_EDGE = 160;
let backdropCanvas: HTMLCanvasElement | null = null;

function blurredBackdrop(
  frame: CanvasImageSource,
  frameSize: { width: number; height: number },
  targetWidth: number,
  targetHeight: number,
  blurPx: number,
): HTMLCanvasElement | null {
  if (targetWidth <= 0 || targetHeight <= 0) return null;
  const scale = Math.min(1, BACKDROP_MAX_EDGE / Math.max(targetWidth, targetHeight));
  const w = Math.max(1, Math.round(targetWidth * scale));
  const h = Math.max(1, Math.round(targetHeight * scale));

  if (!backdropCanvas) backdropCanvas = document.createElement('canvas');
  const canvas = backdropCanvas;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!canvasFilterSupported()) {
    // フィルタが使えない端末: 縮めて引き伸ばしたぼかしに、暗くする幕（brightness 0.6 の代わり）を重ねる。
    const soft = softenWithoutFilter(frame, { sx: 0, sy: 0, sw: frameSize.width, sh: frameSize.height }, w, h, Math.max(1, blurPx * scale));
    if (!soft) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(soft, 0, 0, w, h);
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.fillRect(0, 0, w, h);
    return canvas;
  }
  ctx.filter = `blur(${Math.max(1, blurPx * scale).toFixed(2)}px) brightness(0.6) saturate(1.15)`;
  try {
    // ぼかしで端が透けないよう、少しはみ出させて描く。
    const bleed = Math.max(2, blurPx * scale * 2);
    ctx.drawImage(frame, -bleed, -bleed, w + bleed * 2, h + bleed * 2);
  } catch {
    return null;
  }
  ctx.filter = 'none';
  return canvas;
}

// ---------- 映像 ----------

interface DrawContext {
  sequence: Sequence;
  sources: RenderSources;
  pixelScale: number;
  /** 範囲指定モード中のクリップ id。 */
  cropTarget?: string | null;
  /** 素材より大きく描く映像を、きれいに拡大する（書き出しだけ。engine/upscale.ts）。 */
  upscale?: boolean;
}

function drawVisualClip(
  ctx: CanvasRenderingContext2D,
  dc: DrawContext,
  clip: Clip,
  time: number,
  extraAlpha: number,
  offsetX = 0,
) {
  const frame = dc.sources.frameFor(clip);
  const size = dc.sources.sizeFor(clip);
  if (!frame || !size) return;

  const local = time - clip.start;
  const env = fadeEnvelope(local, clip.duration, clip.fadeIn, clip.fadeOut);
  const alpha = clip.opacity * env * extraAlpha;
  if (alpha <= 0.002) return;

  ctx.save();
  ctx.globalAlpha = alpha;
  if (offsetX) ctx.translate(offsetX, 0);
  if (clip.rotate) {
    ctx.translate(dc.sequence.width / 2, dc.sequence.height / 2);
    ctx.rotate((clip.rotate * Math.PI) / 180);
    ctx.translate(-dc.sequence.width / 2, -dc.sequence.height / 2);
  }

  try {
    // 余白を同じ映像のぼかしで埋める（ショート動画の定番）
    if (clip.bgBlur.enabled) {
      const backdrop = fitRect(dc.sequence, clip, size, 'cover', false);
      const zoom = clip.bgBlur.zoom || 1;
      const bw = backdrop.w * zoom;
      const bh = backdrop.h * zoom;
      const blurred = blurredBackdrop(frame, size, bw, bh, dc.sequence.width * clip.bgBlur.strength);
      if (blurred) {
        ctx.drawImage(blurred, backdrop.x - (bw - backdrop.w) / 2, backdrop.y - (bh - backdrop.h) / 2, bw, bh);
      }
    }

    const filterOk = canvasFilterSupported();
    if (filterOk) ctx.filter = effectFilter(clip.effects, dc.pixelScale, local, clip.duration);
    // フィルタが使えない端末では、ぼかしのエフェクトだけ、縮めて引き伸ばす描き方で代わりにする（色のエフェクトは効かない。インスペクタで知らせる）。
    const blurRadius = filterOk ? 0 : softBlurRadius(clip.effects, local, clip.duration);

    // 動きのエフェクト（寄る・揺らす・周りを暗く）。絵の置き場を中心に拡大・ずらし、置き場からはみ出した分は切る
    //（3 分割の帯が、隣の帯へはみ出さないように）。範囲指定中は、選ぶ絵が動くと選べないので掛けない。
    const motion = dc.cropTarget === clip.id ? null : effectMotion(clip.effects, local, clip.duration);
    const moving = !!motion && (motion.scale !== 1 || motion.dx !== 0 || motion.dy !== 0);
    const place: Rect =
      clip.crop.enabled && dc.cropTarget !== clip.id
        ? cropDestRect(dc.sequence, clip)
        : dc.cropTarget === clip.id
          ? cropSourceRect(dc.sequence, clip, size)
          : fitRect(dc.sequence, clip, size, clip.bgBlur.enabled ? 'contain' : clip.fit);
    if (motion && moving) {
      const short = Math.min(place.w, place.h);
      const cx = place.x + place.w / 2;
      const cy = place.y + place.h / 2;
      ctx.beginPath();
      ctx.rect(place.x, place.y, place.w, place.h);
      ctx.clip();
      ctx.translate(cx + motion.dx * short, cy + motion.dy * short);
      ctx.scale(motion.scale, motion.scale);
      ctx.translate(-cx, -cy);
    }

    if (clip.crop.enabled && dc.cropTarget !== clip.id) {
      const dest = place;
      const src = {
        sx: clip.crop.sx * size.width,
        sy: clip.crop.sy * size.height,
        sw: Math.max(1, clip.crop.sw * size.width),
        sh: Math.max(1, clip.crop.sh * size.height),
      };
      const soft = blurRadius > 0 ? softenWithoutFilter(frame, src, dest.w, dest.h, blurRadius) : null;
      const sharp = !soft && dc.upscale ? upscale(frame as TexImageSource, src, size, dest.w * dc.pixelScale, dest.h * dc.pixelScale) : null;
      if (soft) ctx.drawImage(soft, dest.x, dest.y, dest.w, dest.h);
      else if (sharp) ctx.drawImage(sharp, dest.x, dest.y, dest.w, dest.h);
      else ctx.drawImage(frame, src.sx, src.sy, src.sw, src.sh, dest.x, dest.y, dest.w, dest.h);
    } else {
      // 範囲指定モード中は、どこを切り抜くか見えないと選べないので必ず全体を描く（place がその大きさ）。
      const whole = { sx: 0, sy: 0, sw: size.width, sh: size.height };
      const soft = blurRadius > 0 ? softenWithoutFilter(frame, whole, place.w, place.h, blurRadius) : null;
      const sharp =
        !soft && dc.upscale && dc.cropTarget !== clip.id
          ? upscale(frame as TexImageSource, whole, size, place.w * dc.pixelScale, place.h * dc.pixelScale)
          : null;
      ctx.drawImage(soft ?? sharp ?? frame, place.x, place.y, place.w, place.h);
    }

    if (motion && motion.vignette > 0) {
      // 周りを暗く。色のフィルタは絵にだけ掛けたいので、ここでは外す。拡大・ずれの影響も受けないよう、座標を戻して置き場に重ねる。
      ctx.filter = 'none';
      if (moving) {
        const short = Math.min(place.w, place.h);
        const cx = place.x + place.w / 2;
        const cy = place.y + place.h / 2;
        ctx.translate(cx, cy);
        ctx.scale(1 / motion.scale, 1 / motion.scale);
        ctx.translate(-cx - motion.dx * short, -cy - motion.dy * short);
      }
      const cx = place.x + place.w / 2;
      const cy = place.y + place.h / 2;
      const outer = Math.hypot(place.w, place.h) / 2;
      const shade = ctx.createRadialGradient(cx, cy, outer * 0.35, cx, cy, outer);
      shade.addColorStop(0, 'rgba(0,0,0,0)');
      shade.addColorStop(1, `rgba(0,0,0,${(motion.vignette * 0.9).toFixed(3)})`);
      ctx.fillStyle = shade;
      ctx.fillRect(place.x, place.y, place.w, place.h);
    }
  } catch {
    /* デコード待ちなど。次のフレームで描ければよい。 */
  }
  ctx.restore();
  ctx.filter = 'none';
  ctx.globalAlpha = 1;
}

function renderVideoTrack(ctx: CanvasRenderingContext2D, dc: DrawContext, track: Track, time: number) {
  const current = clipAtTime(dc.sequence, track.id, time);
  if (!current) return;

  const transition = current.transitionIn;
  const inTransition =
    transition.type !== 'none' && transition.duration > 0 && time < current.start + transition.duration;
  const previous = inTransition ? previousAdjacent(dc.sequence, current) : null;

  if (!previous) {
    drawVisualClip(ctx, dc, current, time, 1);
    return;
  }

  const p = Math.max(0, Math.min(1, (time - current.start) / transition.duration));
  const W = dc.sequence.width;

  switch (transition.type) {
    case 'fade':
      // 一度背景（黒）を通ってから次のカットへ
      if (p < 0.5) drawVisualClip(ctx, dc, previous, time, 1 - p * 2);
      else drawVisualClip(ctx, dc, current, time, (p - 0.5) * 2);
      break;
    case 'slide':
      drawVisualClip(ctx, dc, previous, time, 1, -p * W);
      drawVisualClip(ctx, dc, current, time, 1, (1 - p) * W);
      break;
    case 'wipe':
      drawVisualClip(ctx, dc, previous, time, 1);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, p * W, dc.sequence.height);
      ctx.clip();
      drawVisualClip(ctx, dc, current, time, 1);
      ctx.restore();
      break;
    case 'flash':
      drawVisualClip(ctx, dc, previous, time, 1 - p);
      drawVisualClip(ctx, dc, current, time, p);
      ctx.save();
      ctx.globalAlpha = Math.sin(p * Math.PI) * 0.85;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, W, dc.sequence.height);
      ctx.restore();
      break;
    case 'dissolve':
    default:
      drawVisualClip(ctx, dc, previous, time, 1);
      drawVisualClip(ctx, dc, current, time, p);
      break;
  }
}

// ---------- テキスト ----------

/** 折り返し後の1行ぶん。絵文字はテキストと地続きに並ぶ1つのトークンとして扱う。 */
type LineToken = { text: string } | { emoji: string };

/** 絵文字は正方形の枠に収める分、ここでは常にこの幅として折り返し計算する。 */
function lineWidth(ctx: CanvasRenderingContext2D, tokens: LineToken[], emojiSize: number): number {
  let w = 0;
  for (const t of tokens) w += 'emoji' in t ? emojiSize : ctx.measureText(t.text).width;
  return w;
}

function wrapContent(
  ctx: CanvasRenderingContext2D,
  segments: ContentSegment[],
  maxWidth: number,
  emojiSize: number,
): LineToken[][] {
  const lines: LineToken[][] = [];
  let line: LineToken[] = [];
  let width = 0;

  const breakLine = () => {
    // 折り返した行の末尾に空白だけが残っていると、幅の計算や中央寄せがずれる。
    while (line.length > 0) {
      const last = line[line.length - 1];
      if (!('text' in last) || !/^\s+$/.test(last.text)) break;
      width -= ctx.measureText(last.text).width;
      line.pop();
    }
    lines.push(line);
    line = [];
    width = 0;
  };

  const place = (token: LineToken, w: number) => {
    line.push(token);
    width += w;
  };

  const placeWord = (raw: string) => {
    let word = raw;
    let w = ctx.measureText(word).width;
    if (width > 0 && width + w > maxWidth) {
      breakLine();
      word = word.trimStart();
      if (word === '') return;
      w = ctx.measureText(word).width;
    }
    if (width === 0 && w > maxWidth) {
      // 単語1つで折り返し幅を超える（日本語など単語区切りが無い場合）。
      // 幅だけで切ると語の途中で切れるので、意味の切れ目を見て折る。
      const parts = wrapJapanese(word, {
        measure: (str) => ctx.measureText(str).width,
        maxWidth,
      });
      parts.forEach((part, i) => {
        if (i > 0) breakLine();
        place({ text: part }, ctx.measureText(part).width);
      });
      return;
    }
    place({ text: word }, w);
  };

  const placeEmoji = (id: string) => {
    if (width > 0 && width + emojiSize > maxWidth) breakLine();
    place({ emoji: id }, emojiSize);
  };

  for (const seg of segments) {
    if ('emoji' in seg) {
      placeEmoji(seg.emoji);
      continue;
    }
    seg.text.split('\n').forEach((paragraph, i) => {
      if (i > 0) breakLine();
      if (paragraph === '') return;
      const words = paragraph.match(/\S+\s*|\s+/g) ?? [paragraph];
      words.forEach(placeWord);
    });
  }
  lines.push(line);
  return lines;
}

export interface TextAnim {
  alpha: number;
  scale: number;
  /** 横・縦だけにかける伸び縮み（ぷるん）。1 なら形はそのまま。 */
  stretchX: number;
  stretchY: number;
  offsetX: number;
  offsetY: number;
  visibleChars: number | null;
  /**
   * 左から何割まで見えているか（0〜1）。null なら切り取らない。
   * タイプライターと違って**文字の途中でも切る**ので、字の形が端から現れる。
   */
  reveal: number | null;
  /** 傾き（度）。自分で作った動きだけが使う。 */
  rotate: number;
  /** 回す・伸び縮みする中心（文字の塊の中央からのずれ）。自分で作った動きだけが使う。 */
  anchorX: number;
  anchorY: number;
  /** 1 文字ずつ動くとき、何文字目がどんな姿か（空白は数えない）。null なら全体で動く。 */
  glyph: ((index: number) => MotionPose) | null;
}

export function textAnimation(text: TextProps, local: number, duration: number): TextAnim {
  const anim: TextAnim = { alpha: 1, scale: 1, stretchX: 1, stretchY: 1, offsetX: 0, offsetY: 0, visibleChars: null, reveal: null, rotate: 0, anchorX: 0, anchorY: 0, glyph: null };
  const inDur = Math.max(0.05, Math.min(text.animationDuration, duration / 2));
  const outDur = Math.min(0.25, duration / 2);
  const tIn = Math.max(0, Math.min(1, local / inDur));
  const tOut = Math.max(0, Math.min(1, (duration - local) / outDur));
  const ease = 1 - Math.pow(1 - tIn, 3);

  switch (text.animation) {
    case 'fade':
      anim.alpha = Math.min(tIn, tOut);
      break;
    case 'pop':
      anim.scale = 0.6 + 0.4 * ease + Math.sin(tIn * Math.PI) * 0.09;
      anim.alpha = Math.min(1, tIn * 2, tOut * 2);
      break;
    case 'zoom':
      anim.scale = 1.6 - 0.6 * ease;
      anim.alpha = Math.min(1, tIn * 1.6, tOut * 2);
      break;
    case 'bounce': {
      const bounce = tIn >= 1 ? 1 : 1 - Math.pow(2, -9 * tIn) * Math.abs(Math.cos(tIn * Math.PI * 2.4));
      anim.offsetY = (1 - bounce) * -140;
      anim.alpha = Math.min(1, tIn * 3, tOut * 2);
      break;
    }
    case 'rise':
      // 字幕向けの控えめな入り。少しだけ浮き上がりながら出る（大きく動かないので読む邪魔をしない）。
      anim.offsetY = (1 - ease) * 36;
      anim.alpha = Math.min(tIn, tOut);
      break;
    case 'stretch': {
      // つぶれた形から縦に伸びて、行き過ぎて戻る。縦が縮むほど横に広げて、量（面積）が変わって見えないようにする。
      const grow = tIn >= 1 ? 1 : 1 - Math.exp(-7 * tIn) * Math.cos(tIn * Math.PI * 3.2);
      anim.stretchY = Math.max(0.05, grow);
      anim.stretchX = 1 + (1 - grow) * 0.35;
      anim.alpha = Math.min(1, tIn * 4, tOut * 2);
      break;
    }
    case 'slideUp':
      anim.offsetY = (1 - ease) * 110;
      anim.alpha = Math.min(1, tIn * 1.6, tOut * 2);
      break;
    case 'slideDown':
      anim.offsetY = (1 - ease) * -110;
      anim.alpha = Math.min(1, tIn * 1.6, tOut * 2);
      break;
    case 'slideLeft':
      anim.offsetX = (1 - ease) * 220;
      anim.alpha = Math.min(1, tIn * 1.6, tOut * 2);
      break;
    case 'slideRight':
      anim.offsetX = (1 - ease) * -220;
      anim.alpha = Math.min(1, tIn * 1.6, tOut * 2);
      break;
    case 'wipe':
      // 端から現れる。文字そのものは動かさないので、字幕として読みやすい。
      anim.reveal = ease;
      anim.alpha = Math.min(1, tOut * 2);
      break;
    case 'shake': {
      // 強いツッコミ用。出たあと短く震えて、すぐ止まる。
      // 止まらないと読めないので、揺れは入りの間だけ。
      const decay = Math.max(0, 1 - tIn);
      anim.offsetX = Math.sin(tIn * Math.PI * 14) * 26 * decay * decay;
      anim.offsetY = Math.cos(tIn * Math.PI * 11) * 16 * decay * decay;
      anim.scale = 1 + 0.06 * decay;
      anim.alpha = Math.min(1, tIn * 6, tOut * 2);
      break;
    }
    case 'typewriter': {
      // 絵文字は1文字ぶんとして数える（トークン文字列の途中半端な位置で切れないように）。
      const chars = contentAtomCount(splitTextContent(text.content));
      const speed = Math.min(duration * 0.6, chars * 0.045);
      anim.visibleChars = speed <= 0 ? chars : Math.ceil((local / speed) * chars);
      anim.alpha = Math.min(1, tOut * 2);
      break;
    }
    case 'custom': {
      const m = text.motion ?? DEFAULT_MOTION;
      const times = motionTimes(m, text.animationDuration, duration, m.each > 0 ? glyphCount(text.content) : 1);
      const left = times.leave > 0 ? Math.max(0, Math.min(1, (duration - local) / times.leave)) : 1;
      const back = m.out === 'reverse' && left < 1;
      if (!back && times.each > 0 && local < times.enter) {
        anim.glyph = (i) => motionPose(m, (local - i * times.each) / times.one);
      } else {
        const pose = motionPose(m, back ? left : local / times.one);
        anim.scale = pose.scale;
        anim.offsetX = pose.x;
        anim.offsetY = pose.y;
        anim.rotate = pose.rotate;
        anim.alpha = pose.alpha;
        anim.stretchX = pose.ratio;
        anim.anchorX = pose.ax;
        anim.anchorY = pose.ay;
      }
      if (m.out === 'fade') anim.alpha *= Math.min(1, left * 2);
      break;
    }
    default:
      break;
  }
  return anim;
}

/** 絵文字画像を、縦横比を保ったまま size 四方の枠へ収めて描く（実際の文字の1文字ぶんの見た目に合わせる）。 */
function drawEmojiGlyph(ctx: CanvasRenderingContext2D, img: HTMLImageElement, x: number, yMid: number, size: number) {
  const iw = img.naturalWidth || size;
  const ih = img.naturalHeight || size;
  if (!iw || !ih) return;
  const scale = Math.min(size / iw, size / ih);
  const w = iw * scale;
  const h = ih * scale;
  try {
    ctx.drawImage(img, x + (size - w) / 2, yMid - h / 2, w, h);
  } catch {
    /* デコード待ちなど。次のフレームで描ければよい。 */
  }
}

function drawTextClip(
  ctx: CanvasRenderingContext2D,
  sequence: Sequence,
  clip: Clip,
  time: number,
  bounds: Map<string, Rect>,
  sources: RenderSources,
  settleStart = false,
) {
  const text = clip.text;
  if (!text) return;
  const local = time - clip.start;
  // 止まっているプレビューの頭のコマは、出きった所の姿で描く（RenderOptions.settleStart）。
  const shown = settleStart && local < SETTLE_WINDOW ? settledTime(clip, text) : local;
  const anim = textAnimation(text, shown, clip.duration);
  const env = fadeEnvelope(shown, clip.duration, clip.fadeIn, clip.fadeOut);
  const alpha = anim.alpha * Math.max(0, Math.min(1, valueAt(clip, 'opacity', local)[0])) * env;
  // キーフレームの大きさは、文字の大きさではなく絵として伸び縮みさせる（大きくなる途中で、折り返しの位置が変わらないように）。
  const [grow] = offsetAt(clip, 'scale', local);
  const [wide] = valueAt(clip, 'ratio', local);
  if (alpha <= 0.002 || grow <= 0.001 || wide <= 0.001) return;

  const allSegments = splitTextContent(text.content);
  const segments = anim.visibleChars === null ? allSegments : truncateAtoms(allSegments, anim.visibleChars);
  const limitWidth = sequence.width * text.maxWidth;
  // 古い保存ファイルにはこの項目が無いので、既定に倒して読む。
  const shrinkToWidth = (text.fit ?? 'wrap') === 'shrink';

  ctx.save();
  if (supportsLetterSpacing) ctx.letterSpacing = `${text.letterSpacing}px`;
  ctx.textBaseline = 'middle';

  const useSegments = segments.length ? segments : [{ text: ' ' }];
  const setFont = (size: number) => {
    ctx.font = `${text.weight} ${size}px ${text.fontFamily}`;
  };

  let fontSize = text.fontSize * (clip.scale || 1);
  // 絵文字は正方形の枠として、だいたい大文字1文字ぶんの見た目の大きさに合わせる。
  let emojiSize = fontSize * 1.05;
  setFont(fontSize);
  // 「縮めて合わせる」ときは幅で折り返さない。行は書いた改行のとおりにする。
  let lines = wrapContent(ctx, useSegments, shrinkToWidth ? Infinity : limitWidth, emojiSize);

  if (shrinkToWidth) {
    // 見出しの作法。行の分け方は人が決め、横幅いっぱいになる大きさを機械が出す。
    // 指定した大きさは上限として扱い、超えるときだけ縮める。
    const widest = Math.max(1, ...lines.map((line) => lineWidth(ctx, line, emojiSize)));
    if (widest > limitWidth) {
      fontSize = Math.max(4, (fontSize * limitWidth) / widest);
      emojiSize = fontSize * 1.05;
      setFont(fontSize);
      lines = wrapContent(ctx, useSegments, Infinity, emojiSize);
    }
  }
  const lineHeight = fontSize * text.lineHeight;
  const blockHeight = lineHeight * lines.length;
  const widths = lines.map((line) => lineWidth(ctx, line, emojiSize));
  const blockWidth = Math.max(1, ...widths);

  const [px, py] = valueAt(clip, 'position', local);
  const cx = (0.5 + px) * sequence.width + anim.offsetX;
  const cy = (0.5 + py) * sequence.height + anim.offsetY;

  const padX = fontSize * 0.34;
  const padY = fontSize * 0.2;

  // 台紙。文字の塊の大きさが決まってから、その外側へ敷く。
  const frame = text.frame ?? null;
  const cardInner = fontSize * 0.55;
  const headingSize = fontSize * 0.46;
  const bandHeight = frame && frame.heading ? headingSize * 2.3 : 0;
  const cardWidth = frame ? blockWidth + cardInner * 2 : 0;
  const cardHeight = frame ? bandHeight + blockHeight + cardInner * 2 : 0;
  // 帯のぶんだけ本文を下げる（帯の下の領域の中央に来る）。
  const bodyOffsetY = bandHeight / 2;
  // 掴める範囲。台紙があるならその大きさ、無ければ文字の塊。アンカーポイントも、この大きさを基準にする。
  const boundsW = frame ? cardWidth : blockWidth + padX * 2;
  const boundsH = frame ? cardHeight : blockHeight + padY;

  const turn = ((valueAt(clip, 'rotate', local)[0] + anim.rotate) * Math.PI) / 180;
  const [ax, ay] = valueAt(clip, 'anchor', local);
  const pivotX = (ax + anim.anchorX) * boundsW;
  const pivotY = (ay + anim.anchorY) * boundsH;
  ctx.translate(cx + pivotX, cy + pivotY);
  ctx.rotate(turn);
  ctx.scale(anim.scale * anim.stretchX * grow * wide, anim.scale * anim.stretchY * grow);
  ctx.translate(-pivotX, -pivotY);
  ctx.globalAlpha = alpha;

  if (anim.reveal !== null) {
    // 台紙ごと切る。縁や影がはみ出さないよう、塊より少し広めに取ってある。
    const w = Math.max(blockWidth + padX * 2, cardWidth) + text.strokeWidth * 4;
    const h = Math.max(blockHeight + padY * 2, cardHeight) + text.strokeWidth * 4 + text.shadow * 2;
    ctx.beginPath();
    ctx.rect(-w / 2, -h / 2, w * anim.reveal, h);
    ctx.clip();
  }

  if (frame) {
    drawCard(ctx, frame, -cardWidth / 2, -cardHeight / 2, cardWidth, cardHeight, bandHeight, headingSize, text.fontFamily);
  }

  if (text.bgOpacity > 0) {
    ctx.save();
    ctx.globalAlpha = alpha * text.bgOpacity;
    ctx.fillStyle = text.bgColor;
    lines.forEach((line, i) => {
      if (line.length === 0) return;
      const w = widths[i] + padX * 2;
      const y = -blockHeight / 2 + i * lineHeight;
      const x =
        text.align === 'left' ? -blockWidth / 2 - padX : text.align === 'right' ? blockWidth / 2 - w + padX : -w / 2;
      roundRect(ctx, x, y, w, lineHeight, fontSize * 0.18);
      ctx.fill();
    });
    ctx.restore();
  }

  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  // 絵文字とテキストをトークンごとに手で並べていくため、canvas 側の揃えは使わず常に left 基準で描く。
  ctx.textAlign = 'left';

  // 縁は外側から内側へ重ねる。canvas の線は輪郭の内外へ半分ずつ広がるので、
  // 外側の線は「内側の縁 + 外側の縁」の太さで引くと、内側の縁の外にちょうど残る。
  const outerWidth = text.strokeWidth2 ?? 0;
  const layers: ('outer' | 'inner' | 'fill')[] = [
    ...(outerWidth > 0 ? (['outer'] as const) : []),
    ...(text.strokeWidth > 0 ? (['inner'] as const) : []),
    'fill',
  ];
  const shadowY = text.shadowY ?? text.shadow * 0.25;
  /** 文字を 1 枚ぶん描く。影はいちばん外の縁にだけ落とす（内側にも落とすと縁の中が濁る）。 */
  const paint = (layer: 'outer' | 'inner' | 'fill', str: string, x: number, y: number) => {
    if (layer !== 'fill' && layer === layers[0] && (text.shadow > 0 || shadowY > 0)) {
      ctx.shadowColor = text.shadowColor ?? 'rgba(0,0,0,0.65)';
      ctx.shadowBlur = text.shadow;
      ctx.shadowOffsetY = shadowY;
    }
    if (layer === 'outer') {
      ctx.strokeStyle = text.strokeColor2 ?? '#000000';
      ctx.lineWidth = (text.strokeWidth + outerWidth) * 2;
      ctx.strokeText(str, x, y);
    } else if (layer === 'inner') {
      ctx.strokeStyle = text.strokeColor;
      ctx.lineWidth = text.strokeWidth * 2;
      ctx.strokeText(str, x, y);
    } else {
      if (text.color2) {
        // 上から下へ、なだらかに色を変える（行ごとに、文字の高さに合わせて）。
        const fill = ctx.createLinearGradient(0, y - fontSize * 0.42, 0, y + fontSize * 0.42);
        fill.addColorStop(0, text.color);
        fill.addColorStop(1, text.color2);
        ctx.fillStyle = fill;
      } else {
        ctx.fillStyle = text.color;
      }
      ctx.fillText(str, x, y);
    }
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
  };

  /** 1 文字ずつ動くとき。隣の文字の縁が前の文字の上に乗らないよう、全部の縁 → 全部の塗り、の順に描く。 */
  const glyphs: { str?: string; img?: HTMLImageElement | null; x: number; y: number; w: number }[] = [];

  lines.forEach((line, i) => {
    const y = -blockHeight / 2 + bodyOffsetY + i * lineHeight + lineHeight / 2;
    const w = widths[i];
    let x = text.align === 'left' ? -blockWidth / 2 : text.align === 'right' ? blockWidth / 2 - w : -w / 2;

    for (const token of line) {
      if ('emoji' in token) {
        const img = sources.emojiFor(token.emoji);
        if (anim.glyph) glyphs.push({ img, x, y, w: emojiSize });
        else if (img) drawEmojiGlyph(ctx, img, x, y, emojiSize);
        x += emojiSize;
        continue;
      }
      if (anim.glyph) {
        let before = '';
        for (const g of graphemes(token.text)) {
          const from = ctx.measureText(before).width;
          before += g;
          if (g.trim() !== '') glyphs.push({ str: g, x: x + from, y, w: ctx.measureText(before).width - from });
        }
      } else {
        for (const layer of layers) paint(layer, token.text, x, y);
      }
      x += ctx.measureText(token.text).width;
    }
  });

  if (anim.glyph) {
    const poses = glyphs.map((_, i) => anim.glyph!(i));
    for (const layer of layers) {
      glyphs.forEach((g, i) => {
        const pose = poses[i];
        if (pose.alpha <= 0.002 || (g.str === undefined && layer !== 'fill')) return;
        ctx.save();
        ctx.globalAlpha = alpha * pose.alpha;
        const gx = pose.ax * g.w;
        const gy = pose.ay * fontSize;
        ctx.translate(g.x + g.w / 2 + pose.x + gx, g.y + pose.y + gy);
        ctx.rotate((pose.rotate * Math.PI) / 180);
        ctx.scale(pose.scale * pose.ratio, pose.scale);
        ctx.translate(-gx, -gy);
        if (g.str !== undefined) paint(layer, g.str, -g.w / 2, 0);
        else if (g.img) drawEmojiGlyph(ctx, g.img, -g.w / 2, 0, emojiSize);
        ctx.restore();
      });
    }
  }

  ctx.restore();

  // 枠は、キーフレームで動いた先に出す（出てくるときの弾みまでは追わない）。
  const w = boundsW * grow * wide;
  const h = boundsH * grow;
  const midX = cx + pivotX - (Math.cos(turn) * pivotX * grow * wide - Math.sin(turn) * pivotY * grow);
  const midY = cy + pivotY - (Math.sin(turn) * pivotX * grow * wide + Math.cos(turn) * pivotY * grow);
  bounds.set(clip.id, { x: midX - w / 2, y: midY - h / 2, w, h });
}

/**
 * 台紙を引く。角の丸い板・見出しの帯・枠・見出しの文字と印、の順に重ねる。
 * 帯は板の丸みからはみ出さないよう、板の形で切り抜いてから塗る。
 */
function drawCard(
  ctx: CanvasRenderingContext2D,
  frame: NonNullable<TextProps['frame']>,
  x: number,
  y: number,
  w: number,
  h: number,
  bandHeight: number,
  headingSize: number,
  fontFamily: string,
) {
  ctx.save();

  if (frame.shadow > 0) {
    ctx.shadowColor = 'rgba(0,0,0,0.38)';
    ctx.shadowBlur = frame.shadow;
    ctx.shadowOffsetY = frame.shadow * 0.3;
  }
  ctx.fillStyle = frame.background;
  roundRect(ctx, x, y, w, h, frame.radius);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;

  if (bandHeight > 0) {
    ctx.save();
    roundRect(ctx, x, y, w, h, frame.radius);
    ctx.clip();
    ctx.fillStyle = frame.headingBackground;
    ctx.fillRect(x, y, w, bandHeight);
    ctx.restore();
  }

  if (frame.borderWidth > 0) {
    const half = frame.borderWidth / 2;
    ctx.strokeStyle = frame.borderColor;
    ctx.lineWidth = frame.borderWidth;
    roundRect(ctx, x + half, y + half, w - frame.borderWidth, h - frame.borderWidth, Math.max(0, frame.radius - half));
    ctx.stroke();
  }

  if (frame.heading && bandHeight > 0) {
    const midY = y + bandHeight / 2;
    const iconSize = headingSize * 1.3;
    const inset = headingSize * 1.1;
    ctx.font = `700 ${headingSize}px ${fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = frame.headingColor;
    ctx.fillText(frame.heading, x + w / 2, midY);
    // 印の線の太さは 24 の枠での値。帯の文字と同じくらいの重さに見えるところ。
    if (frame.iconLeft) drawCardIcon(ctx, frame.iconLeft, x + inset, midY, iconSize, frame.headingColor, 2.2);
    if (frame.iconRight) drawCardIcon(ctx, frame.iconRight, x + w - inset, midY, iconSize, frame.headingColor, 2.2);
  }

  ctx.restore();
}

// ---------- ガイド ----------

function drawGuides(ctx: CanvasRenderingContext2D, sequence: Sequence) {
  const { width: W, height: H } = sequence;
  ctx.save();
  ctx.strokeStyle = 'rgba(231,229,223,0.3)';
  ctx.lineWidth = Math.max(1, W / 540);
  ctx.setLineDash([W / 60, W / 60]);
  // SNS の UI（上部ヘッダ / 下部キャプション / 右のボタン列）に隠れやすい範囲
  ctx.beginPath();
  ctx.moveTo(0, H * 0.08);
  ctx.lineTo(W, H * 0.08);
  ctx.moveTo(0, H * 0.82);
  ctx.lineTo(W, H * 0.82);
  ctx.moveTo(W * 0.82, 0);
  ctx.lineTo(W * 0.82, H);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(231,229,223,0.14)';
  ctx.beginPath();
  ctx.moveTo(W / 2, 0);
  ctx.lineTo(W / 2, H);
  ctx.moveTo(0, H / 2);
  ctx.lineTo(W, H / 2);
  ctx.stroke();
  ctx.restore();
}

/** 位置のキーフレームを結ぶ道筋（選んでいるテロップだけ。書き出しには出ない）。 */
function drawPath(ctx: CanvasRenderingContext2D, sequence: Sequence, clip: Clip) {
  const keys = clip.keys?.position;
  if (!keys || keys.length < 2) return;
  const points = keys.map((k) => [(0.5 + clip.x + k.v[0]) * sequence.width, (0.5 + clip.y + k.v[1]) * sequence.height]);
  ctx.save();
  ctx.beginPath();
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  const r = sequence.width / 75;
  const line = sequence.width / 220;
  // 暗い縁を敷いて、明るい映像の上でも見えるように。
  ctx.strokeStyle = 'rgba(0,0,0,0.6)';
  ctx.lineWidth = line * 2.2;
  ctx.stroke();
  ctx.strokeStyle = '#d6f64b';
  ctx.lineWidth = line;
  ctx.stroke();
  ctx.fillStyle = '#d6f64b';
  ctx.strokeStyle = 'rgba(0,0,0,0.7)';
  for (const [x, y] of points) {
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
    ctx.stroke();
    ctx.fill();
  }
  ctx.restore();
}

function outline(ctx: CanvasRenderingContext2D, sequence: Sequence, rect: Rect, color: string) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(2, sequence.width / 360);
  ctx.setLineDash([sequence.width / 90, sequence.width / 120]);
  ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
  ctx.restore();
}

/**
 * 範囲指定モードで、元の絵がまるごと描かれている矩形。
 *
 * ふつうは画面に映っているとおりの置き方（`clip.fit`）。選んだ所がそのまま残る見た目にするため。
 * 出力の枠を固定するクリップ（3 分割の帯）は、元の絵を**画面に収めて**見せる。
 * 映っているとおりに置くと、横長の素材の左右が画面の外に出てしまい、端にある顔などを選べない。
 */
export function cropSourceRect(sequence: Sequence, clip: Clip, media: { width: number; height: number }): Rect {
  if (clip.crop.keepDest) return fitRect(sequence, clip, media, 'contain', false);
  return fitRect(sequence, clip, media, clip.fit);
}

/** 出力の枠を固定するクリップで、選ぶ範囲に使う縦横比（出力の枠と同じ比。違うと絵が伸びる）。 */
export function keptDestRatio(sequence: Sequence, clip: Clip): number | null {
  if (!clip.crop.keepDest || clip.crop.dh <= 0) return null;
  return (clip.crop.dw * sequence.width) / (clip.crop.dh * sequence.height);
}

/**
 * 切り抜きの位置を、いま画面に映っている場所のまま保つように出力側の矩形を決める。
 * 「囲んだところ以外が消える」という見た目になるので、範囲を選んだ結果が予測しやすい。
 */
export function cropDestForSelection(sequence: Sequence, clip: Clip, source: Rect, crop: Crop): Crop {
  // 出力の枠を固定するクリップは、切り抜く範囲だけを変える。
  if (crop.keepDest) return crop;
  return cropDestFromRect(sequence, clip, selectionRect(source, crop), crop);
}

/** 画面上の矩形を、そこへ切り抜きを置く値（dx/dy/dw/dh）に直す。cropDestRect の逆。 */
export function cropDestFromRect(sequence: Sequence, clip: Clip, rect: Rect, crop: Crop): Crop {
  const { width: W, height: H } = sequence;
  const scale = clip.scale || 1;
  const dw = rect.w / (W * scale);
  const dh = rect.h / (H * scale);
  return {
    ...crop,
    dw,
    dh,
    dx: (rect.x + rect.w / 2) / W - clip.x - dw / 2,
    dy: (rect.y + rect.h / 2) / H - clip.y - dh / 2,
  };
}

/**
 * クロップを入れた直後の値。
 * 「全体を選んだ状態」から始めれば、入れた瞬間に見た目が変わらず、
 * そこから範囲をなぞるだけで済む。
 */
export function defaultCrop(sequence: Sequence, clip: Clip, media: { width: number; height: number }): Crop {
  // 入れ直したときは、ふつうの切り抜きとして始める（帯の枠を固定したままだと、全体を選んだ絵が帯の形に伸びる）。
  const fresh = { ...clip, crop: { ...clip.crop, keepDest: false } };
  return cropDestForSelection(sequence, fresh, cropSourceRect(sequence, fresh, media), {
    ...fresh.crop,
    enabled: true,
    sx: 0,
    sy: 0,
    sw: 1,
    sh: 1,
  });
}

/** 範囲指定モードの重ね描き。外側を暗くして、選んでいる範囲と角のつまみを出す。 */
function drawCropOverlay(ctx: CanvasRenderingContext2D, sequence: Sequence, source: Rect, selection: Rect) {
  const { width: W, height: H } = sequence;
  ctx.save();
  ctx.filter = 'none';
  ctx.globalAlpha = 1;

  // 選択範囲の外だけを暗くする（穴あきの塗り）。
  ctx.beginPath();
  ctx.rect(0, 0, W, H);
  ctx.rect(selection.x, selection.y, selection.w, selection.h);
  ctx.fillStyle = 'rgba(10, 11, 13, 0.62)';
  ctx.fill('evenodd');

  // 元の絵が置かれている範囲（＝ここまで選べる）を薄く示す。
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
  ctx.lineWidth = Math.max(1, W / 900);
  ctx.setLineDash([W / 120, W / 120]);
  ctx.strokeRect(source.x, source.y, source.w, source.h);
  ctx.setLineDash([]);

  ctx.strokeStyle = '#e0b184';
  ctx.lineWidth = Math.max(2, W / 400);
  ctx.strokeRect(selection.x, selection.y, selection.w, selection.h);

  // 三分割の目安。
  ctx.strokeStyle = 'rgba(224, 177, 132, 0.35)';
  ctx.lineWidth = Math.max(1, W / 900);
  ctx.beginPath();
  for (let i = 1; i <= 2; i += 1) {
    ctx.moveTo(selection.x + (selection.w * i) / 3, selection.y);
    ctx.lineTo(selection.x + (selection.w * i) / 3, selection.y + selection.h);
    ctx.moveTo(selection.x, selection.y + (selection.h * i) / 3);
    ctx.lineTo(selection.x + selection.w, selection.y + (selection.h * i) / 3);
  }
  ctx.stroke();

  drawHandles(ctx, sequence, selection, '#e0b184');
  ctx.restore();
}

/** 枠のつまみ。角は四角、辺は細長くして「どちらに伸びるか」が分かるようにする。 */
function drawHandles(
  ctx: CanvasRenderingContext2D,
  sequence: Sequence,
  rect: Rect,
  color: string,
  handles: readonly CropHandle[] = CROP_HANDLES,
) {
  // 当たり判定と同じ縮み方をさせる。見えている大きさと掴める大きさがずれると迷う。
  const s = handleSizeFor(sequence.width, rect) * 0.6;
  const thin = s * 0.36;
  ctx.save();
  ctx.fillStyle = color;
  for (const handle of handles) {
    const { x, y } = handlePoint(rect, handle);
    const corner = (handle.includes('n') || handle.includes('s')) && (handle.includes('e') || handle.includes('w'));
    // 辺のつまみは、その辺に沿って伸ばす。
    const w = corner ? s : handle === 'n' || handle === 's' ? s * 1.5 : thin;
    const h = corner ? s : handle === 'e' || handle === 'w' ? s * 1.5 : thin;
    ctx.fillRect(x - w / 2, y - h / 2, w, h);
  }
  ctx.restore();
}

/**
 * 1 フレーム描画する。返り値は当たり判定用の矩形（シーケンス座標）。
 * テキストは clip.id、クロップ枠は `crop:<clip.id>` をキーにしている。
 * 範囲指定モード中は `cropsrc:<id>` `cropsel:<id>` `crophandle:<id>:<角>` も入る。
 */
export function renderFrame(
  ctx: CanvasRenderingContext2D,
  sequence: Sequence,
  time: number,
  sources: RenderSources,
  options: RenderOptions,
): Map<string, Rect> {
  const pixelScale = ctx.canvas.width / sequence.width;
  ctx.setTransform(pixelScale, 0, 0, pixelScale, 0, 0);
  ctx.filter = 'none';
  ctx.globalAlpha = 1;
  ctx.fillStyle = sequence.background;
  ctx.fillRect(0, 0, sequence.width, sequence.height);

  const dc: DrawContext = { sequence, sources, pixelScale, cropTarget: options.cropTarget, upscale: options.upscale };
  const bounds = new Map<string, Rect>();
  const selected = options.selectedIds ?? [];

  for (const track of sequence.tracks) {
    if (track.kind !== 'video' || track.hidden) continue;
    renderVideoTrack(ctx, dc, track, time);
  }

  for (const track of sequence.tracks) {
    if (track.kind !== 'text' || track.hidden) continue;
    for (const clip of sequence.clips) {
      if (clip.trackId !== track.id) continue;
      if (time < clip.start || time >= clipEnd(clip)) continue;
      drawTextClip(ctx, sequence, clip, time, bounds, sources, options.settleStart);
    }
  }

  // 範囲指定モード中は、その 1 クリップだけに集中させる（他の枠は出さない）。
  const cropClip = options.cropTarget ? sequence.clips.find((c) => c.id === options.cropTarget) : null;
  if (cropClip && time >= cropClip.start && time < clipEnd(cropClip)) {
    const size = sources.sizeFor(cropClip);
    if (size) {
      const source = cropSourceRect(sequence, cropClip, size);
      const selection = selectionRect(source, cropClip.crop);
      drawCropOverlay(ctx, sequence, source, selection);
      bounds.set(`cropsrc:${cropClip.id}`, source);
      bounds.set(`cropsel:${cropClip.id}`, selection);
      for (const handle of CROP_HANDLES) {
        bounds.set(`crophandle:${cropClip.id}:${handle}`, handleRect(sequence.width, selection, handle));
      }
    }
    if (options.guides) drawGuides(ctx, sequence);
    return bounds;
  }

  // 選択中クリップの枠（クロップ中は切り抜きの配置枠を出す）
  for (const id of selected) {
    const clip = sequence.clips.find((c) => c.id === id);
    if (!clip) continue;
    if (time < clip.start || time >= clipEnd(clip)) continue;
    if (clip.crop.enabled && clip.kind !== 'text') {
      // 切り抜いた絵を置く枠。ここは動かすだけでなく、つまみで大きさも変えられる。
      const rect = cropDestRect(sequence, clip);
      bounds.set(`crop:${clip.id}`, rect);
      outline(ctx, sequence, rect, '#e0b184');
      drawHandles(ctx, sequence, rect, 'rgba(224, 177, 132, 0.85)', CROP_CORNERS);
      for (const handle of CROP_CORNERS) {
        bounds.set(`crophandle:${clip.id}:${handle}`, handleRect(sequence.width, rect, handle));
      }
    } else {
      const rect = bounds.get(clip.id);
      if (clip.kind === 'text') drawPath(ctx, sequence, clip);
      if (rect) outline(ctx, sequence, rect, '#cfe0cb');
    }
  }

  if (options.guides) drawGuides(ctx, sequence);
  return bounds;
}

export { sourceTimeAt };
