/**
 * プロジェクトの棚 — 作品を何本も持っておくための、一覧の情報（計算だけ。読み書きは store/projects.ts）。
 */

import { flattenNests } from './nest';
import { sequenceDuration } from './ops';
import type { Project } from './types';

export interface ProjectMeta {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  /** 長さ（秒）。 */
  seconds: number;
  clips: number;
  /** 一覧に出す絵の素材（いちばん早く映る動画か画像）。無ければ null。 */
  coverMedia: string | null;
}

/** 棚に出す情報を作る。`previous` があれば、作った日時を引き継ぐ。 */
export function metaOf(project: Project & { id: string }, now: number, previous?: ProjectMeta | null): ProjectMeta {
  const flat = flattenNests(project.sequence);
  const cover = flat.clips
    .filter((c) => (c.kind === 'video' || c.kind === 'image') && c.mediaId)
    // 同じ時刻なら、大きく映っているもの（3 分割なら本編の帯）を選ぶ。
    .sort((a, b) => a.start - b.start || (b.crop.enabled ? b.crop.dh : 1) - (a.crop.enabled ? a.crop.dh : 1))[0];
  return {
    id: project.id,
    name: project.name,
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
    seconds: sequenceDuration(project.sequence),
    clips: project.sequence.clips.length,
    coverMedia: cover?.mediaId ?? null,
  };
}

/** 新しいものが先。 */
export function sortShelf(list: ProjectMeta[]): ProjectMeta[] {
  return [...list].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** もうある名前とぶつからない名前（「動画」「動画 2」「動画 3」…）。 */
export function freeName(base: string, taken: string[]): string {
  const stem = base.trim() || 'ショート動画';
  if (!taken.includes(stem)) return stem;
  for (let n = 2; ; n += 1) if (!taken.includes(`${stem} ${n}`)) return `${stem} ${n}`;
}

/** 「さっき」「3 時間前」「12/29 21:05」。 */
export function whenLabel(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60000);
  if (minutes < 1) return 'さっき';
  if (minutes < 60) return `${minutes} 分前`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 時間前`;
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.getFullYear() === new Date(now).getFullYear() ? day : `${d.getFullYear()}/${day}`;
}
