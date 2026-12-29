/**
 * 編集中のプロジェクトと履歴。
 * タイムライン操作そのものは model/ops.ts の純粋関数に置き、ここは
 * 「適用して履歴に積む」ことと選択状態だけを受け持つ。
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
} from 'react';
import type { EditMode } from '../model/editModes';
import { reconcileLinks } from '../model/links';
import { bakeNests, sequenceAt, updateAt } from '../model/nest';
import { createProject } from '../model/factory';
import { ASPECT_PRESETS, type AspectKey, type Project, type Sequence } from '../model/types';
import { migrateStorageKey } from './storage';
import { hasSpareProject, loadSpareProject, saveProjectText } from './projectSave';
import { scopedKey } from './profile';
import { newProjectIdentity, readFromShelf, removeFromShelf, saveToShelf } from './projects';

const HISTORY_LIMIT = 80;
const COALESCE_MS = 700;
// 使う人ごとに分ける（`profile.ts` を見よ）。既定の人は昔のキーのまま。
const PROJECT_KEY = scopedKey('vivid.project');

// 旧名で保存されていた分を引き継ぐ（アプリ名変更にともなう一度きりの処理）。
migrateStorageKey('tateyoko.project', PROJECT_KEY);

interface State {
  project: Project;
  past: Project[];
  future: Project[];
  lastKey: string | null;
  lastAt: number;
}

export type Action =
  | { type: 'apply'; fn: (sequence: Sequence) => Sequence; key?: string }
  | { type: 'project'; patch: Partial<Omit<Project, 'sequence'>>; key?: string }
  | { type: 'aspect'; aspect: AspectKey }
  | { type: 'load'; project: Project }
  | { type: 'undo' }
  | { type: 'redo' };

function commit(state: State, project: Project, key?: string): State {
  const now = Date.now();
  // スライダーを動かしている間に履歴が 100 件増えないよう、同じ操作は少しの間まとめる。
  const coalesce = key !== undefined && state.lastKey === key && now - state.lastAt < COALESCE_MS;
  return {
    project,
    past: coalesce ? state.past : [...state.past, state.project].slice(-HISTORY_LIMIT),
    future: [],
    lastKey: key ?? null,
    lastAt: now,
  };
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'undo': {
      const previous = state.past[state.past.length - 1];
      if (!previous) return state;
      return {
        project: previous,
        past: state.past.slice(0, -1),
        future: [state.project, ...state.future].slice(0, HISTORY_LIMIT),
        lastKey: null,
        lastAt: 0,
      };
    }
    case 'redo': {
      const next = state.future[0];
      if (!next) return state;
      return {
        project: next,
        past: [...state.past, state.project].slice(-HISTORY_LIMIT),
        future: state.future.slice(1),
        lastKey: null,
        lastAt: 0,
      };
    }
    case 'load':
      return { project: identified(action.project), past: [], future: [], lastKey: null, lastAt: 0 };
    case 'project':
      return commit(state, { ...state.project, ...action.patch }, action.key);
    case 'aspect': {
      const preset = ASPECT_PRESETS.find((p) => p.key === action.aspect);
      if (!preset) return state;
      return commit(state, {
        ...state.project,
        sequence: { ...state.project.sequence, aspect: preset.key, width: preset.width, height: preset.height },
      });
    }
    case 'apply': {
      // つないだ映像と音は、どの操作のあとでも揃え直す（片方だけ動いたら、もう片方も合わせる）。
      // 外でまとめたクリップを切ったり詰めたりしたら、中身も見えている所だけにする（bakeNests）。
      const sequence = reconcileLinks(state.project.sequence, bakeNests(action.fn(state.project.sequence)));
      if (sequence === state.project.sequence) return state;
      return commit(state, { ...state.project, sequence }, action.key);
    }
    default:
      return state;
  }
}

interface EditorApi {
  project: Project;
  /** いま編集しているシーケンス。まとめたクリップの中に入っているときは、その中身。 */
  sequence: Sequence;
  /** いちばん外のシーケンス（書き出しはこれを使う）。 */
  rootSequence: Sequence;
  /** 入っている、まとめたクリップの道筋（外から順に id）。空ならいちばん外。 */
  nestPath: string[];
  /** まとめたクリップの中に入る。 */
  enterNest: (id: string) => void;
  /** 1 つ外へ出る（`all` ならいちばん外まで）。 */
  exitNest: (all?: boolean) => void;
  dispatch: Dispatch<Action>;
  /** いまの作品を棚へ控えてから、別の作品に入れ替える。控えられなければ何もせず false。 */
  replaceProject: (next: Project) => Promise<boolean>;
  /** 棚の作品を開く。読めなければ false。 */
  openProject: (id: string) => Promise<boolean>;
  /** 棚から消す。いま開いている作品なら、新しい作品になる。 */
  deleteProject: (id: string) => Promise<void>;
  /** よく使うので短縮版。 */
  apply: (fn: (sequence: Sequence) => Sequence, key?: string) => void;
  canUndo: boolean;
  canRedo: boolean;
  selection: string[];
  setSelection: (ids: string[]) => void;
  toggleSelection: (id: string, additive: boolean) => void;
  isSelected: (id: string) => boolean;
  /** プレビュー上で切り抜く範囲を指定しているクリップ（していなければ null）。 */
  cropTarget: string | null;
  setCropTarget: (id: string | null) => void;
  /** 切り抜く範囲の縦横比の固定（幅 ÷ 高さ）。null なら自由。 */
  cropRatio: number | null;
  setCropRatio: (ratio: number | null) => void;
  /** タイムラインのドラッグの意味（通常 / リップル / ロール / スリップ / スライド）。 */
  editMode: EditMode;
  setEditMode: (mode: EditMode) => void;
  /** true なら、素材を置くとき既存のクリップを上書きせず挿入する（後ろへ送る）。 */
  insertMode: boolean;
  setInsertMode: (on: boolean) => void;
  /** リフト / 抽出の範囲（秒）。保存はしない（履歴にも載せない）。 */
  markIn: number | null;
  markOut: number | null;
  setMarks: (markIn: number | null, markOut: number | null) => void;
}

