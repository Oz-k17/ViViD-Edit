import { fitBox } from '../../model/fit';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { pinchScale } from '../../model/pinch';
import { exporter } from '../../engine/exporter';
import { formatTime } from '../../engine/media';
import { player } from '../../engine/player';
import {
  CROP_CORNERS,
  CROP_HANDLES,
  drawCropRect,
  ensureMinimum,
  largestRectForRatio,
  moveCropRect,
  resizeCropRect,
  selectionFromRect,
  selectionRect,
  snapCropRect,
  type CropHandle,
} from '../../engine/crop';
import { mediaRegistry } from '../../engine/media';
import { cropDestForSelection, cropDestFromRect, cropDestRect, keptDestRatio, renderFrame, type Rect } from '../../engine/renderer';
import { clipAtTime, clipsOnTrack, sequenceDuration, splitAt } from '../../model/ops';
import { flattenNests } from '../../model/nest';
import { setValue, valueAt } from '../../model/keyframes';
import { KeyButton, keyGap, keyMoment } from './ClipTransform';
import { clipEnd, type Clip, type Sequence } from '../../model/types';
import { useApp, useShortcutHint } from '../../store/app';
import { useEditor } from '../../store/editor';
import { Icon } from '../Icon';

/**
 * プレビューを描く解像度。実解像度のまま描くと重いので落とす。
 * 素材が重くて再生がカクつくときは、設定でさらに下げられる（書き出しには影響しない）。
 */
function previewSize(sequence: Sequence, longEdge: number) {
  const scale = Math.min(1, longEdge / Math.max(sequence.width, sequence.height));
  return { width: Math.round(sequence.width * scale), height: Math.round(sequence.height * scale) };
}

export function usePlayerTime(): number {
  return useSyncExternalStore(player.subscribeTime, player.getTime, player.getTime);
}

export function usePlayerPlaying(): boolean {
  return useSyncExternalStore(player.subscribeState, player.getPlaying, player.getPlaying);
}

/**
 * 範囲指定モードの操作。すべて画面上の矩形（シーケンス座標）で計算する。
 * origin は掴んだ瞬間の枠、anchor は引き始めた点。
 */
type CropDrag =
  | { mode: 'draw'; anchor: { x: number; y: number }; started: boolean }
  | { mode: 'move'; grabX: number; grabY: number; origin: Rect }
  | { mode: 'resize'; handle: CropHandle; origin: Rect };

type Drag =
  | { kind: 'none' }
  /** at は、キーを打つ時刻（クリップの頭からの秒）。掴んだ瞬間に決める。 */
  | { kind: 'move'; id: string; startX: number; startY: number; originX: number; originY: number; at: number; moved?: boolean }
  /** 完了後の「切り抜きを置く枠」。動かすのと、四隅で大きさを変えるのと。 */
  | { kind: 'cropDest'; id: string; handle: CropHandle | null; startX: number; startY: number; origin: Rect }
  | { kind: 'cropSelect'; id: string; source: Rect; drag: CropDrag }
  /** 指 2 本でつまんで、大きさを変える（iPad。パソコンのホイールと同じ）。位置は、つまみ始めた時のまま。 */
  | { kind: 'pinch'; id: string; startDist: number; originScale: number; originX: number; originY: number; at: number };


/** 端や中心へ吸着させる距離（画角の幅に対する割合）。 */
const SNAP_RATIO = 0.012;



