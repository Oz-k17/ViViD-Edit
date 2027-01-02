/**
 * アプリ全体の設定とテンプレート。
 * エディタの状態とは寿命が違う（ページを跨いで生き残る）ので、別ストアにして localStorage に置く。
 */

import { applyUiScale, currentUiScale, wheelUiScale } from '../engine/uiScale';
import { toast } from '../components/Toast';
import type { FinishChoices } from '../model/autoFinish';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { setLang, type Lang } from '../i18n';
import { uid } from '../model/factory';
import type { AspectKey, Sequence, TextProps } from '../model/types';
import type { Kit, KitBands } from '../model/kit';
import type { EffectPart } from '../model/effectSet';
import type { TextMotion } from '../model/textMotion';
import { addEntry, countHits, type DictEntry } from '../model/dictionary';
import { migrateStorageKey } from './storage';
import {
  currentProfile,
  listProfiles,
  newProfileId,
  saveProfiles,
  scopedKey,
  setCurrentProfileId,
  type Profile,
} from './profile';
import {
  loadMediaRoots,
  personalBaseFor,
  saveMediaRoots,
  type MediaRoots,
} from './mediaRoots';

export type ShortcutAction =
  | 'playPause'
  | 'split'
  | 'addText'
  | 'delete'
  | 'rippleDelete'
  | 'undo'
  | 'redo'
  | 'stepBack'
  | 'stepForward'
  | 'zoomIn'
  | 'zoomOut'
  | 'addEditAll'
  | 'prevEdit'
  | 'nextEdit'
  | 'nudgeBack'
  | 'nudgeForward'
  | 'modeNormal'
  | 'modeRipple'
  | 'modeRoll'
  | 'modeSlip'
  | 'modeSlide'
  | 'toggleInsert'
  | 'markIn'
  | 'markOut'
  | 'clearMarks'
  | 'addMarker'
  | 'prevMarker'
  | 'nextMarker'
  | 'lift'
  | 'extract'
  | 'closeGap'
  | 'selectAll'
  | 'copy'
  | 'cut'
  | 'paste'
  | 'duplicate';

export const SHORTCUT_LABELS: Record<ShortcutAction, string> = {
  playPause: '再生 / 一時停止',
  split: '再生ヘッドで分割',
  addText: 'テロップを追加',
  delete: '削除',
  rippleDelete: '詰めて削除（リップル削除）',
  undo: '元に戻す',
  redo: 'やり直す',
  stepBack: '1 フレーム戻る',
  stepForward: '1 フレーム進む',
  zoomIn: 'タイムラインを拡大',
  zoomOut: 'タイムラインを縮小',
  addEditAll: '全部の段を分割（全トラック分割）',
  prevEdit: '前の切れ目へ（編集点）',
  nextEdit: '次の切れ目へ（編集点）',
  nudgeBack: '選択を 1 フレーム左へ（Shift で 5 フレーム）',
  nudgeForward: '選択を 1 フレーム右へ（Shift で 5 フレーム）',
  modeNormal: '編集モード: 通常',
  modeRipple: '編集モード: 詰めて伸縮（リップル）',
  modeRoll: '編集モード: 境目を動かす（ロール）',
  modeSlip: '編集モード: 中身をずらす（スリップ）',
  modeSlide: '編集モード: 位置をずらす（スライド）',
  toggleInsert: '割り込ませて置く（挿入配置）の切り替え',
  markIn: '範囲の始めを決める（In 点）',
  markOut: '範囲の終わりを決める（Out 点）',
  clearMarks: '範囲を取り消す（In / Out を消す）',
  addMarker: '印を置く（マーカー）',
  prevMarker: '前の印へ',
  nextMarker: '次の印へ',
  lift: '範囲を消す（リフト: 隙間を残す）',
  extract: '範囲を消して詰める（抽出）',
  closeGap: '再生ヘッドの隙間を詰める',
  selectAll: 'クリップをすべて選ぶ',
  copy: '選んだクリップをコピー',
  cut: '選んだクリップを切り取り',
  paste: '再生位置に貼り付け',
  duplicate: '選んだクリップを複製（すぐ後ろへ）',
};

