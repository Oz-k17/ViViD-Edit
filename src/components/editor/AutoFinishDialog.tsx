import { useEffect, useMemo, useRef, useState } from 'react';
import { measureFinish } from '../../engine/autoFinish';
import { assetHasSound, mediaRegistry } from '../../engine/media';
import { player } from '../../engine/player';
import { checkWhisper } from '../../engine/transcribe';
import { applyFinish, availableLooks, finishTargets, musicTargets, type FinishLook, type FinishResult } from '../../model/autoFinish';
import { titleOf } from '../../model/batchExport';
import { uid } from '../../model/factory';
import { flattenNests } from '../../model/nest';
import { TEXT_PRESETS } from '../../presets';
import { useApp } from '../../store/app';
import { useEditor } from '../../store/editor';
import { Icon } from '../Icon';
import { Field, Segmented, Toggle } from '../ui';
import { useThreeBandLayouts } from './threeBandLayouts';

const LOOK_LABELS: Record<FinishLook, string> = { cover: '大きく映す', blur: '全体を映す', three: '縦 3 段' };
const LOOK_HINTS: Record<FinishLook, string> = {
  cover: '画面いっぱいに映します（左右は切れます）',
  blur: '左右も全部映し、上下の余白はぼかした絵で埋めます',
  three: '上に見出し、中に本編、下に顔のアップを並べます',
};

/** 字幕の欄を開いて見せる合図（スマホ表示は「編集」のシートへ切り替える）。 */
export const SHOW_CAPTIONS_EVENT = 'vivid-show-captions';
let captionsWanted = false;
function showCaptions(): void {
  captionsWanted = true;
  window.dispatchEvent(new Event(SHOW_CAPTIONS_EVENT));
}
/** 字幕の欄が、開いてほしいと頼まれているか（読むと消える）。スマホ表示では、合図のあとで欄が作られるため。 */
export function takeCaptionsWanted(): boolean {
  const wanted = captionsWanted;
  captionsWanted = false;
  return wanted;
}

const sizeOf = (id: string | null) => {
  const asset = mediaRegistry.get(id);
  return asset?.width && asset.height ? { width: asset.width, height: asset.height } : null;
};

/** したことを、1 行ずつの言葉で。 */
function summaryOf(result: FinishResult, asked: { tempo: boolean; level: boolean }, heard: boolean, measured: boolean): string[] {
  const lines: string[] = [];
  // 1 本も調べられなかったときは、「間はなかった」とは言わない（わけは下の知らせに出る）。
  if (asked.tempo && heard) {
    lines.push(result.cuts > 0 ? `しゃべっていない間を ${result.cuts} か所、${result.removed.toFixed(1)} 秒詰めました` : '詰める間はありませんでした');
  }
  if (asked.level && heard) {
    if (!measured) lines.push('声の大きさは、測れる音が無かったのでそのままです');
    else lines.push(result.levelled > 0 ? '声の大きさを、ショート動画に合う大きさにそろえました' : '声の大きさは、もうそろっていました');
  }
  if (result.quietedMusic > 0) lines.push('BGM を、声が聞き取りやすい大きさまで下げました');
  if (result.look === 'blur') lines.push('左右が切れないように全体を映し、余白をぼかしで埋めました');
  if (result.look === 'three') lines.push('縦 3 段（見出し・本編・顔）に組みました');
  if (result.titled) lines.push('見出しを入れました');
  if (result.trimmedMusic > 0) lines.push('BGM を映像の終わりに合わせました');
  return lines;
}

/**
 * おまかせで仕上げる。間を詰める・音量・見せ方・見出しを 1 回でまとめてやり、次の手（字幕・書き出し）へつなぐ。
 * 選び方は覚えておくので、2 回目からは開いて押すだけ。1 回の操作として当てるので、「戻す」1 回で元に戻る。
 */
