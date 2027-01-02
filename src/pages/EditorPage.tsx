import { useEffect, useState } from 'react';
import { cssViewport } from '../engine/uiScale';
import { shownPanelSizes } from '../model/fit';
import { Inspector } from '../components/editor/Inspector';
import { ExportDialog } from '../components/editor/ExportDialog';
import { MediaPanel, importFiles, removeBuiltInSoundEffects } from '../components/editor/MediaPanel';
import { ScriptPanel } from '../components/editor/ScriptPanel';
import { GettingStarted } from '../components/editor/GettingStarted';
import { ChatEditDialog } from '../components/editor/ChatEditDialog';
import { AutoFinishDialog } from '../components/editor/AutoFinishDialog';
import { toast } from '../components/Toast';
import { MobileEditor } from '../components/editor/MobileEditor';
import { MultiTimeline } from '../components/editor/MultiTimeline';
import { useTimelineActions } from '../components/editor/timelineActions';
import { PreviewStage } from '../components/editor/PreviewStage';
import { TopBar } from '../components/editor/TopBar';
import { EffectsPanel } from '../components/editor/EffectsPanel';
import { TransitionPicker } from '../components/editor/TransitionPicker';
import { DockProvider, DockSlot, DockSplitter, useDockGrip } from '../components/editor/PanelDock';
import { player } from '../engine/player';
import { mediaRegistry } from '../engine/media';
import { ensureStrips } from '../engine/thumbstrip';
import { textClip } from '../model/factory';
import { splitAt, tracksOf } from '../model/ops';
import { deleteClips } from '../model/rippleDelete';
import { addTextClip } from '../model/textBulk';
import {
  PANEL_LIMITS,
  SHORTCUT_LABELS,
  shortcutFromEvent,
  shortcutLabel,
  useApp,
  useShortcutHint,
  type PanelId,
  type ShortcutAction,
} from '../store/app';
import { useEditor } from '../store/editor';
import { isProjectFile, useOpenProject } from '../store/openProject';
import { markEntered } from '../store/projects';
import { Icon } from '../components/Icon';
import { Hint } from '../components/Hint';
import { TimelineDemo } from '../components/demos';

/**
 * 編集画面の本体。パネルは置き場（左 / 右 / 下）の中身として描き、
 * どこに何があるかは設定側が持っている。
 */
