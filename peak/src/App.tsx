/**
 * ピーク探し — 長い録画から見どころ（ピーク）の候補を探し、選んだ候補を ViViD Edit へ渡す別ページのアプリ。
 *
 * 探し方は、ViViD Edit の「おまかせ下書き」にあったもの（src/model/candidates.ts）をそのまま使う:
 * 音が大きくなった・声が高まった・チャットが盛り上がった・盛り上がる言葉、のうち 2 つ以上が約 30 秒以内に重なった所だけを候補にする。
 * 候補には「良い / 違う」を付けられ、たまると好みの信号を重く見る。
 *
 * ViViD Edit とのつながりは、候補リストの形（src/model/peakList.ts）だけ。
 * 同じ端末なら置き場（localStorage）経由ですぐ届き、ほかの端末へはファイルで渡す。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  RATINGS_TO_LEARN,
  applyRatings,
  chatSignal,
  candidatePage,
  loudSignal,
  parseChatTimes,
  rate,
  ratingAssetKey,
  voiceSignal,
  wordsSignal,
  type RatedCandidate,
  type Rating,
  type Signal,
} from '../../src/model/candidates';
import type { LevelScan } from '../../src/engine/levelScan';
import { PEAK_HANDOFF_KEY, makePeakList, peakListFilename } from '../../src/model/peakList';
import { parseTranscript } from '../../src/model/transcript';
import { WASM_DIR, WHISPER_MODELS, checkWhisper, setWhisperDir, toMono16k, transcribe, type WhisperSupport } from '../../src/engine/transcribe';
import { ScanCancelled, decodeFileRange, durationOf, scanFile } from './scan';

// 文字起こしの部品は ViViD Edit と同じ置き場（このページの 1 つ上の whisper/）にある。
setWhisperDir('../whisper/');

const LENGTHS = [30, 45, 60];
/** はじめに出す数と、「もっと探す」で足す数。 */
const PAGE = 5;
/** ViViD Edit の「おまかせ下書き」と同じ置き場（既定の使う人のもの）。前に付けた評価をそのまま引き継ぐ。 */
const RATINGS_KEY = 'vivid.candidateRatings';
/** 全編を軽いモデルで起こすときの、1 回に渡す長さ（秒）。 */
const ROUGH_CHUNK_SECONDS = 20 * 60;
/** 候補探し用の軽いモデル（いちばん軽いもの）。字幕にするときは、ViViD Edit で選んだ場面だけを良いモデルで起こし直す。 */
const ROUGH_MODEL = WHISPER_MODELS[WHISPER_MODELS.length - 1].id;

function loadRatings(): Rating[] {
  try {
    const data = JSON.parse(localStorage.getItem(RATINGS_KEY) ?? '[]') as unknown;
    return Array.isArray(data) ? (data as Rating[]).filter((r) => r && typeof r.asset === 'string' && Array.isArray(r.signals)) : [];
  } catch {
    return [];
  }
}

