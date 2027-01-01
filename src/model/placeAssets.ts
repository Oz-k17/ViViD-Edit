/**
 * 選んだ素材を、タイムラインの頭から並べる（「はじめかた」の「動画を選ぶ」）。
 *
 * 映像と音は、つないで別々の段に置く。**動画の音と同じ段に BGM を置かない**。
 * 以前は BGM も音の 1 段目に置いていたので、そこにある動画の音を上書きし、つないだ映像ごと、
 * 曲の長さぶん動画の頭が消えていた（2027-01-01 に見つけた）。
 */

import { clipFromAsset } from './factory';
import { placeWithSound } from './links';
import { adoptSourceFps, tracksOf } from './ops';
import { appendTrack } from './tracks';
import { clipEnd, type Sequence } from './types';

export interface PlaceableAsset {
  id: string;
  kind: 'video' | 'image' | 'audio';
  duration: number;
  fps?: number;
}

export function placeAssets(sequence: Sequence, assets: PlaceableAsset[], hasSound: (mediaId: string | null) => boolean): Sequence {
  let next = sequence;
  const line = (group: PlaceableAsset[], trackId: string) => {
    let at = 0;
    return group.map((asset) => {
      const clip = clipFromAsset(asset, trackId, at);
      at = clipEnd(clip);
      return clip;
    });
  };
  const pictures = assets.filter((a) => a.kind !== 'audio');
  const video = tracksOf(next, 'video')[0];
  if (pictures.length > 0 && video) next = placeWithSound(adoptSourceFps(next, pictures[0].fps), line(pictures, video.id), false, hasSound);

  const sounds = assets.filter((a) => a.kind === 'audio');
  if (sounds.length > 0) {
    // 何も置いていない段へ。無ければ足す。
    let trackId = tracksOf(next, 'audio').find((t) => !t.locked && !next.clips.some((c) => c.trackId === t.id))?.id;
    if (!trackId) {
      const added = appendTrack(next, 'audio');
      next = added.sequence;
      trackId = added.trackId;
    }
    next = placeWithSound(next, line(sounds, trackId), false, hasSound);
  }
  return next;
}