export const DEFAULT_SHORTCUTS: Record<ShortcutAction, string> = {
  playPause: 'Space',
  split: 'KeyC',
  addText: 'KeyT',
  delete: 'Delete',
  rippleDelete: 'shift+Delete',
  undo: 'mod+KeyZ',
  redo: 'mod+shift+KeyZ',
  stepBack: 'ArrowLeft',
  stepForward: 'ArrowRight',
  zoomIn: 'mod+Equal',
  zoomOut: 'mod+Minus',
  addEditAll: 'mod+KeyK',
  prevEdit: 'ArrowUp',
  nextEdit: 'ArrowDown',
  nudgeBack: 'alt+ArrowLeft',
  nudgeForward: 'alt+ArrowRight',
  modeNormal: 'KeyV',
  modeRipple: 'KeyB',
  modeRoll: 'KeyN',
  modeSlip: 'KeyY',
  modeSlide: 'KeyU',
  toggleInsert: 'KeyJ',
  markIn: 'KeyI',
  markOut: 'KeyO',
  clearMarks: 'mod+shift+KeyX',
  addMarker: 'KeyM',
  prevMarker: 'alt+KeyM',
  nextMarker: 'shift+KeyM',
  lift: 'Semicolon',
  extract: 'Quote',
  closeGap: 'alt+Delete',
  selectAll: 'mod+KeyA',
  copy: 'mod+KeyC',
  cut: 'mod+KeyX',
  paste: 'mod+KeyV',
  duplicate: 'mod+KeyD',
};

export type LayoutMode = 'desktop' | 'mobile';

/** 編集画面に置けるパネル。 */
export type PanelId = 'media' | 'inspector' | 'timeline' | 'script' | 'effects';
/** パネルを置ける場所。 */
export type PanelSlot = 'left' | 'right' | 'bottom';

export const PANEL_IDS: PanelId[] = ['media', 'script', 'effects', 'inspector', 'timeline'];
export const PANEL_SLOTS: PanelSlot[] = ['left', 'right', 'bottom'];

export const PANEL_LABELS: Record<PanelId, string> = {
  media: '素材',
  script: '台本',
  effects: 'エフェクト',
  inspector: 'インスペクタ',
  timeline: 'タイムライン',
};

/**
 * 同じ場所に重ねたパネルのまとまり。
 * 2 つ以上入っているとタブになり、前に出ているものだけが表示される。
 * id を持たせてあるのは、並べ替えのときに「どのまとまりへ／どの手前へ」を
 * 位置ではなく相手そのもので指せるようにするため（位置は取り除いた拍子にずれる）。
 */
export interface PanelGroup {
  id: string;
  panels: PanelId[];
  /** いま前に出ているパネル。 */
  active: PanelId;
}

export interface PanelLayout {
  slots: Record<PanelSlot, PanelGroup[]>;
  /** どこにも置いていない（非表示にした）パネル。 */
  hidden: PanelId[];
  /** 左右のレールの幅と、下段の高さ（px）。 */
  leftWidth: number;
  rightWidth: number;
  dockHeight: number;
}

const group = (...panels: PanelId[]): PanelGroup => ({ id: uid('g'), panels, active: panels[0] });

/** 前の版の、下段（タイムライン）の初期の高さ。これが残っている人は「自分で変えていない」とみなして、新しい初期値へ上げる。 */
const OLD_DOCK_HEIGHT = 300;

/**
 * 下段（タイムライン）の初期の高さ。
 * 300px 固定では、道具の列が増えた「かんたん」でトラックが 1〜2 段しか見えなかった。
 * 画面の高さの半分弱にして、5 段のトラックがだいたい見えるようにする（小さい画面ではプレビューを潰さない範囲で）。
 */