export function AutoFinishDialog({ onClose, onExport }: { onClose: () => void; onExport: () => void }) {
  const { sequence, apply, dispatch, setSelection } = useEditor();
  const { settings, updateSettings } = useApp();
  const layouts = useThreeBandLayouts();
  const kits = layouts.options.some((o) => o.value.startsWith('kit:'));

  const targets = finishTargets(sequence);
  const looks = availableLooks(sequence, sizeOf);
  const hasSound = targets.some((c) => assetHasSound(c.mediaId));
  // 見出しがもう入っているなら聞かない（2 つ目を重ねない）。
  const hasTitle = useMemo(() => titleOf(flattenNests(sequence)) !== null, [sequence]);
  // 字幕がもうあるのに間を詰めると、字幕だけ取り残されてずれる。
  const hasCaptions = sequence.clips.some((c) => c.kind === 'text' && (c.text?.role ?? 'caption') === 'caption');

  const saved = settings.finish;
  const [tempo, setTempo] = useState((saved?.tempo ?? true) && !hasCaptions);
  const [level, setLevel] = useState(saved?.level ?? true);
  const hasMusic = hasSound && musicTargets(sequence).some((c) => assetHasSound(c.mediaId));
  const [music, setMusic] = useState(saved?.music ?? true);
  // 自分の型を作ってある人は、いつもの 3 段で始める。
  const [look, setLook] = useState<FinishLook>(saved?.look ?? (kits ? 'three' : 'cover'));
  const [layoutValue, setLayoutValue] = useState(layouts.defaultValue);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState<{ done: number; total: number; ratio: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ lines: string[]; notes: string[] } | null>(null);
  const [captionable, setCaptionable] = useState(false);
  const cancelRef = useRef(false);

  useEffect(() => {
    void checkWhisper().then((s) => setCaptionable(s.installed));
    return () => {
      cancelRef.current = true;
    };
  }, []);

  const shownLook = looks.includes(look) ? look : 'cover';
  const nothing = !(tempo && hasSound) && !(level && hasSound) && !(music && hasMusic) && shownLook === 'cover' && !title.trim();

  const run = async () => {
    cancelRef.current = false;
    setError(null);
    setBusy({ done: 0, total: targets.length, ratio: 0 });
    // 選べなかった項目（音が無い・字幕があって外した・横長でない）では、覚えている選び方を上書きしない。
    updateSettings({
      finish: {
        tempo: hasSound && !hasCaptions ? tempo : (saved?.tempo ?? true),
        level: hasSound ? level : (saved?.level ?? true),
        music: hasMusic ? music : (saved?.music ?? true),
        look: looks.includes(look) ? look : (saved?.look ?? look),
      },
    });
    try {
      const measured = await measureFinish(sequence, { tempo: tempo && hasSound, level: level && hasSound, music: music && hasMusic }, (d, total, ratio) => setBusy({ done: d, total, ratio }), () => cancelRef.current);
      if (!measured) return;
      const layout = layouts.resolve(layoutValue);
      if (shownLook === 'three') layouts.remember(layoutValue);
      const preset = TEXT_PRESETS.find((p) => p.key === 'title')?.text ?? null;
      const options = {
        look: shownLook,
        bands: layout.sources,
        title,
        titleStyle: (shownLook === 'three' && layout.title) || preset,
        nestId: uid('cl'),
        music: measured.music,
      };
      const result = applyFinish(sequence, measured.plans, options, sizeOf);
      apply(() => result.sequence);
      setSelection([]);
      player.seek(0);
      setDone({ lines: summaryOf(result, { tempo: tempo && hasSound, level: level && hasSound }, measured.plans.length > 0, measured.plans.some((x) => x.volume !== null)), notes: measured.notes });
    } catch (e) {
      setError(`仕上げられませんでした（${e instanceof Error ? e.message : String(e)}）。タイムラインは変えていません。`);
    } finally {
      setBusy(null);
    }
  };

  const close = () => {
    cancelRef.current = true;
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={() => !busy && close()}>
      <div className="modal auto-finish" role="dialog" aria-label="おまかせで仕上げる" onClick={(e) => e.stopPropagation()}>
        {done ? (
          <>
            <h2>仕上がりました</h2>
            <ul className="finish-done">
              {done.lines.map((line) => (
                <li key={line}>
                  <Icon name="check" size={16} />
                  {line}
                </li>
              ))}
            </ul>
            {done.notes.map((note) => (
              <p key={note} className="muted small">
                {note}
              </p>
            ))}
            <button
              type="button"
              className="wide primary"
              onClick={() => {
                close();
                player.play();
              }}
            >
              再生して確かめる
            </button>
            {captionable && !hasCaptions && (
              <button
                type="button"
                className="wide"
                onClick={() => {
                  close();
                  showCaptions();
                }}
              >
                字幕を付ける
              </button>
            )}
            <button
              type="button"
              className="wide"
              onClick={() => {
                close();
                onExport();
              }}
            >
              書き出す
            </button>
            <button
              type="button"
              className="wide ghost"
              onClick={() => {
                dispatch({ type: 'undo' });
                setDone(null);
              }}
            >
              元に戻して選び直す
            </button>
          </>
        ) : targets.length === 0 ? (
          <>
            <h2>おまかせで仕上げる</h2>
            <p>
              {sequence.clips.some((c) => c.kind === 'nest')
                ? 'この作品は、もう 1 つにまとめてあります。間を詰めるなど 1 つずつの直しは、クリップを選んで「自動」タブから使えます。'
                : '先に動画をタイムラインに置いてください。'}
            </p>
            <button type="button" className="wide" onClick={close}>
              閉じる
            </button>
          </>
        ) : (
          <>
            <h2>おまかせで仕上げる</h2>
            {hasSound && (
              <>
                <Toggle label="しゃべっていない間を詰める" checked={tempo} disabled={!!busy} onChange={setTempo} />
                {hasCaptions && tempo && <p className="muted small">字幕がもう入っています。間を詰めると、字幕の位置がずれます。</p>}
                <Toggle label="声の大きさをそろえる" checked={level} disabled={!!busy} onChange={setLevel} />
                {hasMusic && <Toggle label="BGM を声より小さくする" checked={music} disabled={!!busy} onChange={setMusic} />}
              </>
            )}
            {looks.length > 0 && (
              <>
                <Field label="横長の動画の見せ方">
                  <Segmented<FinishLook> value={shownLook} options={looks.map((l) => ({ value: l, label: LOOK_LABELS[l] }))} onChange={setLook} />
                </Field>
                <p className="muted small">{LOOK_HINTS[shownLook]}</p>
                {shownLook === 'three' && (
                  <Field label="顔が映っている所">
                    <select value={layoutValue} disabled={!!busy} onChange={(e) => setLayoutValue(e.target.value)}>
                      {layouts.options.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
              </>
            )}
            {!hasTitle && (
              <Field label="見出し（入れなくてもよい）">
                <input type="text" value={title} disabled={!!busy} placeholder="例: まさかの大逆転" onChange={(e) => setTitle(e.target.value)} />
              </Field>
            )}
            {error && <p className="error-note">{error}</p>}
            <button type="button" className="wide primary" disabled={!!busy || nothing} onClick={() => void run()}>
              {busy ? `音を調べています… ${Math.round(((busy.done + busy.ratio) / Math.max(1, busy.total)) * 100)}%` : '仕上げる'}
            </button>
            <button type="button" className="wide ghost" onClick={close}>
              {busy ? '中止' : '自分で編集する'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