function saveRatings(ratings: Rating[]) {
  try {
    localStorage.setItem(RATINGS_KEY, JSON.stringify(ratings.slice(-300)));
  } catch {
    /* 覚えられなければ、この回だけ */
  }
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

interface Recording {
  file: File;
  url: string;
  duration: number;
}

export function App() {
  const [recording, setRecording] = useState<Recording | null>(null);
  const [scan, setScan] = useState<LevelScan | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [scanTime, setScanTime] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [length, setLength] = useState(45);
  /** いくつまで出すか。「もっと探す」で 5 件ずつ増やす。 */
  const [count, setCount] = useState(PAGE);
  /** チャットの発言の時刻・文字起こし（どちらも、ファイルを足したときだけ）。 */
  const [chat, setChat] = useState<number[] | null>(null);
  const [cues, setCues] = useState<{ start: number; end?: number; text: string }[] | null>(null);
  const [fileNote, setFileNote] = useState<string | null>(null);
  /** 重なりが見つからないとき、音の大きさだけで探すか。 */
  const [loudOnly, setLoudOnly] = useState(false);
  const [ratings, setRatings] = useState<Rating[]>(loadRatings);
  const [playingUntil, setPlayingUntil] = useState<number | null>(null);
  /** 送らない候補（開始の秒で覚える）。既定は全部送る。 */
  const [skipped, setSkipped] = useState<Set<number>>(new Set());
  const [sent, setSent] = useState<string | null>(null);
  // ---- 2 段構えの 1 段目: 全編を軽いモデルで起こして、盛り上がる言葉の信号にする ----
  const [whisper, setWhisper] = useState<WhisperSupport | null>(null);
  const [rough, setRough] = useState<{ done: number; total: number } | null>(null);
  const [roughNote, setRoughNote] = useState<string | null>(null);
  const roughCancel = useRef(false);
  const cancelRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    void checkWhisper().then(setWhisper);
  }, []);
  useEffect(
    () => () => {
      if (recording) URL.revokeObjectURL(recording.url);
    },
    [recording],
  );

  const assetKey = recording ? ratingAssetKey({ name: recording.file.name, duration: recording.duration }) : '';
  const seconds = scan?.levels.length ?? 0;
  const signalCount = 2 + (chat ? 1 : 0) + (cues ? 1 : 0);

  const page = useMemo(() => {
    if (!scan) return null;
    const signals: Signal[] = [loudSignal(scan.levels), voiceSignal(scan.bright, scan.levels)];
    if (chat) signals.push(chatSignal(chat, seconds));
    if (cues) signals.push(wordsSignal(cues, seconds));
    return candidatePage(scan.levels, signals, { length, count, withLoud: loudOnly });
  }, [scan, chat, cues, seconds, length, count, loudOnly]);
  /** 重なった候補を先に、音の大きさだけの候補をその後ろに（点数の目盛りが違うので混ぜない）。 */
  const highlights = useMemo<RatedCandidate[] | null>(
    () => (page ? [...applyRatings(page.strong, ratings, assetKey), ...applyRatings(page.weak, ratings, assetKey)] : null),
    [page, ratings, assetKey],
  );

  const pickRecording = async (file: File) => {
    cancelRef.current = true;
    roughCancel.current = true;
    const url = URL.createObjectURL(file);
    const duration = await durationOf(url);
    setRecording({ file, url, duration });
    setScan(null);
    setScanTime(null);
    setChat(null);
    setCues(null);
    setFileNote(null);
    setRoughNote(null);
    setLoudOnly(false);
    setCount(PAGE);
    setSkipped(new Set());
    setSent(null);
    setError(duration > 0 ? null : '長さを読めませんでした。動画か音声のファイルを選んでください。');
  };

  const runScan = async () => {
    if (!recording) return;
    cancelRef.current = false;
    setError(null);
    setProgress(0);
    const began = performance.now();
    try {
      const result = await scanFile(recording.file, recording.duration, setProgress, () => cancelRef.current);
      setScan(result.scan);
      setScanTime(`${((performance.now() - began) / 1000).toFixed(1)} 秒で調べました（${result.workers} 本並べて）`);
    } catch (e) {
      if (!(e instanceof ScanCancelled)) setError(`音を読めませんでした: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setProgress(null);
    }
  };

  const addFile = async (file: File, kind: 'chat' | 'words') => {
    const text = await file.text();
    if (kind === 'chat') {
      const times = parseChatTimes(text);
      setChat(times.length > 0 ? times : null);
      setFileNote(times.length > 0 ? `チャット ${times.length} 件を読みました。` : 'チャットのファイルを読めませんでした（発言の時刻が見つかりません）。');
    } else {
      const parsed = parseTranscript(text).map((c) => ({ start: c.start, end: c.end, text: c.text }));
      setCues(parsed.length > 0 ? parsed : null);
      setFileNote(parsed.length > 0 ? `文字起こし ${parsed.length} 行を読みました。` : '文字起こしのファイルを読めませんでした。');
    }
  };

  const transcribeRough = async () => {
    if (!whisper?.installed || rough || !recording) return;
    roughCancel.current = false;
    const total = Math.max(1, Math.ceil(recording.duration / ROUGH_CHUNK_SECONDS));
    const collected: { start: number; end: number; text: string }[] = [];
    setRoughNote(null);
    try {
      for (let i = 0; i < total; i++) {
        if (roughCancel.current) break;
        setRough({ done: i, total });
        const from = i * ROUGH_CHUNK_SECONDS;
        const decoded = await decodeFileRange(recording.file, from, Math.min(recording.duration, from + ROUGH_CHUNK_SECONDS));
        if (!decoded) continue;
        const audio = await toMono16k(decoded.buffer);
        const result = await transcribe(audio, {
          modelId: ROUGH_MODEL,
          device: whisper.webgpu ? 'webgpu' : 'wasm',
          beams: 1,
          localLibrary: whisper.localLibrary,
          localWasm: whisper.localWasm ? WASM_DIR : null,
        });
        for (const cue of result.cues) collected.push({ start: cue.start + decoded.start, end: cue.end + decoded.start, text: cue.text });
        // 区切りごとに信号へ足す（全部終わるのを待たずに、候補が良くなっていく）。
        setCues([...collected]);
      }
      setRoughNote(
        collected.length > 0
          ? `${roughCancel.current ? '途中まで' : '全編を'}起こしました（${collected.length} 行）。盛り上がる言葉を、信号に足しています。`
          : '言葉を起こせませんでした。',
      );
    } catch (e) {
      setRoughNote(`文字起こしが止まりました: ${e instanceof Error ? e.message : String(e)}${collected.length > 0 ? `（${collected.length} 行までは使います）` : ''}`);
    } finally {
      setRough(null);
    }
  };

  /** 起こした文字を、ファイルに取っておく。次は「文字起こしのファイルを足す」で読めば、起こし直さなくて済む。 */
  const saveRough = () => {
    if (!cues || !recording) return;
    const body = JSON.stringify({ segments: cues.map((c) => ({ start: c.start, end: c.end ?? c.start + 2, text: c.text })) });
    const base = recording.file.name.replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_') || 'recording';
    download(new Blob([body], { type: 'application/json' }), `${base}_rough.json`);
  };

  const preview = (start: number, end: number) => {
    const el = videoRef.current;
    if (!el) return;
    el.currentTime = start;
    setPlayingUntil(end);
    void el.play().catch(() => undefined);
  };

  const setRating = (h: RatedCandidate, good: boolean) => {
    const next = rate(ratings, { asset: assetKey, start: h.start, end: h.end, good, signals: h.signals, at: Date.now() });
    setRatings(next);
    saveRatings(next);
  };

  const chosen = (highlights ?? []).filter((c) => !skipped.has(c.start));
  const list = () =>
    makePeakList(
      { name: recording!.file.name, duration: recording!.duration },
      chosen.map((c) => ({ start: c.start, end: c.end, peak: c.peak, reason: c.reason, score: c.score })),
    );

  const sendToEditor = () => {
    const text = JSON.stringify(list());
    let stored = false;
    try {
      localStorage.setItem(PEAK_HANDOFF_KEY, text);
      stored = true;
    } catch {
      /* 置けなければ、ファイルだけで渡す */
    }
    download(new Blob([text], { type: 'application/json' }), peakListFilename(recording!.file.name));
    setSent(
      stored
        ? `${chosen.length} 件を送りました。ViViD Edit の素材で同じ録画（${recording!.file.name}）を選ぶと、おまかせ下書きに並びます。` +
            '届かないとき（別の端末・別の置き場所で開いている）は、保存したファイルを ViViD Edit の「候補リストを読む」で読んでください。'
        : 'この端末の置き場に置けなかったので、ファイルだけ保存しました。ViViD Edit の「候補リストを読む」で読んでください。',
    );
  };

  return (
    <div className="pk-app">
      <header className="pk-head">
        <h1>ピーク探し</h1>
        <p className="muted">
          長い録画から見どころの候補を探し、選んだものを ViViD Edit へ渡します。音が大きくなる・声が高まる・チャットが流れる・盛り上がる言葉が出る、のうち
          <strong> 2 つ以上が重なった所だけ</strong>を候補にします。録画はこのページの中で読むだけで、どこにも送りません。
        </p>
        <a className="pk-link" href="../index.html">
          ViViD Edit を開く
        </a>
      </header>

      <main className="pk-main">
        <section className="pk-card">
          <h2>1. 録画を選んで探す</h2>
          <label className="pk-file">
            <span>{recording ? '別の録画を選ぶ' : '録画のファイルを選ぶ'}</span>
            <input type="file" accept="video/*,audio/*" onChange={(e) => e.target.files?.[0] && void pickRecording(e.target.files[0])} />
          </label>
          {recording && (
            <p className="muted small">
              {recording.file.name}・{clock(recording.duration)}
              {scanTime && `・${scanTime}`}
            </p>
          )}
          {recording && (
            <video
              ref={videoRef}
              className="pk-video"
              src={recording.url}
              controls
              playsInline
              onTimeUpdate={(e) => {
                if (playingUntil !== null && e.currentTarget.currentTime >= playingUntil) {
                  e.currentTarget.pause();
                  setPlayingUntil(null);
                }
              }}
            />
          )}
          {recording && recording.duration > 0 && (
            <div className="pk-row">
              <span className="small">候補の長さ</span>
              {LENGTHS.map((l) => (
                <button key={l} type="button" className={l === length ? 'chip active' : 'chip'} onClick={() => setLength(l)}>
                  {l} 秒
                </button>
              ))}
            </div>
          )}
          {recording && !scan && progress === null && recording.duration > 0 && (
            <button type="button" className="primary wide" onClick={() => void runScan()}>
              見どころを探す
            </button>
          )}
          {progress !== null && (
            <div className="pk-progress">
              <progress value={progress} max={1} />
              <span className="muted small">音を調べています… {Math.round(progress * 100)}%</span>
              <button type="button" className="ghost" onClick={() => (cancelRef.current = true)}>
                中止
              </button>
            </div>
          )}
          {error && <p className="pk-error">{error}</p>}
        </section>

        {scan && (
          <section className="pk-card">
            <h2>2. 信号を足す（なくても探せます）</h2>
            <span className="muted small">
              使っている信号 {signalCount} つ: 音の大きさ・声の高まり{chat ? '・チャット' : ''}
              {cues ? '・盛り上がる言葉' : ''}
            </span>
            <div className="pk-row">
              <label className="chip pk-file-chip">
                {chat ? 'チャットを入れ替える' : 'チャットのファイルを足す'}
                <input type="file" accept=".json,.jsonl,.txt,.log,application/json,text/plain" hidden onChange={(e) => e.target.files?.[0] && void addFile(e.target.files[0], 'chat')} />
              </label>
              <label className="chip pk-file-chip">
                {cues ? '文字起こしを入れ替える' : '文字起こしのファイルを足す'}
                <input type="file" accept=".json,.srt,.vtt,.txt,application/json,text/plain" hidden onChange={(e) => e.target.files?.[0] && void addFile(e.target.files[0], 'words')} />
              </label>
            </div>
            {fileNote && <p className="muted small">{fileNote}</p>}
            <p className="muted small">
              チャット: yt-dlp の <code>*.live_chat.json</code>・TwitchDownloader・chat-downloader の JSON・<code>[1:23:45] 名前: 本文</code> のテキスト。
              文字起こし: Whisper の JSON・SRT・VTT。
            </p>
            {whisper?.installed && (
              <div className="pk-rough">
                {rough ? (
                  <>
                    <progress value={rough.done} max={rough.total} />
                    <span className="muted small">
                      軽いモデルで全編を起こしています… {rough.done + 1} / {rough.total} 区切り（1 区切り 20 分ぶん。終わった所から候補に効きます）
                    </span>
                    <button type="button" className="ghost" onClick={() => (roughCancel.current = true)}>
                      この区切りで止める
                    </button>
                  </>
                ) : (
                  <button type="button" className="ghost" onClick={() => void transcribeRough()}>
                    軽いモデルで全編を起こして、言葉の信号を足す
                  </button>
                )}
                {roughNote && <span className="muted small">{roughNote}</span>}
                {cues && !rough && (
                  <button type="button" className="ghost" onClick={saveRough}>
                    起こした文字をファイルに取っておく
                  </button>
                )}
              </div>
            )}
          </section>
        )}

        {scan && highlights && (
          <section className="pk-card">
            <h2>3. 候補を選んで ViViD Edit へ送る</h2>
            {highlights.length === 0 ? (
              loudOnly ? (
                <p className="muted small">はっきり盛り上がる所が見つかりませんでした（ずっと同じ調子の録画です）。</p>
              ) : (
                <div>
                  <p className="muted small">2 つ以上の信号が重なる所は見つかりませんでした。弱い所で数を埋めることはしません。</p>
                  <button type="button" className="ghost" onClick={() => setLoudOnly(true)}>
                    音の大きさだけで探す（信号 1 つ）
                  </button>
                </div>
              )
            ) : (
              <ol className="pk-list">
                {highlights.map((c, i) => (
                  <li key={`${c.start}-${c.end}`} className={skipped.has(c.start) ? 'skipped' : ''}>
                    <label className="pk-pick">
                      <input
                        type="checkbox"
                        checked={!skipped.has(c.start)}
                        onChange={(e) =>
                          setSkipped((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.delete(c.start);
                            else next.add(c.start);
                            return next;
                          })
                        }
                      />
                      <strong>
                        {i + 1}. {clock(c.start)} 〜 {clock(c.end)}
                      </strong>
                      <span className="muted small">
                        盛り上がり +{c.lift.toFixed(0)}dB・しゃべり {Math.round(c.talk * 100)}%
                      </span>
                    </label>
                    <span className="pk-why">理由: {c.reason}</span>
                    <span className="pk-actions">
                      <button type="button" className="ghost" onClick={() => preview(c.start, c.end)}>
                        見る
                      </button>
                      <button type="button" className={c.rated === 'good' ? 'chip active' : 'chip'} aria-pressed={c.rated === 'good'} title="良い候補。こういう場面を、次から上に出します" onClick={() => setRating(c, true)}>
                        良い
                      </button>
                      <button type="button" className={c.rated === 'bad' ? 'chip active bad' : 'chip'} aria-pressed={c.rated === 'bad'} title="違う。こういう場面を、次から下げます" onClick={() => setRating(c, false)}>
                        違う
                      </button>
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {highlights.length > 0 && page && (
              <div className="pk-more">
                {!page.exhausted ? (
                  <button type="button" className="ghost" onClick={() => setCount((n) => n + PAGE)}>
                    もっと探す（あと {PAGE} 件）
                  </button>
                ) : loudOnly || page.strong.length === 0 ? (
                  <span className="muted small">これ以上の候補はありません（全部で {highlights.length} 件）。</span>
                ) : (
                  <>
                    <span className="muted small">2 つ以上の信号が重なる所は、これで全部です（{page.strong.length} 件）。</span>
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => {
                        setLoudOnly(true);
                        setCount((n) => n + PAGE);
                      }}
                    >
                      音の大きさだけの所も足す（信号 1 つ）
                    </button>
                  </>
                )}
              </div>
            )}
            {highlights.length > 0 && (
              <div className="pk-row">
                <button type="button" className="primary" disabled={chosen.length === 0} onClick={sendToEditor}>
                  選んだ {chosen.length} 件を ViViD Edit へ送る
                </button>
                <button
                  type="button"
                  className="ghost"
                  disabled={chosen.length === 0}
                  onClick={() => download(new Blob([JSON.stringify(list())], { type: 'application/json' }), peakListFilename(recording!.file.name))}
                >
                  ファイルに保存するだけ
                </button>
              </div>
            )}
            {sent && <p className="pk-sent">{sent}</p>}
            <p className="muted small">
              評価 {ratings.length} 件。
              {ratings.length >= RATINGS_TO_LEARN
                ? '良いと言った候補に多かった信号を、重く見て並べています。'
                : `${RATINGS_TO_LEARN} 件たまると、良いと言った候補に多かった信号を重く見て並べます。`}
            </p>
          </section>
        )}
      </main>
    </div>
  );
}
