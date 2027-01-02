/**
 * Project > Sequence > Track > Clip のデータモデル。
 * ここにあるものは全て JSON 化できる（履歴・テンプレート・保存に載せられる）。
 * 素材ファイルの実体は mediaRegistry 側が持ち、Clip は mediaId で参照するだけ。
 */

export type AspectKey = '9:16' | '1:1' | '4:5' | '16:9';

export interface AspectPreset {
  key: AspectKey;
  label: string;
  hint: string;
  width: number;
  height: number;
}

export const ASPECT_PRESETS: AspectPreset[] = [
  { key: '9:16', label: '9:16', hint: 'TikTok / Reels / Shorts', width: 1080, height: 1920 },
  { key: '1:1', label: '1:1', hint: 'フィード投稿', width: 1080, height: 1080 },
  { key: '4:5', label: '4:5', hint: 'Instagram 縦フィード', width: 1080, height: 1350 },
  { key: '16:9', label: '16:9', hint: '横型 / YouTube', width: 1920, height: 1080 },
];

export type TrackKind = 'video' | 'audio' | 'text';

export interface Track {
  id: string;
  kind: TrackKind;
  /** V1 / A1 / T1 のような表示名。 */
  name: string;
  muted: boolean;
  hidden: boolean;
  locked: boolean;
}

export type EffectType =
  | 'brightness'
  | 'contrast'
  | 'saturate'
  | 'grayscale'
  | 'sepia'
  | 'hueRotate'
  | 'blur'
  | 'invert'
  // ここから下は「動き」。色ではなく、絵の大きさ・位置・周りの暗さを変える。
  | 'zoom'
  | 'shake'
  | 'vignette';

/** 動きのエフェクト（色のフィルタではないもの）。 */
export const MOTION_EFFECTS: EffectType[] = ['zoom', 'shake', 'vignette'];

export interface Effect {
  id: string;
  type: EffectType;
  /** 0〜1 の強さ。意味はエフェクトごとに解釈する。 */
  intensity: number;
  /**
   * 時間の効かせ方。無ければクリップ全体に一定で掛かる（古い保存ファイルと同じ）。
   * 中身は `model/effects.ts` の `EffectTiming`。
   */
  timing?: import('./effects').EffectTiming | null;
  /** 強さのキーフレーム（`model/keyframes.ts`）。あれば `intensity` と `timing` の代わりに使う。 */
  keys?: import('./keyframes').Key[];
}

export interface Crop {
  enabled: boolean;
  /** 元映像の切り抜き範囲（0〜1）。 */
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  /** 出力画面上の配置（0〜1）。 */
  dx: number;
  dy: number;
  dw: number;
  dh: number;
  /**
   * 出力側の枠（dx〜dh）を動かさず、切り抜く範囲だけを選ぶ。3 分割の帯のように、置き場所が決まっているクリップで使う。
   * 範囲指定のときは元の絵を**まるごと画面に収めて**見せ、枠の形は出力の枠と同じ比に固定する（絵が伸びないように）。
   */
  keepDest?: boolean;
}

export interface BgBlur {
  enabled: boolean;
  /** 画面幅に対するぼかし半径の比（0.01 = 1%）。 */
  strength: number;
  /** 背面を少し寄せて端の欠けを防ぐ。 */
  zoom: number;
}

export type TransitionType = 'none' | 'dissolve' | 'fade' | 'slide' | 'wipe' | 'flash';

export interface Transition {
  type: TransitionType;
  duration: number;
}

export type TextAlign = 'left' | 'center' | 'right';
export type TextAnimation =
  | 'none'
  | 'fade'
  | 'rise'
  | 'pop'
  | 'stretch'
  | 'slideUp'
  | 'slideDown'
  | 'slideLeft'
  | 'slideRight'
  | 'zoom'
  | 'bounce'
  | 'typewriter'
  | 'wipe'
  | 'shake'
  /** 自分で作った動き。中身は `TextProps.motion`。 */
  | 'custom';

/**
 * テロップの役割。字幕なし版を書き出すときに、消すものと残すものを分ける。
 * 既定は 'caption'（消える側）。タイトルや飾りは 'design' にして残す。
 */
export type TextRole = 'caption' | 'design';

/** 幅の合わせ方。'wrap' は幅で折り返す、'shrink' は改行を守って文字を縮める。 */
export type TextFit = 'wrap' | 'shrink';