export function defaultDockHeight(): number {
  const screen = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 900;
  return Math.round(Math.max(320, Math.min(460, screen * 0.46)));
}

export const DEFAULT_PANELS: PanelLayout = {
  // 素材と台本は同じ場所に重ねてタブにする。どちらも「選んで持ってくる」側なので。
  slots: { left: [group('media', 'script', 'effects')], right: [group('inspector')], bottom: [group('timeline')] },
  hidden: [],
  leftWidth: 290,
  rightWidth: 330,
  dockHeight: defaultDockHeight(),
};

export const PANEL_LIMITS = {
  railMin: 200,
  railMax: 560,
  dockMin: 120,
  dockMax: 720,
};

const clampSize = (value: number, min: number, max: number) =>
  Math.round(Math.max(min, Math.min(max, Number.isFinite(value) ? value : min)));

/** そのパネルが既定でどこに置かれるか。 */
export function homeSlotOf(id: PanelId): PanelSlot {
  return PANEL_SLOTS.find((slot) => DEFAULT_PANELS.slots[slot].some((g) => g.panels.includes(id))) ?? 'left';
}

/** 保存された値は、まとまりの形にも文字列の並びにもなりうる（古い形からの引き継ぎ）。 */
type StoredGroup = PanelGroup | PanelId;

/**
 * 保存されたレイアウトを、必ず「すべてのパネルがちょうど 1 回ずつ出てくる」形に直す。
 *
 * パネルが増えたり名前が変わったりしても、古い設定のせいで画面が欠けないようにするため。
 * 重ねる仕組みを入れる前は `slots` が文字列の並びだったので、その形も受け取れるようにしてある。
 */
export function sanitizePanels(layout: Partial<PanelLayout> | undefined): PanelLayout {
  const slots: Record<PanelSlot, PanelGroup[]> = { left: [], right: [], bottom: [] };
  const placed = new Set<PanelId>();

  const take = (ids: PanelId[]): PanelId[] => {
    const out: PanelId[] = [];
    for (const id of ids) {
      if (!PANEL_IDS.includes(id) || placed.has(id)) continue;
      placed.add(id);
      out.push(id);
    }
    return out;
  };

  for (const slot of PANEL_SLOTS) {
    for (const stored of (layout?.slots?.[slot] ?? []) as StoredGroup[]) {
      // 古い形（文字列だけ）は、1 枚だけのまとまりとして読む。
      const panels = take(typeof stored === 'string' ? [stored] : (stored?.panels ?? []));
      if (panels.length === 0) continue;
      const wanted = typeof stored === 'string' ? undefined : stored?.active;
      slots[slot].push({
        id: typeof stored === 'string' ? uid('g') : stored?.id || uid('g'),
        panels,
        active: wanted && panels.includes(wanted) ? wanted : panels[0],
      });
    }
  }

  // 非表示にしたものは、置き場のあとで読む（両方に出てきたら「表示」を採る）。
  const hidden = take((layout?.hidden ?? []) as PanelId[]);

  // どちらにも出てこなかったものは、既定の置き場へ戻す。
  // 新しく増えたパネルが、古い設定のせいで消えたままにならないようにするため。
  for (const id of PANEL_IDS) {
    if (placed.has(id)) continue;
    // 既定でタブに重ねてある相手（素材など）が出ていれば、そこへ重ねる。別に置くと、左の欄が上下に割れて狭くなる。
    const mates = DEFAULT_PANELS.slots[homeSlotOf(id)].find((g) => g.panels.includes(id))?.panels ?? [];
    const host = PANEL_SLOTS.flatMap((slot) => slots[slot]).find((g) => g.panels.some((p) => mates.includes(p)));
    if (host) {
      host.panels.push(id);
      continue;
    }
    slots[homeSlotOf(id)].push({ id: uid('g'), panels: [id], active: id });
  }

  return {
    slots,
    hidden,
    leftWidth: clampSize(layout?.leftWidth ?? DEFAULT_PANELS.leftWidth, PANEL_LIMITS.railMin, PANEL_LIMITS.railMax),
    rightWidth: clampSize(layout?.rightWidth ?? DEFAULT_PANELS.rightWidth, PANEL_LIMITS.railMin, PANEL_LIMITS.railMax),
    dockHeight: clampSize(
      layout?.dockHeight === undefined || layout.dockHeight === OLD_DOCK_HEIGHT ? defaultDockHeight() : layout.dockHeight,
      PANEL_LIMITS.dockMin,
      PANEL_LIMITS.dockMax,
    ),
  };
}

