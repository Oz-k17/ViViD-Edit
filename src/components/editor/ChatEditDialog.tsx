import { useState } from 'react';
import { CHAT_MODEL, requestPlan, saveApiKey, savedApiKey } from '../../engine/chatEditor';
import { mediaRegistry } from '../../engine/media';
import { player } from '../../engine/player';
import { applyPlan, describeOp, timelineSummary, type ChatPlan } from '../../model/chatEdit';
import { useEditor } from '../../store/editor';
import { toast } from '../Toast';

/** 例（押すと入力欄に入る）。 */
const EXAMPLES = ['頭の 3 秒を切って', '字幕をぜんぶ大きくして', 'BGM の音量を半分に', '最後に「チャンネル登録してね」のテロップを 3 秒'];

/**
 * チャットで編集を頼む（engine/chatEditor.ts・model/chatEdit.ts）。
 * 頼み → 計画（何をするかの一覧）→「適用」で 1 回の操作として当てる（元に戻す 1 回で戻る）。勝手には変えない。
 */
export function ChatEditDialog({ onClose }: { onClose: () => void }) {
  const { sequence, selection, apply } = useEditor();
  const [apiKey, setApiKey] = useState(savedApiKey);
  const [keyDraft, setKeyDraft] = useState('');
  const [editingKey, setEditingKey] = useState(!savedApiKey());
  const [request, setRequest] = useState('');
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<ChatPlan | null>(null);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    if (!request.trim() || !apiKey) return;
    setBusy(true);
    setError(null);
    setPlan(null);
    try {
      const summary = timelineSummary(sequence, player.time, selection, (id) => (id ? mediaRegistry.get(id)?.name : undefined));
      setPlan(await requestPlan(apiKey, request.trim(), summary));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const applyIt = () => {
    if (!plan) return;
    // 当てる前の形で数える（apply に渡した関数は、あとで走るため）。
    const result = applyPlan(sequence, plan.operations);
    apply((seq) => applyPlan(seq, plan.operations).sequence);
    toast(
      result.skipped.length > 0
        ? `${result.done} 個の操作をしました（${result.skipped.length} 個はできませんでした）`
        : `${result.done} 個の操作をしました（元に戻す 1 回で戻せます）`,
    );
    if (result.skipped.length > 0) {
      setError(`できなかった操作: ${result.skipped.join(' / ')}`);
      setPlan(null);
      return;
    }
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div className="modal chat-edit" onClick={(e) => e.stopPropagation()}>
        <h2>AI に頼む</h2>
        {editingKey ? (
          <div className="chat-key">
            <p className="muted small">
              Anthropic の API キーを入れてください（console.anthropic.com で作れます。使った分だけ、そのアカウントに料金がかかります）。キーはこの端末の中だけに置き、頼むときは
              この端末から直接 Anthropic へ送ります。
            </p>
            <input
              type="password"
              placeholder="sk-ant-..."
              value={keyDraft}
              autoComplete="off"
              onChange={(e) => setKeyDraft(e.target.value.trim())}
            />
            <div className="row">
              <button
                type="button"
                className="primary"
                disabled={!keyDraft}
                onClick={() => {
                  saveApiKey(keyDraft);
                  setApiKey(keyDraft);
                  setKeyDraft('');
                  setEditingKey(false);
                }}
              >
                このキーを使う
              </button>
              {apiKey && (
                <button type="button" className="ghost" onClick={() => setEditingKey(false)}>
                  やめる
                </button>
              )}
            </div>
          </div>
        ) : (
          <>
            <textarea
              rows={3}
              value={request}
              placeholder="例: 頭の 3 秒を切って"
              disabled={busy}
              onChange={(e) => setRequest(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send();
              }}
            />
            <div className="chip-row wrap">
              {EXAMPLES.map((ex) => (
                <button key={ex} type="button" className="chip" disabled={busy} onClick={() => setRequest(ex)}>
                  {ex}
                </button>
              ))}
            </div>
            <button type="button" className="wide primary" disabled={busy || !request.trim()} onClick={() => void send()}>
              {busy ? '考えています…' : '頼む'}
            </button>
            {plan && (
              <div className="chat-plan" role="status">
                <p>{plan.reply}</p>
                {plan.operations.length > 0 ? (
                  <>
                    <ol>
                      {plan.operations.map((op, i) => (
                        <li key={i}>{describeOp(op, sequence)}</li>
                      ))}
                    </ol>
                    <div className="row">
                      <button type="button" className="primary" onClick={applyIt}>
                        適用する
                      </button>
                      <button type="button" className="ghost" onClick={() => setPlan(null)}>
                        やめる
                      </button>
                    </div>
                  </>
                ) : (
                  <p className="muted small">する操作はありません。</p>
                )}
              </div>
            )}
            <p className="muted small">
              タイムラインの中身（クリップの名前・時刻・テロップの文字）を Anthropic（{CHAT_MODEL}）へ送って、操作の計画を作ってもらいます。動画そのものは送りません。
              計画を見てから「適用する」を押したときだけ変わります。
              <button type="button" className="link" onClick={() => setEditingKey(true)}>
                API キーを変える
              </button>
              <button
                type="button"
                className="link"
                onClick={() => {
                  saveApiKey('');
                  setApiKey('');
                  setEditingKey(true);
                }}
              >
                キーを消す
              </button>
            </p>
          </>
        )}
        {error && <p className="error-note">{error}</p>}
        <button type="button" className="wide ghost" disabled={busy} onClick={onClose}>
          閉じる
        </button>
      </div>
    </div>
  );
}