export function PreviewStage() {
  const { sequence, selection, setSelection, toggleSelection, apply, cropTarget, setCropTarget, cropRatio, setCropRatio } = useEditor();
  /**
   * 範囲指定中の手の役割。
   * 'size' … いままでどおり。つまみで大きさ、内側で位置、外側で引き直し
   * 'move' … **どこを押しても大きさを変えずに場所だけずらす**。
   * 大きさが決まったあとは、位置だけ直したいことのほうが多い。そのとき
   * つまみを避けて内側を狙う必要があると、枠が小さいほど当てにくくなる。
   */
  const [cropHand, setCropHand] = useState<'size' | 'move'>('size');
  const { settings } = useApp();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // 絵を置く枠の大きさ。周りのパネル（素材・インスペクタ・タイムライン）の幅や高さを変えたら、絵もそれに合わせて大小する。
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageBox, setStageBox] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setStageBox((prev) => (prev && Math.abs(prev.width - width) < 0.5 && Math.abs(prev.height - height) < 0.5 ? prev : { width, height }));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const boundsRef = useRef<Map<string, Rect>>(new Map());
  const dragRef = useRef<Drag>({ kind: 'none' });
  /** 画面に触れている指（画面の座標）。2 本になったらピンチにする。 */
  const touchesRef = useRef(new Map<number, { x: number; y: number }>());
  const fingerGap = () => {
    const [a, b] = [...touchesRef.current.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  const [guides, setGuides] = useState(true);

  // 描画ループから最新値を読むための箱（RAF ごとに購読し直したくない）
  // 再生と描画は、まとめたクリップを展開した並びで行う（中身はふつうのクリップとして映る）。
  const flat = useMemo(() => flattenNests(sequence), [sequence]);
  const latest = useRef({ sequence: flat, selection, guides, cropTarget });
  latest.current = { sequence: flat, selection, guides, cropTarget };

  const size = useMemo(
    () => previewSize(sequence, settings.previewQuality),
    [sequence.width, sequence.height, settings.previewQuality],
  );
  /** 枠に縦横比を保って収まる大きさ（CSS の px）。枠を測る前は null（CSS の aspect-ratio に任せる）。 */
  const fitted = useMemo(() => {
    if (!stageBox) return null;
    const box = fitBox(stageBox.width, stageBox.height, sequence.width / sequence.height);
    return box.width > 0 ? box : null;
  }, [stageBox, sequence.width, sequence.height]);

  useEffect(() => {
    player.update(flat);
  }, [flat]);

  useEffect(() => {
    const sources = player.renderSources();
    // getContext は毎フレーム呼ばず一度だけ取る。
    let ctx: CanvasRenderingContext2D | null = null;
    let ctxOwner: HTMLCanvasElement | null = null;

    // 停止中は、入力が変わったときだけ描く（何も変わらないのに毎フレーム全部を描き直さない）。
    // 入力 = 時刻・シーケンス・選択・ガイド・切り抜き指定・キャンバスの大きさ。
    // 加えて、時刻が同じでも絵が変わる出来事（動画のシーク完了・読み込み、画像・フォントの読み込み、
    // 素材の増減）は dirty で知らせる。取りこぼしても困らないよう、一定間隔でも描く。
    let dirty = true;
    let drawnAt = 0;
    /** 直前の画面を残し始めた時刻（0 なら残していない）と、1 度でも描いたか。 */
    let heldSince = 0;
    let drawnOnce = false;
    /** 動画の絵を待ち始めた時刻（0 なら待っていない）。少し続いたら「読み込み中」を出す。 */
    let waitingSince = 0;
    let last = { time: -1, seq: null as unknown, sel: null as unknown, g: null as unknown, crop: null as unknown, w: 0, h: 0 };
    const markDirty = () => {
      dirty = true;
    };
    // media イベントは要素の外へ伝わらないが、捕捉（capture）なら document で拾える。
    const events = ['seeked', 'loadeddata', 'canplay', 'loadedmetadata', 'load'];
    for (const name of events) document.addEventListener(name, markDirty, true);
    document.fonts?.addEventListener?.('loadingdone', markDirty);
    const unsubscribeAssets = mediaRegistry.subscribe(markDirty);
    const IDLE_REDRAW_MS = 400;
    /** 映すべき絵が届くまで、直前の画面を残しておく最長の時間。過ぎたら、届いていなくても描く。 */
    const HOLD_PENDING_MS = 3000;
    /** これより長く絵を待っていたら「読み込み中」を出す。 */
    const WAITING_BADGE_MS = 400;

    player.start((time) => {
      const canvas = canvasRef.current;
      // 遠くへ飛んだあとなど、動画の絵が届くのを待っているあいだは「読み込み中」を出す
      //（絵が止まって見えても、固まったのではないと分かるように）。一瞬の待ちでは出さない。
      const waiting = !exporter.active && player.isWaiting();
      const at = performance.now();
      if (!waiting) waitingSince = 0;
      else if (waitingSince === 0) waitingSince = at;
      canvas?.parentElement?.classList.toggle('waiting', waiting && at - waitingSince > WAITING_BADGE_MS);
      if (canvas && canvas !== ctxOwner) {
        ctx = canvas.getContext('2d', { alpha: false });
        ctxOwner = canvas;
        dirty = true;
      }
      const { sequence: seq, selection: sel, guides: g, cropTarget: crop } = latest.current;
      // 書き出し中はプレビューを描かない。モーダルの裏に隠れて見えないうえ、
      // 描画に処理時間を取られると書き出しそのものが遅く・不安定になる。
      if (exporter.active) {
        // 実時間収録で書き出す場合のみ、収録用キャンバスへ描く。
        if (exporter.ctx && exporter.sequence) {
          renderFrame(exporter.ctx, exporter.sequence, time, sources, { guides: false, selectedIds: [] });
        }
        dirty = true;
      } else if (ctx) {
        const now = performance.now();
        const w = canvas?.width ?? 0;
        const h = canvas?.height ?? 0;
        const changed =
          dirty ||
          player.playing ||
          time !== last.time ||
          seq !== last.seq ||
          sel !== last.sel ||
          g !== last.g ||
          crop !== last.crop ||
          w !== last.w ||
          h !== last.h ||
          now - drawnAt > IDLE_REDRAW_MS;
        if (!changed) return;
        // 遠くへ飛んだ直後など、映すべき動画の絵がまだ 1 枚も無いときは、直前の画面を残す（黒く塗りつぶさない）。
        // 編集や画面の大きさが変わったときは待たずに描く。待つのは最長 HOLD_PENDING_MS まで。
        const onlyTimeMoved = seq === last.seq && sel === last.sel && g === last.g && crop === last.crop && w === last.w && h === last.h;
        if (onlyTimeMoved && drawnOnce && player.framesPending()) {
          if (heldSince === 0) heldSince = now;
          if (now - heldSince < HOLD_PENDING_MS) {
            dirty = true;
            return;
          }
        }
        heldSince = 0;
        drawnOnce = true;
        dirty = false;
        drawnAt = now;
        last = { time, seq, sel, g, crop, w, h };
        boundsRef.current = renderFrame(ctx, seq, time, sources, { guides: g, selectedIds: sel, cropTarget: crop, settleStart: !player.playing });
      }
    });
    return () => {
      for (const name of events) document.removeEventListener(name, markDirty, true);
      document.fonts?.removeEventListener?.('loadingdone', markDirty);
      unsubscribeAssets();
      player.stop();
    };
  }, []);

  const toSequenceCoords = useCallback(
    (event: { clientX: number; clientY: number }) => {
      const canvas = canvasRef.current;
      if (!canvas) return { x: 0, y: 0 };
      const rect = canvas.getBoundingClientRect();
      return {
        x: ((event.clientX - rect.left) / rect.width) * sequence.width,
        y: ((event.clientY - rect.top) / rect.height) * sequence.height,
      };
    },
    [sequence.width, sequence.height],
  );

  const hit = (rect: Rect | undefined, point: { x: number; y: number }) =>
    !!rect && point.x >= rect.x && point.x <= rect.x + rect.w && point.y >= rect.y && point.y <= rect.y + rect.h;

  /** 範囲指定モード中の 1 本道。ここでは切り抜き範囲だけを触る。 */
  const beginCropSelect = (event: React.PointerEvent<HTMLCanvasElement>, point: { x: number; y: number }): boolean => {
    if (!cropTarget) return false;
    const clip = sequence.clips.find((c) => c.id === cropTarget);
    const source = boundsRef.current.get(`cropsrc:${cropTarget}`);
    if (!clip || !source || source.w <= 0 || source.h <= 0) return false;
    const rect = selectionRect(source, clip.crop);

    // 「場所だけ」では、つまみの上でも枠の外でも、掴んだ位置ごと引きずる。
    if (cropHand === 'move') {
      dragRef.current = {
        kind: 'cropSelect',
        id: cropTarget,
        source,
        drag: { mode: 'move', grabX: point.x, grabY: point.y, origin: rect },
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      return true;
    }

    let drag: CropDrag | null = null;
    for (const handle of CROP_HANDLES) {
      if (hit(boundsRef.current.get(`crophandle:${cropTarget}:${handle}`), point)) {
        drag = { mode: 'resize', handle, origin: rect };
        break;
      }
    }
    // 全体が選ばれている間は「動かす」余地が無いので、内側を押しても引き直しにする。
    const wholeFrame = clip.crop.sw >= 0.995 && clip.crop.sh >= 0.995;
    if (!drag && !wholeFrame && hit(boundsRef.current.get(`cropsel:${cropTarget}`), point)) {
      drag = { mode: 'move', grabX: point.x, grabY: point.y, origin: rect };
    }
    // 枠の外を押したら、そこを起点に新しい範囲を引き直す。
    // ただし書き換えるのは実際に引き始めてから。ただ触れただけで
    // それまで選んでいた範囲が消えると、取り返しがつかない。
    if (!drag) drag = { mode: 'draw', anchor: point, started: false };

    dragRef.current = { kind: 'cropSelect', id: cropTarget, source, drag };
    event.currentTarget.setPointerCapture(event.pointerId);
    return true;
  };

  // 3 分割の帯のように出力の枠が決まっているクリップは、枠と同じ形でしか選べない（違う形だと絵が伸びる）。
  const cropClip = cropTarget ? sequence.clips.find((c) => c.id === cropTarget) : undefined;
  const keptRatio = cropClip ? keptDestRatio(sequence, cropClip) : null;
  const activeRatio = keptRatio ?? cropRatio;

  const gap = keyGap(sequence);
  /** 掴んだ時刻。キーの付いたテロップなら、再生を止めてその時刻に打つ。 */
  const grabTime = (clip: Clip) => (clip.keys ? keyMoment(clip, sequence) : 0);
  /** これより小さい動きは「押しただけ」とみなす。 */
  const DRAG_SLOP = sequence.width / 200;

  /** 引き始めたと認めるまでの距離（これ未満は「押しただけ」とみなす）。 */
  const DRAW_THRESHOLD = sequence.width / 90;

  /** 画面上の矩形をそのまま「切り抜く範囲」として書き込む。 */
  const setSelectionRect = (id: string, source: Rect, rect: Rect) => {
    apply(
      (seq) => ({
        ...seq,
        clips: seq.clips.map((c) =>
          c.id === id
            ? { ...c, crop: cropDestForSelection(seq, c, source, { ...c.crop, ...selectionFromRect(source, rect) }) }
            : c,
        ),
      }),
      `cropSelect:${id}`,
    );
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType === 'touch') {
      touchesRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touchesRef.current.size >= 2) {
        // 2 本目の指: 動かしていたクリップ（無ければ選んでいるクリップ）を、つまんで大きさを変える。範囲指定中は使わない。
        const drag = dragRef.current;
        const id = drag.kind === 'move' ? drag.id : selection[0];
        const clip = id && !cropTarget ? sequence.clips.find((c) => c.id === id) : undefined;
        const gap = fingerGap();
        if (clip && touchesRef.current.size === 2 && gap > 0) {
          // 1 本目の指でずれた分は戻す（つまむつもりで動かしたのではないので）。
          const at = drag.kind === 'move' ? drag.at : grabTime(clip);
          const [x, y] = valueAt(clip, 'position', at);
          const originX = drag.kind === 'move' ? drag.originX : x;
          const originY = drag.kind === 'move' ? drag.originY : y;
          const shifted = drag.kind === 'move' && drag.moved;
          dragRef.current = { kind: 'pinch', id: clip.id, startDist: gap, originScale: valueAt(clip, 'scale', at)[0], originX, originY, at };
          event.currentTarget.setPointerCapture(event.pointerId);
          if (shifted) {
            apply(
              (seq) => ({ ...seq, clips: seq.clips.map((c) => (c.id === clip.id ? setValue(c, 'position', at, [originX, originY], gap) : c)) }),
              `scale:${clip.id}`,
            );
          }
        }
        return;
      }
    }
    const point = toSequenceCoords(event);
    const time = player.time;

    if (beginCropSelect(event, point)) return;

    // Shift+クリック: テロップ（無ければ、いちばん上の映像）を選び足す。もう 1 度で外す。タイムラインと同じ。
    if (event.shiftKey) {
      const shown = sequence.clips.filter((c) => time >= c.start && time < clipEnd(c));
      const text = shown.filter((c) => c.kind === 'text' && hit(boundsRef.current.get(c.id), point)).at(-1);
      const tracks = sequence.tracks.filter((t) => t.kind === 'video' && !t.hidden);
      // 文字を選んでいる途中に、外して後ろの映像まで選ばないようにする。
      const picking = selection.some((id) => sequence.clips.find((c) => c.id === id)?.kind === 'text');
      const video = picking ? undefined : tracks.map((t) => clipAtTime(sequence, t.id, time)).filter((c) => !!c).at(-1);
      const target = text ?? video;
      if (target) toggleSelection(target.id, true);
      return;
    }

    // 選択中クリップのクロップ枠を最優先で掴む（つまみ → 枠の中、の順）
    for (const id of selection) {
      const clip = sequence.clips.find((c) => c.id === id);
      if (!clip?.crop.enabled) continue;
      const origin = cropDestRect(sequence, clip);
      const handle = CROP_CORNERS.find((h) => hit(boundsRef.current.get(`crophandle:${id}:${h}`), point));
      if (handle || hit(boundsRef.current.get(`crop:${id}`), point)) {
        dragRef.current = { kind: 'cropDest', id, handle: handle ?? null, startX: point.x, startY: point.y, origin };
        event.currentTarget.setPointerCapture(event.pointerId);
        return;
      }
    }

    // テキストは上に描かれているものから
    const textClips = sequence.clips.filter(
      (c) => c.kind === 'text' && time >= c.start && time < clipEnd(c),
    );
    for (let i = textClips.length - 1; i >= 0; i -= 1) {
      const clip = textClips[i];
      if (hit(boundsRef.current.get(clip.id), point)) {
        setSelection([clip.id]);
        const at = grabTime(clip);
        const [originX, originY] = valueAt(clip, 'position', at);
        dragRef.current = { kind: 'move', id: clip.id, startX: point.x, startY: point.y, originX, originY, at };
        event.currentTarget.setPointerCapture(event.pointerId);
        return;
      }
    }

    // それ以外は一番上の映像トラックのクリップを動かす
    const videoTracks = sequence.tracks.filter((t) => t.kind === 'video' && !t.hidden);
    for (let i = videoTracks.length - 1; i >= 0; i -= 1) {
      const clip = clipAtTime(sequence, videoTracks[i].id, time);
      if (!clip) continue;
      setSelection([clip.id]);
      dragRef.current = { kind: 'move', id: clip.id, startX: point.x, startY: point.y, originX: clip.x, originY: clip.y, at: 0 };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType === 'touch' && touchesRef.current.has(event.pointerId)) {
      touchesRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }
    const drag = dragRef.current;
    if (drag.kind === 'none') return;
    if (drag.kind === 'pinch') {
      if (touchesRef.current.size < 2) return;
      const scale = pinchScale(drag.originScale, drag.startDist, fingerGap());
      apply(
        (seq) => ({
          ...seq,
          clips: seq.clips.map((c) => (c.id === drag.id ? setValue(c, 'scale', drag.at, [scale], gap) : c)),
        }),
        `scale:${drag.id}`,
      );
      return;
    }
    const point = toSequenceCoords(event);

    if (drag.kind === 'cropSelect') {
      const { source, drag: d } = drag;
      const snap = sequence.width * SNAP_RATIO;
      let rect: Rect;
      if (d.mode === 'draw') {
        if (!d.started) {
          if (Math.hypot(point.x - d.anchor.x, point.y - d.anchor.y) < DRAW_THRESHOLD) return;
          d.started = true;
        }
        rect = drawCropRect(d.anchor, point, source, activeRatio);
      }
      else if (d.mode === 'move') rect = moveCropRect(d.origin, point.x - d.grabX, point.y - d.grabY, source);
      else rect = resizeCropRect(d.origin, d.handle, point, source, activeRatio);
      // 比率を固定しているあいだは、吸着させると形が崩れるので大きさを変える操作では吸わせない。
      if (activeRatio === null || d.mode === 'move') rect = snapCropRect(rect, source, snap);
      setSelectionRect(drag.id, source, rect);
      return;
    }

    if (drag.kind === 'cropDest') {
      // 切り抜いた絵は伸ばしたくないので、四隅は元の縦横比を保ったまま動かす。
      const ratio = drag.origin.h > 0 ? drag.origin.w / drag.origin.h : null;
      const frame = { x: 0, y: 0, w: sequence.width, h: sequence.height };
      const rect = drag.handle
        ? resizeCropRect(drag.origin, drag.handle, point, frame, ratio)
        : {
            ...drag.origin,
            x: drag.origin.x + (point.x - drag.startX),
            y: drag.origin.y + (point.y - drag.startY),
          };
      const snapped = snapCropRect(rect, frame, sequence.width * SNAP_RATIO);
      // 吸着で比率が崩れないよう、大きさは動かさず位置だけを採る。
      const placed = drag.handle ? rect : { ...rect, x: snapped.x, y: snapped.y };
      apply(
        (seq) => ({
          ...seq,
          clips: seq.clips.map((c) => (c.id === drag.id ? { ...c, crop: cropDestFromRect(seq, c, placed, c.crop) } : c)),
        }),
        `cropDest:${drag.id}`,
      );
      return;
    }

    // 選ぶつもりで押しただけのぶれで、キーが打たれないように。
    if (!drag.moved && Math.hypot(point.x - drag.startX, point.y - drag.startY) < DRAG_SLOP) return;
    drag.moved = true;
    const dx = (point.x - drag.startX) / sequence.width;
    const dy = (point.y - drag.startY) / sequence.height;

    apply(
      (seq) => ({
        ...seq,
        clips: seq.clips.map((c) => (c.id === drag.id ? setValue(c, 'position', drag.at, [drag.originX + dx, drag.originY + dy], gap) : c)),
      }),
      `${drag.kind}:${drag.id}`,
    );
  };

  const endDrag = (event: React.PointerEvent<HTMLCanvasElement>) => {
    touchesRef.current.delete(event.pointerId);
    const drag = dragRef.current;
    if (drag.kind !== 'none' && event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    // 指を離した時点で潰れていたら、選び直しやすい大きさへ戻す。
    if (drag.kind === 'cropSelect' && !(drag.drag.mode === 'draw' && !drag.drag.started)) {
      const clip = sequence.clips.find((c) => c.id === drag.id);
      if (clip) {
        const rect = ensureMinimum(selectionRect(drag.source, clip.crop), drag.source, activeRatio);
        setSelectionRect(drag.id, drag.source, rect);
      }
    }
    dragRef.current = { kind: 'none' };
  };

  // 範囲指定に入り直したら「大きさ」から始める。
  // 「場所だけ」のまま次のクリップへ移ると、枠を引き直せなくなって手が詰まる。
  useEffect(() => setCropHand('size'), [cropTarget]);

  /** 大きさを変えずに、切り抜く場所だけずらす。 */
  const nudgeCrop = (dx: number, dy: number) => {
    if (!cropTarget) return;
    const source = boundsRef.current.get(`cropsrc:${cropTarget}`);
    const clip = sequence.clips.find((c) => c.id === cropTarget);
    if (!source || !clip) return;
    setSelectionRect(cropTarget, source, moveCropRect(selectionRect(source, clip.crop), dx, dy, source));
  };
  // キーの受け口は貼り替えずに使い回すので、最新の手続きを置いておく。
  const nudgeRef = useRef(nudgeCrop);
  nudgeRef.current = nudgeCrop;

  // 範囲指定中は Esc / Enter で抜け、矢印で 1 ドットずつ場所を直せるようにする。
  useEffect(() => {
    if (!cropTarget) return;
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const onKey = (event: KeyboardEvent) => {
      const arrow = arrows[event.key];
      if (event.key !== 'Escape' && event.key !== 'Enter' && !arrow) return;
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      event.preventDefault();
      if (arrow) {
        // 押しっぱなしで動かすには 1 ドットでは遅い。Shift で 10 ドット。
        const step = event.shiftKey ? 10 : 1;
        nudgeRef.current(arrow[0] * step, arrow[1] * step);
        return;
      }
      setCropTarget(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cropTarget, setCropTarget]);

  /** 選んだ範囲を画角いっぱいに広げる（切り抜いて寄る、いわゆるクロップズーム）。 */
  const fillFrame = () => {
    if (!cropTarget) return;
    apply(
      (seq) => ({
        ...seq,
        clips: seq.clips.map((c) => {
          if (c.id !== cropTarget) return c;
          const rect = cropDestRect(seq, c);
          if (rect.w <= 0 || rect.h <= 0) return c;
          // 縦横比は保ったまま、画角を覆う倍率まで拡大して中央へ。
          const zoom = Math.max(seq.width / rect.w, seq.height / rect.h);
          const w = rect.w * zoom;
          const h = rect.h * zoom;
          const placed = { x: (seq.width - w) / 2, y: (seq.height - h) / 2, w, h };
          return { ...c, crop: cropDestFromRect(seq, c, placed, c.crop) };
        }),
      }),
      `cropFill:${cropTarget}`,
    );
  };

  const resetCrop = () => {
    if (!cropTarget) return;
    const source = boundsRef.current.get(`cropsrc:${cropTarget}`);
    if (!source) return;
    setCropRatio(null);
    // 枠の形が決まっているときは、その形で取れるいちばん大きい範囲へ。
    setSelectionRect(cropTarget, source, keptRatio !== null ? largestRectForRatio(source, keptRatio) : source);
  };

  /** 比率を選び直したら、いまの枠に収まる最大の大きさで作り直して見せる。 */
  const chooseRatio = (ratio: number | null) => {
    setCropRatio(ratio);
    const source = cropTarget ? boundsRef.current.get(`cropsrc:${cropTarget}`) : null;
    const clip = cropTarget ? sequence.clips.find((c) => c.id === cropTarget) : null;
    if (!source || !clip || ratio === null) return;
    const current = selectionRect(source, clip.crop);
    const centered = largestRectForRatio(source, ratio);
    // いまの枠と同じくらいの大きさを保ちたいので、面積は current 寄りにする。
    const scale = Math.min(1, Math.max(current.w / centered.w, current.h / centered.h));
    const w = centered.w * scale;
    const h = centered.h * scale;
    const cx = current.x + current.w / 2;
    const cy = current.y + current.h / 2;
    const rect = moveCropRect({ x: cx - w / 2, y: cy - h / 2, w, h }, 0, 0, source);
    setSelectionRect(clip.id, source, rect);
  };

  const sameRatio = (a: number | null, b: number | null) =>
    a === null || b === null ? a === b : Math.abs(a - b) < 0.001;

  // 画角がプリセットと同じ比率のときは 1 つにまとめる（同じものが 2 つ光ると迷う）。
  const ratioOptions = [
    { label: 'フリー', value: null },
    { label: '画角', value: sequence.width / sequence.height },
    { label: '1:1', value: 1 },
    { label: '4:5', value: 4 / 5 },
    { label: '9:16', value: 9 / 16 },
    { label: '16:9', value: 16 / 9 },
  ].filter((option, i, all) => all.findIndex((o) => sameRatio(o.value, option.value)) === i);

  const onWheel = (event: React.WheelEvent<HTMLCanvasElement>) => {
    // Ctrl/⌘+ホイールは画面の拡大率（engine/uiScale.ts）。選んだクリップの大きさは変えない。
    if (event.ctrlKey || event.metaKey) return;
    const id = selection[0];
    const clip = id ? sequence.clips.find((c) => c.id === id) : null;
    if (!clip) return;
    const at = grabTime(clip);
    const next = Math.max(0.1, Math.min(6, valueAt(clip, 'scale', at)[0] * (event.deltaY > 0 ? 0.96 : 1.04)));
    apply(
      (seq) => ({ ...seq, clips: seq.clips.map((c) => (c.id === clip.id ? setValue(c, 'scale', at, [next], gap) : c)) }),
      `scale:${clip.id}`,
    );
  };

  return (
    <div className="preview">
      <div ref={stageRef} className={`preview-stage${cropTarget ? ' cropping' : ''}`}>
        <canvas
          ref={canvasRef}
          width={size.width}
          height={size.height}
          style={fitted ? { width: fitted.width, height: fitted.height } : { aspectRatio: `${sequence.width} / ${sequence.height}` }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onWheel={onWheel}
        />
      </div>
      {cropTarget && (
        <div className="crop-hud">
          {keptRatio !== null ? (
            <div className="crop-hud-row">
              <span>元の絵の全体を出しています。使いたい所を囲んでください（枠の形は帯に合わせてあり、置き場所は変わりません）。</span>
            </div>
          ) : (
            <div className="crop-hud-row">
              <span className="crop-hud-label">比率</span>
              <div className="crop-hud-ratios">
                {ratioOptions.map((option) => (
                  <button
                    key={option.label}
                    type="button"
                    className={sameRatio(cropRatio, option.value) ? 'chip active' : 'chip'}
                    onClick={() => chooseRatio(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="crop-hud-row">
            <span className="crop-hud-label">手の役割</span>
            <div className="crop-hud-ratios">
              <button
                type="button"
                className={cropHand === 'size' ? 'chip active' : 'chip'}
                onClick={() => setCropHand('size')}
              >
                大きさ
              </button>
              <button
                type="button"
                className={cropHand === 'move' ? 'chip active' : 'chip'}
                onClick={() => setCropHand('move')}
              >
                場所だけ
              </button>
            </div>
          </div>
          <div className="crop-hud-row">
            <span>
              {cropHand === 'move'
                ? '大きさはそのままで、どこを掴んでも場所だけずれます。矢印キーで 1 ドット、Shift で 10 ドット（Enter で完了）。'
                : 'なぞって範囲を決めます。つまみで大きさ、内側をドラッグで位置。矢印キーでも場所を直せます（Enter で完了）。'}
            </span>
            <div className="crop-hud-actions">
              {keptRatio === null && (
                <button type="button" onClick={fillFrame}>
                  画角いっぱいに
                </button>
              )}
              <button type="button" onClick={resetCrop}>
                全体に戻す
              </button>
              <button type="button" className="primary" onClick={() => setCropTarget(null)}>
                完了
              </button>
            </div>
          </div>
        </div>
      )}
      <Transport guides={guides} onToggleGuides={() => setGuides((g) => !g)} />
    </div>
  );
}

function Transport({ guides, onToggleGuides }: { guides: boolean; onToggleGuides: () => void }) {
  const hint = useShortcutHint();
  const { sequence, apply, selection } = useEditor();
  const playing = usePlayerPlaying();
  // player.duration は描いたあとに入れ替わるので、ここで読むと 1 つ前の長さになる（置いた直後が 0:00 のままだった）。
  const duration = sequenceDuration(sequence);
  const frame = 1 / (sequence.fps || 30);
  const timeRef = useRef<HTMLSpanElement>(null);
  const scrubRef = useRef<HTMLInputElement>(null);

  // 時刻の表示は毎フレーム更新が要るが、React を通すと再描画のたびに
  // ツリー全体を作り直すことになるので、DOM を直接書き換える。
  useEffect(
    () =>
      player.subscribeFrame((t) => {
        if (timeRef.current) timeRef.current.textContent = formatTime(t, true, sequence.fps);
        const scrub = scrubRef.current;
        // つまみを掴んでいる間は上書きしない。
        if (scrub && document.activeElement !== scrub) {
          scrub.max = String(Math.max(0.01, player.duration));
          scrub.value = String(Math.min(t, player.duration));
        }
      }),
    [sequence.fps],
  );

  const boundaries = useMemo(() => {
    const points = new Set<number>([0]);
    for (const track of sequence.tracks) {
      for (const clip of clipsOnTrack(sequence, track.id)) {
        points.add(clip.start);
        points.add(clipEnd(clip));
      }
    }
    return [...points].sort((a, b) => a - b);
  }, [sequence]);

  const jump = (direction: -1 | 1) => {
    const now = player.time;
    if (direction < 0) {
      const previous = [...boundaries].reverse().find((b) => b < now - 0.05);
      player.seek(previous ?? 0);
    } else {
      const next = boundaries.find((b) => b > now + 0.05);
      player.seek(next ?? duration);
    }
  };

  return (
    <div className="transport">
      <div className="transport-scrub">
        <input
          ref={scrubRef}
          type="range"
          min={0}
          max={Math.max(0.01, duration)}
          step={0.01}
          defaultValue={0}
          onChange={(e) => player.seek(Number(e.target.value))}
          onPointerDown={() => player.setScrubbing(true)}
          onPointerUp={() => player.setScrubbing(false)}
          onPointerCancel={() => player.setScrubbing(false)}
          aria-label="再生位置"
        />
      </div>
      <div className="transport-row">
        <span className="timecode">
          <span ref={timeRef}>{formatTime(player.time, true, sequence.fps)}</span> <em>/ {formatTime(duration)}</em>
        </span>
        <div className="transport-buttons">
          <button type="button" title="前の継ぎ目へ" onClick={() => jump(-1)}>
            <Icon name="skip-back" label="前の継ぎ目へ" />
          </button>
          <button type="button" title={`1 フレーム戻る${hint('stepBack')}`} onClick={() => player.nudge(-frame)}>
            <Icon name="step-back" label="1 フレーム戻る" />
          </button>
          <button type="button" className="primary" title={`再生 / 一時停止${hint('playPause')}`} onClick={() => player.toggle()}>
            <Icon name={playing ? 'pause' : 'play'} size={20} label="再生 / 一時停止" />
          </button>
          <button type="button" title={`1 フレーム進む${hint('stepForward')}`} onClick={() => player.nudge(frame)}>
            <Icon name="step-forward" label="1 フレーム進む" />
          </button>
          <button type="button" title="次の継ぎ目へ" onClick={() => jump(1)}>
            <Icon name="skip-forward" label="次の継ぎ目へ" />
          </button>
        </div>
        <div className="transport-tools">
          <KeyButton className="icon-btn" />
          <button type="button" className="icon-btn" title={`再生ヘッドで分割${hint('split')}`} onClick={() => apply((seq) => splitAt(seq, player.time, selection))}>
            <Icon name="scissors" label="再生ヘッドで分割" />
          </button>
          <button type="button" className={`icon-btn${guides ? ' active' : ''}`} aria-pressed={guides} title="ガイド（SNS の UI に隠れる範囲）" onClick={onToggleGuides}>
            <Icon name="grid" label="ガイド（SNS の UI に隠れる範囲）" />
          </button>
          <LoopButton />
        </div>
      </div>
    </div>
  );
}

function LoopButton() {
  const [loop, setLoop] = useState(player.loop);
  return (
    <button
      type="button"
      className={`icon-btn${loop ? ' active' : ''}`}
      aria-pressed={loop}
      title="ループ再生"
      onClick={() => {
        player.setLoop(!loop);
        setLoop(!loop);
      }}
    >
      <Icon name="loop" label="ループ再生" />
    </button>
  );
}

export type { Clip };