/**
 * パネルをどこからでも取り除く（空になったまとまりは畳む）。
 *
 * 配置をいじる操作はすべてこれを土台にしている。「掴んで動かす」も「仕舞う」も、
 * まず抜いてから置き直すという同じ形なので、抜くところだけを 1 か所に置いた。
 */
export function detachPanel(layout: PanelLayout, id: PanelId): { slots: Record<PanelSlot, PanelGroup[]>; hidden: PanelId[] } {
  const slots = {} as Record<PanelSlot, PanelGroup[]>;
  for (const slot of PANEL_SLOTS) {
    slots[slot] = layout.slots[slot]
      .map((g) => ({ ...g, panels: g.panels.filter((p) => p !== id) }))
      .filter((g) => g.panels.length > 0)
      .map((g) => ({ ...g, active: g.panels.includes(g.active) ? g.active : g.panels[0] }));
  }
  return { slots, hidden: layout.hidden.filter((p) => p !== id) };
}

/** 仕舞う（画面から下ろす）。 */
export function hidePanel(layout: PanelLayout, id: PanelId): Partial<PanelLayout> {
  const { slots, hidden } = detachPanel(layout, id);
  return { slots, hidden: [...hidden, id] };
}

/** 既定の置き場へ戻す。 */
export function showPanel(layout: PanelLayout, id: PanelId): Partial<PanelLayout> {
  const { slots, hidden } = detachPanel(layout, id);
  slots[homeSlotOf(id)] = [...slots[homeSlotOf(id)], { id: uid('g'), panels: [id], active: id }];
  return { slots, hidden };
}

/** プレビューを描く解像度（長辺の px）。書き出しの画質には影響しない。 */
export type PreviewQuality = 360 | 480 | 720 | 1080;

/**
 * 画面の複雑さ。`easy` は、よく使う操作だけを大きく出す（初めての人向け）。
 * `full` はすべての機能を出す。機能が消えるわけではなく、「くわしい設定」の中に畳まれるだけ。
 */
export type UiMode = 'easy' | 'full';

export interface Settings {
  lang: Lang;
  uiMode: UiMode;
  layout: LayoutMode;
  previewQuality: PreviewQuality;
  exportQuality: number;
  exportAspect: AspectKey;
  exportFormat: 'auto' | 'mp4' | 'webm';
  /** 書き出しのファイルの大きさ（画質で決める段か、ビットレートで決めるか）。無ければ「おすすめ」。 */
  exportSize?: 'quality' | 'balanced' | 'small' | 'bitrate';
  /** 書き出しで、小さい素材をきれいに拡大する（engine/upscale.ts）。 */
  exportUpscale?: boolean;
  snap: boolean;
  shortcuts: Record<ShortcutAction, string>;
  /** 編集画面のパネル配置。 */
  panels: PanelLayout;
  /**
   * 共有素材フォルダの場所（NAS など）。ページからの相対パスで持つ。
   * 既定の `media/` は「アプリと素材を同じ Web サーバから配る」構成（deploy/nas/）に合わせたもの。
   * 相対で持つのは、NAS のホスト名や口が変わってもプロジェクトが壊れないようにするため。
   */
  mediaBase: string;
  /** 投稿のタグ（まとめて書き出すときの投稿メモに入れる）。毎回同じタグを使う人が多いので覚えておく。 */
  postTags?: string;
  /** タイムラインのレーンの高さの倍率（縦の拡大縮小）。無ければ既定（いちばん低い段から 2 段上の 0.7）。 */
  timelineRowScale?: number;
  /** 3 分割で最後に選んだレイアウト（'center' / 'face:<位置>' / 'kit:<id>'）。次の既定にする。 */
  threeBandLayout?: string;
  /** まとめて書き出すときに作るもの。 */
  batchVariants?: ('captions' | 'clean' | 'short' | 'note')[];
  /** おまかせで仕上げるの、前の選び方。 */
  finish?: FinishChoices;
  /** 切り抜きを自動編集の、前の選び方（切り取る位置・出ている人・締めの言葉）。 */
  clipMaker?: { bands?: Partial<KitBands>; members?: string[]; outro?: string };
  /** 画面の拡大率（engine/uiScale.ts）。無ければ 100%。 */
  uiScale?: number;
}