/**
 * テロップの後ろに敷く台紙。
 *
 * 「視聴者のコメントを札にして見せる」ような、文字だけでは足りない見せ方のためのもの。
 * 別の種類のクリップにせず、テロップの装いとして持たせている。こうしておくと
 * 置き場所・入場の動き・字幕なし版での扱いが、ふつうのテロップとそのまま同じになる。
 *
 * 印（アイコン）の名前は `engine/cardIcons.ts` のもの。ここで型を絞らないのは、
 * データの層（このファイル）が描画の層に依存しないようにするため。
 */
export interface TextFrame {
  /** 台紙の色。 */
  background: string;
  /** 枠の色と太さ（プロジェクト幅 1080 を基準にした px）。 */
  borderColor: string;
  borderWidth: number;
  /** 角の丸み。 */
  radius: number;
  /** 見出しの帯。空文字なら帯そのものを出さない。 */
  heading: string;
  headingColor: string;
  headingBackground: string;
  /** 見出しの左右に置く印。null なら置かない。 */
  iconLeft: string | null;
  iconRight: string | null;
  /** 台紙の影。 */
  shadow: number;
}

export const DEFAULT_TEXT_FRAME: TextFrame = {
  background: '#ffffff',
  borderColor: '#2f80ed',
  borderWidth: 6,
  radius: 28,
  heading: '',
  headingColor: '#1e4fa3',
  headingBackground: '#e3efff',
  iconLeft: null,
  iconRight: null,
  shadow: 24,
};

export interface TextProps {
  content: string;
  fontFamily: string;
  /** プロジェクト幅 1080 を基準にした px。 */
  fontSize: number;
  weight: number;
  color: string;
  strokeColor: string;
  strokeWidth: number;
  bgColor: string;
  bgOpacity: number;
  shadow: number;
  align: TextAlign;
  lineHeight: number;
  letterSpacing: number;
  /** 0〜1。折り返し幅の画面比。 */
  maxWidth: number;
  animation: TextAnimation;
  animationDuration: number;
  /** `animation` が 'custom' のときの動き（素材加工の画面で作る）。 */
  motion?: import('./textMotion').TextMotion | null;
  /**
   * 外側の縁。内側（strokeColor）のさらに外に重ねる。
   * 「本文の色 → 白 → 黒」のような 3 層の縁取りを作るために要る。
   * 古い保存ファイルには無いので、読む側は未定義を 0 として扱うこと。
   */
  strokeColor2?: string;
  strokeWidth2?: number;
  /**
   * 影を下へずらす量（px）。
   * 縁と影が同じ中心に揃っていると、文字のまわりに均等な輪ができて
   * 「機械が付けた縁」に見える。下へずらすと、板に置いた影に見える。
   * 未定義のときは影のぼかしの 1/4（＝これまでの見た目）。
   */
  shadowY?: number;
  /** 影の色。未定義なら半透明の黒（これまでの見た目）。濃い色にしてぼかしを 0 にすると、厚みに見える。 */
  shadowColor?: string;
  /**
   * 文字の下側の色。入れると、`color`（上）からこの色（下）へ縦になだらかに変わる。
   * 1 色のべた塗りより、光が当たっているように見える。未定義なら 1 色。
   */
  color2?: string;
  /** 既定は 'wrap'。未定義でも同じ。 */
  fit?: TextFit;
  /** 既定は 'caption'。未定義でも同じ。 */
  role?: TextRole;
  /** 台紙。null / 未定義なら文字だけを描く。 */
  frame?: TextFrame | null;
  /**
   * 誰のセリフか。話者ごとに色を変えるときの覚え書きで、描画には使わない
   *（色は `color` に入る）。手本として印を付けた行も、これで覚えておく。
   */
  speaker?: string | null;
  /**
   * 声で振り分けたとき、どちらの人か決めきれなかった行の「たぶんこちら」。
   * 入っている行は、色を付けずに置いてある（推測で色を付けない）。人が話者を決めたら消す。
   */
  speakerGuess?: string | null;
}

/**
 * `nest` は、ほかのクリップをまとめて 1 本にしたもの（Premiere のネストと同じ）。中身は `nested` に持ち、
 * ダブルクリックで中に入って編集する。再生・書き出しの前に `flattenNests`（nest.ts）で展開してから使う。
 */
export type ClipKind = 'video' | 'image' | 'audio' | 'text' | 'nest';