function Workspace({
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
  const { apply, selection } = useEditor();
  const { settings, updatePanels } = useApp();
  const { panels } = settings;

  const renderPanel = (id: PanelId) => {
    if (id === 'media') return <MediaPanel />;
    if (id === 'script') return <ScriptPanel />;
    if (id === 'effects') return <EffectsPanel />;
    if (id === 'inspector') return <Inspector />;
    return (
      <TimelinePanel
        pps={pps}
        setPps={setPps}
        onPickTransition={onPickTransition}
        onAddText={onAddText}
        onAutoFinish={onAutoFinish}
        onSplit={() => apply((seq) => splitAt(seq, player.time, selection))}
      />
    );
  };

  const hasLeft = panels.slots.left.length > 0;
  const hasRight = panels.slots.right.length > 0;
  const hasBottom = panels.slots.bottom.length > 0;
  // 画面に出す幅・高さ。拡大率を上げても・窓を小さくしても、プレビューの場所が残るように上限を掛ける（保存した値は変えない）。
  const viewport = useCssViewport();
  const scale = settings.uiScale ?? 1;
  const shown = shownPanelSizes(panels, viewport, { left: hasLeft, right: hasRight, bottom: hasBottom }, PANEL_LIMITS, scale);
  // 境目を動かしたら、画面に出ている大きさから保存する値（拡大率 100% のときの値）へ戻して覚える。
  const saveSize = (patch: Partial<Record<'leftWidth' | 'rightWidth' | 'dockHeight', number>>) =>
    updatePanels(Object.fromEntries(Object.entries(patch).map(([key, v]) => [key, Math.round((v ?? 0) * scale)])));

  return (
    <>
      <main className="workspace">
        <DockSlot slot="left" render={renderPanel} style={{ width: shown.leftWidth }} />
        {hasLeft && (
          <DockSplitter
            axis="x"
            value={shown.leftWidth}
            onChange={(leftWidth) => saveSize({ leftWidth })}
            label="左パネルの幅"
          />
        )}
        <section className="stage">
          <PreviewStage />
          {settings.uiMode === 'easy' && <GettingStarted onPlaced={onAutoFinish} />}
        </section>
        {hasRight && (
          <DockSplitter
            axis="x"
            value={shown.rightWidth}
            sign={-1}
            onChange={(rightWidth) => saveSize({ rightWidth })}
            label="右パネルの幅"
          />
        )}
        <DockSlot slot="right" render={renderPanel} style={{ width: shown.rightWidth }} />
      </main>

      {hasBottom && (
        <DockSplitter
          axis="y"
          value={shown.dockHeight}
          sign={-1}
          onChange={(dockHeight) => saveSize({ dockHeight })}
          label="下段の高さ"
        />
      )}
      <DockSlot slot="bottom" render={renderPanel} style={{ height: shown.dockHeight }} />
    </>
  );
}

/** タイムラインだけはパネルの体裁を持っていないので、ここで見出しを付ける。 */
function TimelinePanel({
  pps,
  setPps,
  onPickTransition,
  onAddText,
  onSplit,
  onAutoFinish,
}: {
  pps: number;
  setPps: (value: number | ((prev: number) => number)) => void;
  onPickTransition: (clipId: string) => void;
  onAddText: () => void;
  onSplit: () => void;
  onAutoFinish: () => void;
}) {
  const grip = useDockGrip();
  const hint = useShortcutHint();
  const [chatOpen, setChatOpen] = useState(false);
  return (
    <section className={`panel timeline-panel${grip?.dragging ? ' dragging' : ''}`}>
      <header
        className={`panel-head${grip ? ' grabbable' : ''}${grip?.grouped ? ' in-group' : ''}`}
        onPointerDown={grip?.onPointerDown}
        title={grip ? 'ドラッグで移動（他のパネルの見出しへ重ねるとタブになります）' : undefined}
      >
        {/* 重ねてタブになっているときは、名前はタブ側に出ている。 */}
        {!grip?.grouped && <h2>タイムライン</h2>}
        {/* ボタンは右端にまとめる。見出しとの間の余白が、掴むための場所になる。 */}
        <div className="panel-head-tail">
          <div className="panel-actions">
            <button type="button" onClick={onAutoFinish} title="間を詰める・声の大きさ・見せ方・見出しを、まとめて 1 回で仕上げる">
              おまかせで仕上げる
            </button>
            <button type="button" onClick={() => setChatOpen(true)} title="「頭の 3 秒を切って」のように、言葉で編集を頼む（自分の Anthropic の API キーを使います）">
              AI に頼む
            </button>
            <button type="button" onClick={onAddText} title={`再生位置にテロップを追加${hint('addText')}`}>
              テロップを追加
            </button>
            <Hint
              title="分割"
              keys={hint('split').slice(1, -1)}
              desc="再生位置で、クリップを 2 つに切ります。選んでいるクリップがあれば、それだけを切ります。"
              demo={() => <TimelineDemo kind="split" />}
            >
              <button type="button" onClick={onSplit}>
                分割
              </button>
            </Hint>
          </div>
          {grip && !grip.grouped && (
            <button type="button" className="panel-close" aria-label="タイムラインを仕舞う" onClick={grip.hide}>
              <Icon name="xmark" size={15} />
            </button>
          )}
        </div>
      </header>
      <MultiTimeline pps={pps} setPps={setPps} onPickTransition={onPickTransition} />
      {chatOpen && <ChatEditDialog onClose={() => setChatOpen(false)} />}
    </section>
  );
}

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
}