/** 初回だけ画面幅で当たりをつける。以後はユーザーが選んだものを記憶する。 */
function guessLayout(): LayoutMode {
  return typeof window !== 'undefined' && window.innerWidth < 900 ? 'mobile' : 'desktop';
}

export const DEFAULT_SETTINGS: Settings = {
  lang: 'ja',
  uiMode: 'easy',
  layout: 'desktop',
  previewQuality: 720,
  exportQuality: 1080,
  exportAspect: '9:16',
  exportFormat: 'auto',
  snap: true,
  shortcuts: { ...DEFAULT_SHORTCUTS },
  panels: DEFAULT_PANELS,
  mediaBase: 'media/',
};

export interface TextTemplate {
  id: string;
  kind: 'text';
  name: string;
  text: TextProps;
  createdAt: number;
}

export interface LayoutTemplate {
  id: string;
  kind: 'layout';
  name: string;
  sequence: Sequence;
  createdAt: number;
}

/** 自分の型（いつもの 3 分割の切り抜き位置と見出しの体裁）。model/kit.ts。 */
export interface KitTemplate {
  id: string;
  kind: 'kit';
  name: string;
  kit: Kit;
  createdAt: number;
}

/** 自分で作ったテロップの動き（素材加工の画面）。model/textMotion.ts。 */
export interface MotionTemplate {
  id: string;
  kind: 'motion';
  name: string;
  motion: TextMotion;
  /** 1 文字（まとめてなら全体）が動く秒数。 */
  duration: number;
  createdAt: number;
}

/** 自分で作った映像エフェクトの組み合わせ（素材加工の画面）。model/effectSet.ts。 */
export interface EffectTemplate {
  id: string;
  kind: 'effect';
  name: string;
  effects: EffectPart[];
  createdAt: number;
}

export type Template = TextTemplate | LayoutTemplate | KitTemplate | MotionTemplate | EffectTemplate;
/** 保存する前の形（id と作った日時は、保存するときに付く）。 */
export type NewTemplate = Template extends infer T ? (T extends Template ? Omit<T, 'id' | 'createdAt'> : never) : never;

// 使う人ごとに分ける。既定の人は昔のキーのまま（`profile.ts` を見よ）。
const SETTINGS_KEY = scopedKey('vivid.settings');
const TEMPLATES_KEY = scopedKey('vivid.templates');
const DICTIONARY_KEY = scopedKey('vivid.dictionary');

// 旧名で保存されていた分を引き継ぐ（アプリ名変更にともなう一度きりの処理）。
migrateStorageKey('tateyoko.settings', SETTINGS_KEY);
migrateStorageKey('tateyoko.templates', TEMPLATES_KEY);

function hadSavedSettings(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

function savedHasUiMode(key: string): boolean {
  try {
    const raw = localStorage.getItem(key);
    const mode = raw ? (JSON.parse(raw) as { uiMode?: unknown }).uiMode : undefined;
    return mode === 'easy' || mode === 'full';
  } catch {
    return false;
  }
}

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? ({ ...fallback, ...JSON.parse(raw) } as T) : fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 容量超過などは黙って諦める */
  }
}