const EditorContext = createContext<EditorApi | null>(null);

/** 棚の名札が無い作品（古い保存・もらったファイル・作りたて）に付ける。 */
function identified(project: Project): Project & { id: string } {
  return { ...project, id: project.id ?? newProjectIdentity() };
}

function restoreProject(): Project {
  try {
    const raw = localStorage.getItem(PROJECT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Project;
      if (parsed?.sequence?.tracks?.length) return identified(parsed);
    }
  } catch {
    /* 壊れていたら作り直す */
  }
  return identified(createProject());
}

export function EditorProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, () => ({
    project: restoreProject(),
    past: [],
    future: [],
    lastKey: null,
    lastAt: 0,
  }));
  const [selection, setSelectionState] = useState<string[]>([]);
  const [nestPathState, setNestPath] = useState<string[]>([]);
  // たどれなくなった道筋（元に戻すで、まとめたクリップが消えたなど）は、たどれる所まで戻す。
  let nestPath = nestPathState;
  let current = sequenceAt(state.project.sequence, nestPath);
  while (!current && nestPath.length > 0) {
    nestPath = nestPath.slice(0, -1);
    current = sequenceAt(state.project.sequence, nestPath);
  }
  const sequence = current ?? state.project.sequence;
  const pathRef = useRef(nestPath);
  pathRef.current = nestPath;
  const [editMode, setEditMode] = useState<EditMode>('normal');
  const [insertMode, setInsertMode] = useState(false);
  const [marks, setMarksState] = useState<{ markIn: number | null; markOut: number | null }>({ markIn: null, markOut: null });
  const setMarks = useCallback((markIn: number | null, markOut: number | null) => setMarksState({ markIn, markOut }), []);
  const [cropTarget, setCropTarget] = useState<string | null>(null);
  const [cropRatio, setCropRatio] = useState<number | null>(null);
  const saveTimer = useRef<number | undefined>(undefined);
  const projectRef = useRef(state.project);
  projectRef.current = state.project;

  // localStorage に入りきらず、予備の置き場（IndexedDB）へ控えた作品は、開いたあとに読み込む（projectSave.ts）。
  // 読み終わるまでは控えない（空の作品で予備を上書きしないように）。
  const [waitingSpare, setWaitingSpare] = useState(() => hasSpareProject(PROJECT_KEY));
  const waitingRef = useRef(waitingSpare);
  waitingRef.current = waitingSpare;
  useEffect(() => {
    if (!waitingSpare) return;
    let alive = true;
    const started = projectRef.current;
    void loadSpareProject(PROJECT_KEY)
      .then((text) => {
        // 読んでいる間に別の作品を開いていたら、そちらを上書きしない。
        if (!alive || !text || projectRef.current !== started) return;
        try {
          const parsed = JSON.parse(text) as Project;
          if (parsed?.sequence?.tracks?.length) dispatch({ type: 'load', project: parsed });
        } catch {
          /* 壊れていたら、いまの作品のまま */
        }
      })
      .finally(() => alive && setWaitingSpare(false));
    return () => {
      alive = false;
    };
  }, [waitingSpare]);

  // ページを移動しても戻ってこられるように、編集内容を控えておく。
  // 入りきらないときの手当てと知らせは projectSave.ts（以前は黙って諦めていた）。
  useEffect(() => {
    if (waitingSpare) return;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      void saveProjectText(PROJECT_KEY, JSON.stringify(state.project));
      void saveToShelf(identified(state.project));
    }, 400);
    return () => window.clearTimeout(saveTimer.current);
  }, [state.project, waitingSpare]);

  // ---- 作品の切り替え。移る前に、いまの作品を棚へ控え終える（控えは少し遅れて走るので、待たないと直前の操作が消える）。
  const replaceProject = useCallback(async (next: Project): Promise<boolean> => {
    const current = projectRef.current;
    if (!waitingRef.current && !(await saveToShelf(identified(current))) && current.sequence.clips.length > 0) return false;
    setNestPath([]);
    setSelectionState([]);
    setMarksState({ markIn: null, markOut: null });
    dispatch({ type: 'load', project: next });
    return true;
  }, []);
  const openProject = useCallback(
    async (id: string): Promise<boolean> => {
      if (projectRef.current.id === id) return true;
      const next = await readFromShelf(id).catch(() => null);
      return next ? replaceProject(next) : false;
    },
    [replaceProject],
  );
  const deleteProject = useCallback(async (id: string) => {
    // いま開いている作品なら、先に新しい作品へ移る（消したものが、控えで戻ってこないように）。
    if (projectRef.current.id === id) dispatch({ type: 'load', project: createProject() });
    await removeFromShelf(id);
  }, []);

  const apply = useCallback((fn: (sequence: Sequence) => Sequence, key?: string) => {
    const path = pathRef.current;
    if (path.length === 0) {
      dispatch({ type: 'apply', fn, key });
      return;
    }
    // 中に入っているときは、中身だけを書き換える（つないだ映像と音の揃え直しも、中身の中で行う）。
    // 中のまとめたクリップを切ったときも、その中身へ移す（bakeNests）。
    dispatch({ type: 'apply', fn: (root) => updateAt(root, path, (inner) => reconcileLinks(inner, bakeNests(fn(inner)))), key });
  }, []);

  const enterNest = useCallback((id: string) => {
    setNestPath([...pathRef.current, id]);
    setSelectionState([]);
    setCropTarget(null);
  }, []);
  const exitNest = useCallback((all?: boolean) => {
    const path = pathRef.current;
    setNestPath(all ? [] : path.slice(0, -1));
    // 出た先では、いま出てきたまとめたクリップを選んでおく（どこから出てきたか分かるように）。
    setSelectionState(path.length > 0 && !all ? [path[path.length - 1]] : []);
    setCropTarget(null);
  }, []);

  const setSelection = useCallback((ids: string[]) => {
    setSelectionState(ids);
    // 別のクリップを選んだら範囲指定は終わり。編集対象と操作対象がずれると分からなくなる。
    setCropTarget((current) => (current && ids.includes(current) ? current : null));
  }, []);

  const toggleSelection = useCallback((id: string, additive: boolean) => {
    setSelectionState((prev) => {
      if (!additive) return [id];
      return prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
    });
  }, []);

  // 消えたクリップが選択に残らないようにする。
  useEffect(() => {
    const clips = sequence.clips;
    setSelectionState((prev) => {
      const alive = prev.filter((id) => clips.some((c) => c.id === id));
      return alive.length === prev.length ? prev : alive;
    });
    setCropTarget((current) => {
      if (!current) return current;
      const clip = clips.find((c) => c.id === current);
      return clip?.crop.enabled ? current : null;
    });
  }, [sequence.clips]);

  const value = useMemo<EditorApi>(
    () => ({
      project: state.project,
      sequence,
      rootSequence: state.project.sequence,
      nestPath,
      enterNest,
      exitNest,
      dispatch,
      replaceProject,
      openProject,
      deleteProject,
      apply,
      canUndo: state.past.length > 0,
      canRedo: state.future.length > 0,
      selection,
      setSelection,
      toggleSelection,
      isSelected: (id: string) => selection.includes(id),
      cropTarget,
      setCropTarget,
      cropRatio,
      setCropRatio,
      editMode,
      setEditMode,
      insertMode,
      setInsertMode,
      markIn: marks.markIn,
      markOut: marks.markOut,
      setMarks,
    }),
    [state, sequence, nestPath, enterNest, exitNest, replaceProject, openProject, deleteProject, apply, selection, setSelection, toggleSelection, cropTarget, cropRatio, editMode, insertMode, marks, setMarks],
  );

  return <EditorContext.Provider value={value}>{children}</EditorContext.Provider>;
}

export function useEditor(): EditorApi {
  const ctx = useContext(EditorContext);
  if (!ctx) throw new Error('EditorProvider の外側で useEditor が呼ばれました');
  return ctx;
}
