import { toLayout } from '../../engine/uiScale';
import { useEffect, useRef, useState } from 'react';
import { player } from '../../engine/player';
import { splitAt } from '../../model/ops';
import { deleteClips, type DeleteMode } from '../../model/rippleDelete';
import { useApp } from '../../store/app';
import { useEditor } from '../../store/editor';
import { EffectsPanel } from './EffectsPanel';
import { Inspector } from './Inspector';
import { KeyButton } from './ClipTransform';
import { MediaPanel } from './MediaPanel';
import { MultiTimeline } from './MultiTimeline';
import { PreviewStage } from './PreviewStage';
import { Icon } from '../Icon';
import { ChatEditDialog } from './ChatEditDialog';
import { SHOW_CAPTIONS_EVENT } from './AutoFinishDialog';
import { GettingStarted } from './GettingStarted';
import { toast } from '../Toast';
import { thumbStyle } from '../ui';

type Sheet = 'media' | 'effects' | 'edit' | 'timeline';

const SHEETS: { value: Sheet; label: string }[] = [
  { value: 'media', label: '素材' },
  { value: 'effects', label: 'エフェクト' },
  { value: 'edit', label: '編集' },
  { value: 'timeline', label: 'タイムライン' },
];

/**
 * スマホ向けの 1 カラムレイアウト。
 * 画面が狭いので、プレビューを常に上に置き、素材 / 編集 / タイムラインは下のシートで切り替える。
 * キーボードが使えない前提なので、分割・削除・テロップ追加はボタンで常に出しておく。
 */
export function MobileEditor({
  pps,
  setPps,
  onPickTransition,
  onAddText,
  onAutoFinish,
}: {
  pps: number;
  setPps: (value: number | ((prev: number) => number)) => void;
  onPickTransition: (clipId: string) => void;
  onAddText: () => void;
  onAutoFinish: () => void;
}) {
  const { apply, selection, sequence } = useEditor();
  const easy = useApp().settings.uiMode === 'easy';
  const [sheet, setSheet] = useState<Sheet>('timeline');
  const [chatOpen, setChatOpen] = useState(false);
  const [height, setHeight] = useState(() => Math.round(window.innerHeight * 0.36));
  const collapsedHeight = 42;
  const collapsed = height <= collapsedHeight + 2;

  const clamp = (value: number) =>
    Math.max(collapsedHeight, Math.min(Math.round(window.innerHeight * 0.72), value));

  // 「字幕を付ける」を押したら、字幕の欄のある「編集」のシートを開く（畳んであれば広げる）。
  useEffect(() => {
    const show = () => {
      setSheet('edit');
      setHeight((h) => Math.max(h, Math.round(window.innerHeight * 0.5)));
    };
    window.addEventListener(SHOW_CAPTIONS_EVENT, show);
    return () => window.removeEventListener(SHOW_CAPTIONS_EVENT, show);
  }, []);

  // 画面を回したときに、はみ出したままにならないようにする
  useEffect(() => {
    const onResize = () => setHeight((h) => clamp(h));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  /** つまみを上下にドラッグしてシートの高さを変える。動かさずに離したら開閉。 */
  const grip = useRef<{ startY: number; startH: number; moved: boolean } | null>(null);
  const onGripDown = (event: React.PointerEvent) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    grip.current = { startY: event.clientY, startH: height, moved: false };
  };
  const onGripMove = (event: React.PointerEvent) => {
    const state = grip.current;
    if (!state) return;
    const delta = toLayout(state.startY - event.clientY);
    if (Math.abs(delta) > 4) state.moved = true;
    setHeight(clamp(state.startH + delta));
  };
  const onGripUp = () => {
    const state = grip.current;
    grip.current = null;
    if (state && !state.moved) {
      setHeight(collapsed ? Math.round(window.innerHeight * 0.36) : collapsedHeight);
    }
  };

  // 押しても見た目の変化が小さい操作なので、効いたかどうかを短い知らせで返す。
  const split = () => {
    if (splitAt(sequence, player.time, selection) === sequence) {
      toast('ここでは分割できません（再生ヘッドをクリップの途中へ）');
      return;
    }
    apply((seq) => splitAt(seq, player.time, selection));
    toast('再生ヘッドの位置で分割しました');
  };
  const remove = (mode: DeleteMode) => {
    apply((seq) => deleteClips(seq, selection, mode));
    toast(mode !== 'keep' ? '削除して、後ろを詰めました' : '削除しました');
  };

  return (
    <div className="mobile">
      {chatOpen && <ChatEditDialog onClose={() => setChatOpen(false)} />}
      <div className="mobile-stage">
        <PreviewStage />
        {easy && <GettingStarted onPlaced={onAutoFinish} />}
      </div>

      <div className="mobile-actions">
        <button type="button" onClick={onAutoFinish} title="間を詰める・声の大きさ・見せ方・見出しを、まとめて 1 回で">
          おまかせ
        </button>
        <button type="button" onClick={onAddText}>
          <Icon name="plus" />テロップ
        </button>
        <KeyButton label="キー" />
        <button type="button" onClick={split}>
          <Icon name="scissors" />分割
        </button>
        <button type="button" onClick={() => setChatOpen(true)} title="言葉で編集を頼む">
          AI
        </button>
        <button
          type="button"
          className="danger"
          disabled={selection.length === 0}
          onClick={() => remove(easy ? 'easy' : 'keep')}
        >
          <Icon name="trash" />削除
        </button>
        {!easy && (
          <button
            type="button"
            disabled={selection.length === 0}
            onClick={() => remove('ripple')}
          >
            <Icon name="ripple-delete" />詰めて削除
          </button>
        )}
      </div>

      <div className="mobile-sheet" style={{ height }}>
        <div
          className="mobile-grip"
          role="separator"
          aria-label="シートの高さを変える"
          onPointerDown={onGripDown}
          onPointerMove={onGripMove}
          onPointerUp={onGripUp}
          onPointerCancel={onGripUp}
        >
          <span />
        </div>
        <div
          className="mobile-tabs"
          role="tablist"
          style={thumbStyle(
            SHEETS.findIndex((option) => option.value === sheet),
            SHEETS.length,
          )}
        >
          {SHEETS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="tab"
              aria-selected={sheet === option.value}
              className={sheet === option.value ? 'active' : ''}
              onClick={() => setSheet(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        {/* key で切り替えのたびに作り直し、中身が下からふわっと入る動きを毎回見せる */}
        <div key={sheet} className="mobile-sheet-body" hidden={collapsed}>
          {sheet === 'media' && <MediaPanel />}
          {sheet === 'effects' && <EffectsPanel />}
          {sheet === 'edit' && <Inspector />}
          {sheet === 'timeline' && (
            <MultiTimeline pps={pps} setPps={setPps} onPickTransition={onPickTransition} compact />
          )}
        </div>
      </div>
    </div>
  );
}