interface AppApi {
  settings: Settings;
  /** いま使っている人。 */
  profile: Profile;
  profiles: Profile[];
  /** 使う人を切り替える。保存先ごと切り替わるので、読み込み直す。 */
  switchProfile: (id: string) => void;
  addProfile: (name: string) => Profile;
  updateProfile: (id: string, patch: Partial<Omit<Profile, 'id'>>) => void;
  removeProfile: (id: string) => void;
  /** 素材の置き場所（端末で 1 つ。人ごとには分けない）。 */
  mediaRoots: MediaRoots;
  updateMediaRoots: (patch: Partial<MediaRoots>) => void;
  /** いまの人の個人素材フォルダ。設定が足りなければ null。 */
  personalBase: string | null;
  updateSettings: (patch: Partial<Settings>) => void;
  resetShortcuts: () => void;
  /** 編集画面のパネル配置を更新する（保存まで面倒をみる）。 */
  updatePanels: (patch: Partial<PanelLayout>) => void;
  resetPanels: () => void;
  templates: Template[];
  addTemplate: (template: NewTemplate) => Template;
  /** 動き・映像エフェクトの中身を書き換える（素材加工の画面から）。 */
  replaceTemplate: (id: string, template: NewTemplate) => void;
  removeTemplate: (id: string) => void;
  renameTemplate: (id: string, name: string) => void;
  /** テロップスタイルの中身を書き換える（テキストスタイルの画面から）。 */
  updateTextTemplate: (id: string, text: TextProps) => void;
  /** わたし辞書（字幕の直し）。model/dictionary.ts。 */
  dictionary: DictEntry[];
  /** 直しを覚える（同じ前の言葉があれば置き換える）。 */
  learnWord: (from: string, to: string) => void;
  removeWord: (from: string) => void;
  /** 当てた回数を足す。 */
  recordHits: (counts: Map<string, number>) => void;
}

const AppContext = createContext<AppApi | null>(null);

/**
 * 素材の置き場所を初めて作るときの種。
 * 「共有」と「個人」に分ける前は `settings.mediaBase` 1 本だったので、そこから引き継ぐ。
 */