export interface Clip {
  id: string;
  trackId: string;
  kind: ClipKind;
  mediaId: string | null;
  /** タイムライン上の開始位置と尺（秒）。 */
  start: number;
  duration: number;
  /** 素材内のイン点（秒）。素材のアウト点は sourceIn + duration * speed。 */
  sourceIn: number;
  speed: number;
  volume: number;
  muted: boolean;
  loop: boolean;
  opacity: number;
  scale: number;
  x: number;
  y: number;
  rotate: number;
  fit: 'cover' | 'contain';
  bgBlur: BgBlur;
  crop: Crop;
  effects: Effect[];
  fadeIn: number;
  fadeOut: number;
  /** 直前のクリップとの継ぎ目に置く切り替え効果。 */
  transitionIn: Transition;
  text: TextProps | null;
  /**
   * 映像と音のつなぎ。動画を置くと、映像（映像レーン）と音（音声レーン）の 2 本に分かれ、同じ値を持つ。
   * つないだ 2 本は、移動・長さ・分割・削除がそろって動く（`links.ts`）。映像の側は音を鳴らさない（muted）。
   * 未定義ならつながっていない（古い保存ファイルもこれ）。
   */
  linkId?: string;
  /** まとめたクリップ（kind が 'nest'）の中身。中のクリップの時刻は、中身の頭を 0 とした秒。 */
  nested?: Sequence;
  /** まとめたクリップの名前（タイムラインに出す）。 */
  name?: string;
  /** テロップの水平比率（1 で元の形）。無ければ縦横比を固定。 */
  ratio?: number;
  /** テロップを回す・伸び縮みさせる中心（文字の塊の中央からのずれ。塊の大きさに対する割合）。 */
  anchor?: { x: number; y: number };
  /** テロップのキーフレーム（`model/keyframes.ts`）。 */
  keys?: import('./keyframes').PoseTracks;
}

/** タイムラインの印（`model/markers.ts`）。 */
export interface Marker {
  id: string;
  /** 秒（シーケンスの頭から）。 */
  time: number;
  label: string;
  /** 印の種類。`check` は「確かめてほしい所」（おまかせ下書きなどが付ける）。 */
  kind?: 'note' | 'peak' | 'check';
}

export interface Sequence {
  fps: number;
  aspect: AspectKey;
  width: number;
  height: number;
  background: string;
  tracks: Track[];
  clips: Clip[];
  /** 印。古い保存ファイルには無い。 */
  markers?: Marker[];
}

export interface Project {
  /** 棚（作品の一覧）の中での名札。古い保存・もらったファイルには無いので、開くときに付ける。 */
  id?: string;
  name: string;
  sequence: Sequence;
}

/**
 * クロップの初期値は「全体を切り抜いて元の場所に置く」＝見た目そのまま。
 * 実際に入れるときは renderer の defaultCrop() が画角に合わせて置き直す。
 */
export const DEFAULT_CROP: Crop = {
  enabled: false,
  sx: 0,
  sy: 0,
  sw: 1,
  sh: 1,
  dx: 0,
  dy: 0,
  dw: 1,
  dh: 1,
};

export const DEFAULT_BG_BLUR: BgBlur = { enabled: false, strength: 0.05, zoom: 1.15 };

export const EFFECT_META: Record<EffectType, { label: string; unit: string; def: number }> = {
  brightness: { label: '明るさ', unit: '', def: 0.6 },
  contrast: { label: 'コントラスト', unit: '', def: 0.6 },
  saturate: { label: '彩度', unit: '', def: 0.7 },
  grayscale: { label: 'モノクロ', unit: '', def: 1 },
  sepia: { label: 'セピア', unit: '', def: 0.6 },
  hueRotate: { label: '色相', unit: '°', def: 0.3 },
  blur: { label: 'ぼかし', unit: '', def: 0.2 },
  invert: { label: '反転', unit: '', def: 1 },
  zoom: { label: '寄る（ズーム）', unit: '', def: 0.3 },
  shake: { label: '揺らす', unit: '', def: 0.4 },
  vignette: { label: '周りを暗く', unit: '', def: 0.6 },
};

/** `plain` は見たままを言った名前、`label` は元の呼び名。画面には両方を並べる。 */
export const TRANSITION_META: Record<TransitionType, { label: string; plain: string; hint: string }> = {
  none: { label: 'なし', plain: 'なし', hint: 'そのまま次の場面に切り替わります。' },
  dissolve: { label: 'ディゾルブ', plain: '重ねて切り替え', hint: '前の場面に次の場面が重なりながら、ゆっくり入れ替わります。' },
  fade: { label: 'フェード', plain: '暗転して切り替え', hint: '一度暗くなってから、次の場面が出てきます。' },
  slide: { label: 'スライド', plain: '横へ押し出す', hint: '次の場面が右から入ってきて、前の場面を左へ押し出します。' },
  wipe: { label: 'ワイプ', plain: '端から拭き取る', hint: '左から右へ線が走るように、次の場面に替わります。' },
  flash: { label: 'フラッシュ', plain: '白く光って切り替え', hint: '一瞬白く光って、次の場面に替わります。' },
};