export default function EditorPage() {
  const { sequence, apply, dispatch, selection, setSelection, setEditMode, insertMode, setInsertMode } = useEditor();
  const timeline = useTimelineActions();
  const { settings } = useApp();
  const mobile = settings.layout === 'mobile';
  const [pps, setPps] = useState(60);
  const [showExport, setShowExport] = useState(false);
  const [showFinish, setShowFinish] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [transitionFor, setTransitionFor] = useState<string | null>(null);
  const [dropping, setDropping] = useState(false);

  // 以前アプリが入れていた効果音を、1 度だけ片付ける（タイムラインで使っているものは残す）。
  const { rootSequence, nestPath } = useEditor();
  const openFinish = () => {
    if (nestPath.length > 0) {
      toast('まとめたクリップの中では使えません（「外へ戻る」で戻ってください）');
      return;
    }
    setShowFinish(true);
  };
  useEffect(() => {
    const used = new Set<string>();
    const walk = (clips: typeof rootSequence.clips) => {
      for (const c of clips) {
        if (c.mediaId) used.add(c.mediaId);
        if (c.nested) walk(c.nested.clips);
      }
    };
    walk(rootSequence.clips);
    void removeBuiltInSoundEffects(used);
    // 開いたときに 1 度だけ。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(markEntered, []);

  // 長い動画の下見の絵を、裏で作っておく（素材が増えたら、その分も）。
  useEffect(() => {
    ensureStrips();
    return mediaRegistry.subscribe(ensureStrips);
  }, []);

  const addText = () => {
    const track = tracksOf(sequence, 'text')[0];
    if (!track) return;
    const clip = textClip(track.id, player.time, 3);
    apply((seq) => addTextClip(seq, clip));
    setSelection([clip.id]);
  };

  useEffect(() => {
    const actions: Record<ShortcutAction, (event: KeyboardEvent) => void> = {
      playPause: () => player.toggle(),
      split: () => apply((seq) => splitAt(seq, player.time, selection)),
      addText,
      delete: () => apply((seq) => deleteClips(seq, selection, settings.uiMode === 'easy' ? 'easy' : 'keep')),
      rippleDelete: () => apply((seq) => deleteClips(seq, selection, 'ripple')),
      undo: () => dispatch({ type: 'undo' }),
      redo: () => dispatch({ type: 'redo' }),
      stepBack: (event) => player.nudge(event.shiftKey ? -1 : -1 / (sequence.fps || 30)),
      stepForward: (event) => player.nudge(event.shiftKey ? 1 : 1 / (sequence.fps || 30)),
      zoomIn: () => setPps((p) => Math.min(400, p * 1.4)),
      zoomOut: () => setPps((p) => Math.max(6, p / 1.4)),
      addEditAll: timeline.addEditAll,
      prevEdit: timeline.prevEdit,
      nextEdit: timeline.nextEdit,
      nudgeBack: (event) => timeline.nudge(-1, event.shiftKey ? 5 : 1),
      nudgeForward: (event) => timeline.nudge(1, event.shiftKey ? 5 : 1),
      modeNormal: () => setEditMode('normal'),
      modeRipple: () => setEditMode('ripple'),
      modeRoll: () => setEditMode('roll'),
      modeSlip: () => setEditMode('slip'),
      modeSlide: () => setEditMode('slide'),
      toggleInsert: () => setInsertMode(!insertMode),
      markIn: timeline.markIn,
      markOut: timeline.markOut,
      clearMarks: timeline.clearMarks,
      addMarker: timeline.addMarker,
      prevMarker: timeline.prevMarker,
      nextMarker: timeline.nextMarker,
      lift: timeline.lift,
      extract: timeline.extract,
      closeGap: timeline.closeGap,
      selectAll: timeline.selectAll,
      copy: timeline.copy,
      cut: timeline.cut,
      paste: timeline.paste,
      duplicate: timeline.duplicate,
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (isTyping(event.target)) return;
      const combo = shortcutFromEvent(event);
      const entries = Object.entries(settings.shortcuts) as [ShortcutAction, string][];

      let action = entries.find(([, value]) => value === combo)?.[0];
      // Shift は「1 秒送り」の修飾としても使うので、見つからなければ外して探し直す
      if (!action && combo.startsWith('shift+')) {
        const stripped = combo.slice('shift+'.length);
        const found = entries.find(([, value]) => value === stripped)?.[0];
        if (found === 'stepBack' || found === 'stepForward' || found === 'nudgeBack' || found === 'nudgeForward') action = found;
      }
      if (!action && event.code === 'Backspace') {
        action = entries.find(([, value]) => value === (event.shiftKey ? 'shift+Delete' : 'Delete'))?.[0];
      }
      if (!action) {
        if (event.code === 'Home') player.seek(0);
        else if (event.code === 'End') player.seek(player.duration);
        else return;
        event.preventDefault();
        return;
      }
      // 何も選んでいないときのコピー・切り取りは、ブラウザに任せる（画面の文字をコピーできるように）。
      if ((action === 'copy' || action === 'cut') && selection.length === 0) return;
      event.preventDefault();
      actions[action](event);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settings.shortcuts, settings.uiMode, selection, sequence, apply, dispatch, timeline, setEditMode, insertMode, setInsertMode]);

  const openProject = useOpenProject();
  const onDrop = async (event: React.DragEvent) => {
    event.preventDefault();
    setDropping(false);
    // ファイルの一覧は、待つ（await）と空になるので先に写しておく。
    const files = [...event.dataTransfer.files];
    const media = files.filter((f) => !isProjectFile(f));
    if (media.length) await importFiles(media);
    // プロジェクトファイルは素材として入れずに、開く。何個あっても開けるのは 1 つ。
    const projectFile = files.find(isProjectFile);
    if (!projectFile) return;
    const result = await openProject(projectFile);
    if (result.kind === 'warn') window.alert(result.text);
    else toast(result.text);
  };

  return (
    <div
      className={`app${dropping ? ' dropping' : ''}${mobile ? ' mobile-layout' : ''}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDropping(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDropping(false);
      }}
      onDrop={(e) => void onDrop(e)}
    >
      <TopBar onExport={() => setShowExport(true)} onHelp={() => setShowHelp(true)} />

      {mobile ? (
        <MobileEditor pps={pps} setPps={setPps} onPickTransition={setTransitionFor} onAddText={addText} onAutoFinish={openFinish} />
      ) : (
        <DockProvider>
          <Workspace pps={pps} setPps={setPps} onPickTransition={setTransitionFor} onAddText={addText} onAutoFinish={openFinish} />
        </DockProvider>
      )}

      {showFinish && <AutoFinishDialog onClose={() => setShowFinish(false)} onExport={() => setShowExport(true)} />}
      {showExport && <ExportDialog onClose={() => setShowExport(false)} />}
      {transitionFor && <TransitionPicker clipId={transitionFor} onClose={() => setTransitionFor(null)} />}
      {showHelp && (
        <div className="modal-backdrop" onClick={() => setShowHelp(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>キーボードショートカット</h2>
            <dl className="shortcuts">
              {(Object.keys(SHORTCUT_LABELS) as ShortcutAction[]).map((action) => (
                <div key={action}>
                  <dt>{shortcutLabel(settings.shortcuts[action])}</dt>
                  <dd>{SHORTCUT_LABELS[action]}</dd>
                </div>
              ))}
              <div>
                <dt>Home / End</dt>
                <dd>先頭 / 末尾へ</dd>
              </div>
            </dl>
            <p className="muted small">割り当ては「設定」ページで変更できます。</p>
            <button type="button" className="wide" onClick={() => setShowHelp(false)}>
              閉じる
            </button>
          </div>
        </div>
      )}
      {dropping && <div className="drop-overlay">ここにドロップして読み込み（動画・画像・音、プロジェクトファイル）</div>}
    </div>
  );
}

/** 画面の広さ（CSS の px）。窓の大きさ・画面の拡大率が変わったら測り直す。 */
function useCssViewport(): { width: number; height: number } {
  const [size, setSize] = useState(cssViewport);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      // 拡大率を変えた直後は、次のコマで測る（当たったあとの広さを読む）。
      frame = requestAnimationFrame(() => {
        const next = cssViewport();
        setSize((prev) => (Math.abs(prev.width - next.width) < 1 && Math.abs(prev.height - next.height) < 1 ? prev : next));
      });
    };
    window.addEventListener('resize', update);
    window.addEventListener('vivid-uiscale', update);
    update();
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', update);
      window.removeEventListener('vivid-uiscale', update);
    };
  }, []);
  return size;
}