function legacySharedBase(): string | undefined {
  try {
    const raw = localStorage.getItem('vivid.settings');
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return typeof parsed.mediaBase === 'string' ? parsed.mediaBase : undefined;
  } catch {
    return undefined;
  }
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(() => {
    const loaded = load(SETTINGS_KEY, { ...DEFAULT_SETTINGS, layout: guessLayout() });
    // 以前から使っている人（設定が保存済みで uiMode が無い）の画面は、今までどおり全機能のままにする。
    // 勝手に機能が畳まれると、探し物になるので。初めての人だけ「かんたん」から始める。
    if (hadSavedSettings(SETTINGS_KEY) && !savedHasUiMode(SETTINGS_KEY)) loaded.uiMode = 'full';
    // 保存済みの設定には、あとから増えたショートカットが無い。既定で埋めてから重ねる。
    return { ...loaded, shortcuts: { ...DEFAULT_SHORTCUTS, ...loaded.shortcuts }, panels: sanitizePanels(loaded.panels) };
  });
  const [profiles, setProfiles] = useState<Profile[]>(() => listProfiles());
  const [profile, setProfile] = useState<Profile>(() => currentProfile());
  const [mediaRoots, setMediaRoots] = useState<MediaRoots>(() => loadMediaRoots(legacySharedBase()));
  const [templates, setTemplates] = useState<Template[]>(() => {
    try {
      const raw = localStorage.getItem(TEMPLATES_KEY);
      return raw ? (JSON.parse(raw) as Template[]) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    setLang(settings.lang);
    // 管理ページ側の CSS もここを見て切り替える
    document.documentElement.dataset.layout = settings.layout;
    document.documentElement.dataset.ui = settings.uiMode;
    save(SETTINGS_KEY, settings);
  }, [settings]);

  useEffect(() => {
    save(TEMPLATES_KEY, templates);
  }, [templates]);

  // 画面の拡大率。拡大率が変わったときだけ当てる（ほかの設定を変えても当て直さない）。
  useEffect(() => {
    applyUiScale(settings.uiScale ?? 1);
  }, [settings.uiScale]);

  // Ctrl/⌘+ホイール（Mac のトラックパッドのピンチも同じ形で届く）で画面の拡大率を変える。
  // タイムラインの上では、タイムライン自身の拡大縮小が先に受けて止める（defaultPrevented）。
  useEffect(() => {
    let saveTimer: number | undefined;
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.defaultPrevented) return;
      event.preventDefault();
      const now = currentUiScale();
      const next = wheelUiScale(now, event.deltaY, event.deltaMode);
      if (next === now) return;
      applyUiScale(next);
      toast(`画面の拡大率 ${Math.round(next * 100)}%（設定の「表示」で戻せます）`);
      // 続けて回している間は覚えるのを待つ（毎回すべての設定を書き直さない）。
      window.clearTimeout(saveTimer);
      saveTimer = window.setTimeout(() => setSettings((prev) => ({ ...prev, uiScale: next })), 300);
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.removeEventListener('wheel', onWheel);
      window.clearTimeout(saveTimer);
    };
  }, []);

  const [dictionary, setDictionary] = useState<DictEntry[]>(() => {
    try {
      const raw = localStorage.getItem(DICTIONARY_KEY);
      const parsed = raw ? (JSON.parse(raw) as DictEntry[]) : [];
      return Array.isArray(parsed) ? parsed.filter((e) => typeof e?.from === 'string' && typeof e?.to === 'string') : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    save(DICTIONARY_KEY, dictionary);
  }, [dictionary]);
  const learnWord = useCallback((from: string, to: string) => {
    if (!from) return;
    setDictionary((prev) => addEntry(prev, from, to));
  }, []);
  const removeWord = useCallback((from: string) => {
    setDictionary((prev) => prev.filter((e) => e.from !== from));
  }, []);
  const recordHits = useCallback((counts: Map<string, number>) => {
    if (counts.size === 0) return;
    setDictionary((prev) => countHits(prev, counts));
  }, []);

  useEffect(() => {
    saveMediaRoots(mediaRoots);
  }, [mediaRoots]);

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const updateMediaRoots = useCallback((patch: Partial<MediaRoots>) => {
    setMediaRoots((prev) => ({ ...prev, ...patch }));
  }, []);

  /**
   * 使う人を切り替える。
   * 設定も下書きも素材ライブラリも保存キーごと変わるので、読み込み直すのが確実。
   * 途中の編集を巻き込まないよう、保存が終わってから動かす。
   */
  const switchProfile = useCallback((id: string) => {
    setCurrentProfileId(id);
    if (typeof window !== 'undefined') window.location.reload();
  }, []);

  const addProfile = useCallback((name: string) => {
    const trimmed = name.trim() || '名無し';
    const created: Profile = { id: newProfileId(), name: trimmed, folder: trimmed };
    setProfiles((prev) => {
      const next = [...prev, created];
      saveProfiles(next);
      return next;
    });
    return created;
  }, []);

  const updateProfile = useCallback((id: string, patch: Partial<Omit<Profile, 'id'>>) => {
    setProfiles((prev) => {
      const next = prev.map((p) => (p.id === id ? { ...p, ...patch } : p));
      saveProfiles(next);
      return next;
    });
    setProfile((prev) => (prev.id === id ? { ...prev, ...patch } : prev));
  }, []);

  /**
   * プロフィールを一覧から外す。
   * 保存された下書きや素材はそのまま残す（消すと取り返せないため）。
   * 同じ名前で作り直しても中身は戻らない（id が変わるため）ことは画面側で断る。
   */
  const removeProfile = useCallback((id: string) => {
    setProfiles((prev) => {
      const next = prev.filter((p) => p.id !== id);
      saveProfiles(next);
      return next;
    });
  }, []);

  const resetShortcuts = useCallback(() => {
    setSettings((prev) => ({ ...prev, shortcuts: { ...DEFAULT_SHORTCUTS } }));
  }, []);

  const updatePanels = useCallback((patch: Partial<PanelLayout>) => {
    setSettings((prev) => ({ ...prev, panels: sanitizePanels({ ...prev.panels, ...patch }) }));
  }, []);

  const resetPanels = useCallback(() => {
    // DEFAULT_PANELS をそのまま入れると id を使い回してしまうので、作り直す。
    setSettings((prev) => ({ ...prev, panels: sanitizePanels({ ...DEFAULT_PANELS, slots: undefined }) }));
  }, []);

  const addTemplate = useCallback<AppApi['addTemplate']>((template) => {
    const created = { ...template, id: uid('tpl'), createdAt: Date.now() } as Template;
    setTemplates((prev) => [created, ...prev]);
    return created;
  }, []);

  const removeTemplate = useCallback((id: string) => {
    setTemplates((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const renameTemplate = useCallback((id: string, name: string) => {
    setTemplates((prev) => prev.map((t) => (t.id === id ? { ...t, name } : t)));
  }, []);

  const updateTextTemplate = useCallback((id: string, text: TextProps) => {
    setTemplates((prev) => prev.map((t) => (t.id === id && t.kind === 'text' ? { ...t, text } : t)));
  }, []);

  const replaceTemplate = useCallback((id: string, template: NewTemplate) => {
    setTemplates((prev) => prev.map((t) => (t.id === id ? ({ ...template, id, createdAt: t.createdAt } as Template) : t)));
  }, []);

  const personalBase = useMemo(() => personalBaseFor(mediaRoots, profile.folder), [mediaRoots, profile.folder]);

  const value = useMemo<AppApi>(
    () => ({
      settings,
      updateSettings,
      resetShortcuts,
      updatePanels,
      resetPanels,
      templates,
      addTemplate,
      replaceTemplate,
      removeTemplate,
      renameTemplate,
      updateTextTemplate,
      dictionary,
      learnWord,
      removeWord,
      recordHits,
      profile,
      profiles,
      switchProfile,
      addProfile,
      updateProfile,
      removeProfile,
      mediaRoots,
      updateMediaRoots,
      personalBase,
    }),
    [
      settings,
      updateSettings,
      resetShortcuts,
      updatePanels,
      resetPanels,
      templates,
      addTemplate,
      replaceTemplate,
      removeTemplate,
      renameTemplate,
      updateTextTemplate,
      dictionary,
      learnWord,
      removeWord,
      recordHits,
      profile,
      profiles,
      switchProfile,
      addProfile,
      updateProfile,
      removeProfile,
      mediaRoots,
      updateMediaRoots,
      personalBase,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppApi {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('AppProvider の外側で useApp が呼ばれました');
  return ctx;
}

/** KeyboardEvent を 'mod+shift+KeyZ' 形式にする。 */
export function shortcutFromEvent(event: KeyboardEvent): string {
  const parts: string[] = [];
  if (event.metaKey || event.ctrlKey) parts.push('mod');
  if (event.shiftKey) parts.push('shift');
  if (event.altKey) parts.push('alt');
  parts.push(event.code);
  return parts.join('+');
}

export function shortcutLabel(value: string): string {
  return value
    .replace('mod', 'Ctrl/⌘')
    .replace('shift', 'Shift')
    .replace('alt', 'Alt')
    .replace('Key', '')
    .replace('Digit', '')
    .replace('Equal', '+')
    .replace('Minus', '-')
    .replace('Arrow', '')
    .replace(/\+/g, ' + ')
    .replace('Ctrl/⌘ + ', 'Ctrl/⌘+');
}

/** ボタンの説明（title）に添える、いまの割り当てのキー。例: `（C）`。 */
export function useShortcutHint(): (action: ShortcutAction) => string {
  const { shortcuts } = useApp().settings;
  return (action) => `（${shortcutLabel(shortcuts[action])}）`;
}