/** エフェクトが何をするか、ひとことで。 */
export const EFFECT_HINTS: Record<EffectType, string> = {
  brightness: '絵を明るく、または暗くします。',
  contrast: '明るい所と暗い所の差を、強く、または弱くします。',
  saturate: '色を鮮やかに、または淡くします。',
  grayscale: '白黒にします。',
  sepia: '古い写真のような茶色の色味にします。',
  hueRotate: '色あいを回します（赤 → 緑 → 青 …）。',
  blur: '絵をぼかします。',
  invert: '色を反転します（ネガのように）。',
  zoom: '絵を大きくして、真ん中へ寄ります。',
  shake: '絵を細かく揺らします（驚き・ツッコミに）。',
  vignette: '絵の周りを暗くして、真ん中に目を集めます。',
};

/** 話者の名札。いまは 2 人まで。 */
export const SPEAKERS = ['1', '2'] as const;
export type SpeakerId = (typeof SPEAKERS)[number];

export const TEXT_ROLE_LABELS: Record<TextRole, string> = {
  caption: '字幕（話している言葉）',
  design: 'タイトル・飾り',
};

export const TEXT_FIT_LABELS: Record<TextFit, string> = {
  wrap: '幅で折り返す',
  shrink: '改行を守って縮める',
};

export const TEXT_ANIMATION_LABELS: Record<TextAnimation, string> = {
  none: 'なし',
  fade: 'フェード',
  rise: 'ふわっと',
  pop: 'ポップ',
  stretch: 'ぷるん',
  slideUp: '下から',
  slideDown: '上から',
  slideLeft: '右から',
  slideRight: '左から',
  zoom: 'ズーム',
  bounce: 'バウンス',
  typewriter: 'タイプライター',
  wipe: 'ワイプ',
  shake: 'ブレ',
  custom: '自分の動き',
};

/**
 * テロップ本文の中で、アップロードした画像を「絵文字」として参照するときの書式。
 * 通常の文字と地続きの1つの文字列として扱えるよう、content の中に埋め込む
 * トークンとして表現する（挿入・削除は普通の文字入力と同じくテキストエリアで完結する）。
 */
const EMOJI_TOKEN_RE = /\{\{emoji:([A-Za-z0-9_-]+)\}\}/g;

export function emojiToken(mediaId: string): string {
  return `{{emoji:${mediaId}}}`;
}

export type ContentSegment = { text: string } | { emoji: string };

/** content を「テキストの断片」と「絵文字参照」が交互に並ぶ列に分解する。 */
export function splitTextContent(content: string): ContentSegment[] {
  const out: ContentSegment[] = [];
  let last = 0;
  for (const m of content.matchAll(EMOJI_TOKEN_RE)) {
    const index = m.index ?? 0;
    if (index > last) out.push({ text: content.slice(last, index) });
    out.push({ emoji: m[1] });
    last = index + m[0].length;
  }
  if (last < content.length) out.push({ text: content.slice(last) });
  return out;
}

/** タイプライター演出用。絵文字は1文字ぶんとして数える。 */
export function contentAtomCount(segments: ContentSegment[]): number {
  return segments.reduce((n, s) => n + ('emoji' in s ? 1 : s.text.length), 0);
}

/** タイプライター演出用。絵文字が欠けて見えないよう、絵文字単位でしか切らない。 */
export function truncateAtoms(segments: ContentSegment[], count: number): ContentSegment[] {
  let remaining = Math.max(0, count);
  const out: ContentSegment[] = [];
  for (const seg of segments) {
    if (remaining <= 0) break;
    if ('emoji' in seg) {
      out.push(seg);
      remaining -= 1;
    } else if (seg.text.length <= remaining) {
      out.push(seg);
      remaining -= seg.text.length;
    } else {
      out.push({ text: seg.text.slice(0, remaining) });
      remaining = 0;
    }
  }
  return out;
}

/** 一覧のラベルなど、絵文字トークンをそのまま出したくない場所での短い表示用。 */
export function previewText(content: string): string {
  return content.replace(EMOJI_TOKEN_RE, '[画像]');
}

export function clipEnd(clip: Clip): number {
  return clip.start + clip.duration;
}

/** 素材内の再生位置。 */
export function sourceTimeAt(clip: Clip, time: number): number {
  return clip.sourceIn + Math.max(0, time - clip.start) * (clip.speed || 1);
}
