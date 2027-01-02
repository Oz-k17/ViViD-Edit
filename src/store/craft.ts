/**
 * 素材加工の画面を、編集画面から「これを直す」で開くときの受け渡し。
 * 最後に見ていた欄も覚えておく（ページを行き来しても、同じ欄が開く）。
 */

import type { EffectPart } from '../model/effectSet';
import type { TextMotion } from '../model/textMotion';
import type { TextProps } from '../model/types';
import { navigate } from '../router';

export type CraftTab = 'style' | 'motion' | 'effect';

export interface CraftSeed {
  motion?: { motion: TextMotion; duration: number; text: TextProps };
  effects?: EffectPart[];
}

let tab: CraftTab = 'style';
let seed: CraftSeed = {};

export const craftTab = () => tab;
export const rememberCraftTab = (next: CraftTab) => {
  tab = next;
};

/** 開いたときの中身（読むだけ。使い終わったら clearCraftSeed）。 */
export const craftSeed = () => seed;
export const clearCraftSeed = () => {
  seed = {};
};

export function openCraft(next: CraftTab, from: CraftSeed = {}) {
  tab = next;
  seed = from;
  navigate('/craft');
}
