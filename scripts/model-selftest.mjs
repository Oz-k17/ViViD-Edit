/**
 * 画面に依存しない所（折り返し・寸法・振り分け）を、ブラウザ無しで確かめる。
 *
 *   npm run test:model
 *
 * 折り返しは幅の測り方を差し替えられるので、ここでは「1 文字 = 1」として測る。
 * 実際の描画幅とは違うが、**どこで切るかの規則**はこれで十分試せる。
 * 壊れていれば終了コード 1 で落ちる。
 */

const { wrapJapanese, canBreakAt, breakScore } = await import('../src/engine/linebreak.ts');

/** 全角も半角も 1 文字 1 として数える測り方。 */
const mono = (s) => [...s].length;
const wrap = (text, width, opts = {}) => wrapJapanese(text, { measure: mono, maxWidth: width, ...opts });

const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok, detail });
const eq = (name, got, want) =>
  check(name, JSON.stringify(got) === JSON.stringify(want), `得たもの ${JSON.stringify(got)} / 欲しいもの ${JSON.stringify(want)}`);

// ---- 意味の切れ目で折る ----
eq('「から」のあとで切る', wrap('英語どこから喋れるの', 9), ['英語どこから', '喋れるの']);
eq('助詞「は」のあとで切る', wrap('自動翻訳は結構すごい', 7), ['自動翻訳は', '結構すごい']);
eq('読点のあとで切る', wrap('そうだね、たぶんそう', 6), ['そうだね、', 'たぶんそう']);
eq('平仮名の途中では切らない', wrap('自動翻訳できるぐらいには英語喋れるの', 9), [
  '自動翻訳',
  'できるぐらいには',
  '英語喋れるの',
]);

// ---- 禁則 ----
{
  const lines = wrap('そうだね、たぶんそうだと思う', 4);
  check('行頭に読点を送らない', lines.every((l) => !/^[、。！？]/.test(l)), lines.join(' / '));
}
{
  const lines = wrap('ちょっとまってっていうか', 5);
  check('行頭に小書きの文字を送らない', lines.every((l) => !/^[っゃゅょぁぃぅぇぉー]/.test(l)), lines.join(' / '));
}
check('閉じ括弧は行頭に来られない', canBreakAt('あ」い', 1) === false);
check('開き括弧は行末に置けない', canBreakAt('あ「い', 2) === false);

// ---- 空白 ----
eq('空白で切る', wrap('hello world foo', 11), ['hello world', 'foo']);
check('空白の切れ目が助詞より強い', breakScore('あ い', 1) > breakScore('あはい', 2));

// ---- 収まるときはそのまま ----
eq('幅に収まるなら切らない', wrap('みじかい', 10), ['みじかい']);
eq('空文字', wrap('', 10), ['']);

// ---- 進まなくならないこと ----
{
  const lines = wrap('ーーーーーーーーーー', 3);
  check('切れ目が無くても必ず進む', lines.length >= 2 && lines.join('') === 'ーーーーーーーーーー', lines.join(' / '));
}
{
  const lines = wrap('あ'.repeat(200), 7);
  check('長い文字列でも止まらない', lines.length === Math.ceil(200 / 7), `${lines.length} 行`);
}
{
  // 1 文字でも幅を超えるとき（文字が大きすぎる場合）。無限に回らないことだけ見る。
  const lines = wrapJapanese('あいう', { measure: () => 99, maxWidth: 10 });
  check('1 文字で溢れても止まらない', lines.length === 3, lines.join(' / '));
}

// ---- 戻りすぎない ----
{
  // 「は」が行のごく手前にあるとき、そこまで戻ると行が極端に短くなる。
  const lines = wrap('はあああああああああ', 9);
  check('切れ目が手前すぎるときは戻らない', lines[0].length >= 5, lines.join(' / '));
}

// ---- 字幕なし版の作り方 ----
{
  const { withoutCaptions, captionCount } = await import('../src/model/captions.ts');
  const textClip = (id, role) => ({ id, kind: 'text', text: role ? { role } : {} });
  const sequence = {
    clips: [
      textClip('caption', 'caption'),
      textClip('old'), // 古い保存ファイル。role が無いものは字幕とみなす
      textClip('title', 'design'),
      { id: 'movie', kind: 'video', text: null },
    ],
  };
  const left = withoutCaptions(sequence).clips.map((c) => c.id);
  eq('字幕なし版に残るもの', left, ['title', 'movie']);
  check('字幕の数を数えられる', captionCount(sequence) === 2, String(captionCount(sequence)));
  check('元のシーケンスは変えない', sequence.clips.length === 4);
}

// ---- 3 分割の寸法 ----
{
  const { goldenBands, coverSource, bandCrop } = await import('../src/model/layout.ts');

  const b = goldenBands(1920);
  eq('1920 を黄金比で割る', [b.top.h, b.middle.h, b.bottom.h], [366, 960, 594]);
  check('3 つの合計が元の高さと一致する', b.top.h + b.middle.h + b.bottom.h === 1920);
  check('帯が隙間なく並ぶ', b.middle.y === b.top.h && b.bottom.y === b.top.h + b.middle.h);
  for (const h of [1080, 1350, 1920, 1000]) {
    const g = goldenBands(h);
    check(`高さ ${h} でも合計が合う`, g.top.h + g.middle.h + g.bottom.h === h);
    check(`高さ ${h} でも偶数`, g.top.h % 2 === 0 && g.middle.h % 2 === 0 && g.bottom.h % 2 === 0);
  }

  const media = { width: 1920, height: 1080 };
  const mid = coverSource(media, 1080 / 960);
  check('比のとおりに切り出す', Math.abs((mid.sw * 1920) / (mid.sh * 1080) - 1080 / 960) < 1e-9);
  check('高さいっぱいを使う', Math.abs(mid.sh - 1) < 1e-9, String(mid.sh));
  check('左右の余りが同じ', Math.abs(mid.sx - (1 - mid.sw - mid.sx)) < 1e-9);

  const zoomed = coverSource(media, 1080 / 594, 4);
  check('寄せると枠が小さくなる', zoomed.sw < coverSource(media, 1080 / 594).sw / 3.9);
  check('寄せても中心は同じ', Math.abs(zoomed.sx + zoomed.sw / 2 - 0.5) < 1e-9);

  const crop = bandCrop(mid, b.middle);
  check('帯いっぱいに置く', crop.enabled && crop.dx === 0 && crop.dw === 1);
  check('置き場所は帯のとおり', Math.abs(crop.dy - 366 / 1920) < 1e-9 && Math.abs(crop.dh - 960 / 1920) < 1e-9);
  check('帯の置き場所は固定にしてある（範囲を選び直しても帯から動かない）', crop.keepDest === true);
}

// ---- 3 分割の組み上がり ----
{
  const { buildThreeBand } = await import('../src/model/threeBand.ts');
  const { createSequence, baseClip } = await import('../src/model/factory.ts');

  const sequence = createSequence(); // 1080x1920 / V1 V2 T1 A1 A2
  const track = sequence.tracks.find((t) => t.kind === 'video');
  const source = {
    ...baseClip('video', track.id),
    mediaId: 'media1',
    start: 2,
    duration: 7,
    sourceIn: 1.5,
    volume: 0.8,
  };
  const before = { ...sequence, clips: [source] };
  const after = buildThreeBand(before, source, { width: 1920, height: 1080 });

  check('元のクリップは残らない', !after.clips.some((c) => c.id === source.id));
  const videos = after.clips.filter((c) => c.kind === 'video');
  check('映像は 3 本になる', videos.length === 3, String(videos.length));
  check('映像トラックが 3 本ある', after.tracks.filter((t) => t.kind === 'video').length === 3);
  check('3 本とも別のトラック', new Set(videos.map((c) => c.trackId)).size === 3);
  check('時間は元のまま', videos.every((c) => c.start === 2 && c.duration === 7 && c.sourceIn === 1.5));
  check('同じ素材を見ている', videos.every((c) => c.mediaId === 'media1'));
  check('音が鳴るのは 1 本だけ', videos.filter((c) => !c.muted).length === 1, String(videos.filter((c) => !c.muted).length));

  // 帯が隙間なく画面を埋めているか（置き場所の高さの合計が 1）
  const heights = videos.map((c) => c.crop.dh).sort((a, b) => a - b);
  check('帯の合計が画面いっぱい', Math.abs(heights.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  check('すべて切り抜きが入っている', videos.every((c) => c.crop.enabled && c.crop.dw === 1));
  // 上の帯（いちばん小さい）は、ぼかして暗くしてある
  const top = videos.find((c) => Math.abs(c.crop.dy) < 1e-9);
  check('上の帯はぼかして暗くする', top.effects.length === 2 && top.effects.some((e) => e.type === 'blur'));
  const bottom = videos.reduce((lowest, c) => (c.crop.dy > lowest.crop.dy ? c : lowest));
  check('下の帯は寄せてある', bottom.crop.sw < 0.4, String(bottom.crop.sw));

  // 絵がつぶれないこと＝切り出しの比と置き場所の比が一致する
  for (const c of videos) {
    const srcAspect = (c.crop.sw * 1920) / (c.crop.sh * 1080);
    const dstAspect = (c.crop.dw * 1080) / (c.crop.dh * 1920);
    check(`比が合っている（dy=${c.crop.dy.toFixed(3)}）`, Math.abs(srcAspect - dstAspect) < 1e-6, `${srcAspect} / ${dstAspect}`);
  }

  // 見出しつき
  const titled = buildThreeBand(before, source, { width: 1920, height: 1080 }, {
    titleStyle: { content: '見出し', role: 'design' },
    titleText: 'ただ喋れば\nいいってもんじゃない',
  });
  const title = titled.clips.find((c) => c.kind === 'text');
  check('見出しが作られる', !!title);
  check('見出しの文言が入る', title.text.content === 'ただ喋れば\nいいってもんじゃない');
  check('見出しは上の帯の中に置かれる', Math.abs(title.y - (183 / 1920 - 0.5)) < 0.01, String(title.y));
  check('見出しは字幕なし版でも残る', title.text.role === 'design');
}

// ---- 自分の型（3 分割の切り抜き位置と見出しの体裁を取っておく） ----
{
  const { buildThreeBand } = await import('../src/model/threeBand.ts');
  const { captureKit, fitSourceToAspect } = await import('../src/model/kit.ts');
  const { createSequence, baseClip } = await import('../src/model/factory.ts');

  const sequence = createSequence();
  const track = sequence.tracks.find((t) => t.kind === 'video');
  const source = { ...baseClip('video', track.id), mediaId: 'media1', start: 0, duration: 5 };
  const media = { width: 1920, height: 1080 };
  const built = buildThreeBand({ ...sequence, clips: [source] }, source, media, {
    titleStyle: { content: '見出し', role: 'design', color: '#ff00aa' },
    titleText: '見出し',
  });
  check('組んだ 3 分割から型が取れる', !!captureKit(built, built.clips));
  // 顔の帯を右下へずらした（使う人がクロップで合わせた）ことにする
  const bands = built.clips.filter((c) => c.kind === 'video').sort((a, b) => a.crop.dy - b.crop.dy);
  const moved = { ...bands[2].crop, sx: 1 - bands[2].crop.sw, sy: 1 - bands[2].crop.sh };
  const adjusted = { ...built, clips: built.clips.map((c) => (c.id === bands[2].id ? { ...c, crop: moved } : c)) };
  const kit = captureKit(adjusted, adjusted.clips);
  check('型は合わせた位置を覚える', Math.abs(kit.bands.bottom.sx - moved.sx) < 1e-9 && Math.abs(kit.bands.bottom.sy - moved.sy) < 1e-9);
  check('型は見出しの体裁を覚える（文言は持たない）', kit.title?.color === '#ff00aa' && !('content' in kit.title));
  check('帯が足りなければ型にならない', captureKit(adjusted, adjusted.clips.filter((c) => c.id !== bands[0].id)) === null);
  check('帯でない映像だけなら型にならない', captureKit(sequence, [source]) === null);

  // 次の録画に型を当てる
  const next = { ...baseClip('video', track.id), mediaId: 'media2', start: 0, duration: 5 };
  const again = buildThreeBand({ ...sequence, clips: [next] }, next, media, { sources: kit.bands });
  const face = again.clips.filter((c) => c.kind === 'video').sort((a, b) => a.crop.dy - b.crop.dy)[2];
  check('型で組むと同じ位置に切り抜かれる', Math.abs(face.crop.sx - moved.sx) < 1e-9 && Math.abs(face.crop.sy - moved.sy) < 1e-9);

  // 解像度が違う録画（4:3）でも、絵はつぶれない
  const square = { width: 1440, height: 1080 };
  const other = buildThreeBand({ ...sequence, clips: [next] }, next, square, { sources: kit.bands });
  for (const c of other.clips.filter((c) => c.kind === 'video')) {
    const srcAspect = (c.crop.sw * square.width) / (c.crop.sh * square.height);
    const dstAspect = (c.crop.dw * 1080) / (c.crop.dh * 1920);
    check(`違う解像度でも比が合う（dy=${c.crop.dy.toFixed(3)}）`, Math.abs(srcAspect - dstAspect) < 1e-6, `${srcAspect} / ${dstAspect}`);
    check(`違う解像度でも素材からはみ出さない（dy=${c.crop.dy.toFixed(3)}）`,
      c.crop.sx >= -1e-9 && c.crop.sy >= -1e-9 && c.crop.sx + c.crop.sw <= 1 + 1e-9 && c.crop.sy + c.crop.sh <= 1 + 1e-9);
  }
  const fourThreeFace = other.clips.filter((c) => c.kind === 'video').sort((a, b) => a.crop.dy - b.crop.dy)[2];
  check('隅に合わせた顔は、違う解像度でも隅のまま', Math.abs(fourThreeFace.crop.sx + fourThreeFace.crop.sw - 1) < 1e-9 && Math.abs(fourThreeFace.crop.sy + fourThreeFace.crop.sh - 1) < 1e-9, JSON.stringify(fourThreeFace.crop));
  const mid = fitSourceToAspect({ sx: 0.3, sy: 0.3, sw: 0.2, sh: 0.2 }, square, 1);
  check('端に付いていなければ中心を保つ', Math.abs(mid.sx + mid.sw / 2 - 0.4) < 1e-9 && Math.abs(mid.sy + mid.sh / 2 - 0.4) < 1e-9, JSON.stringify(mid));
  const same = fitSourceToAspect(kit.bands.middle, media, (1080 * 1) / (1920 * bands[1].crop.dh));
  check('同じ解像度なら型のまま', Math.abs(same.sw - kit.bands.middle.sw) < 1e-9 && Math.abs(same.sh - kit.bands.middle.sh) < 1e-6, JSON.stringify(same));
}

// ---- 見た目の書き方 ----
{
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  let depth = 0;
  let broken = false;
  for (const ch of css) {
    if (ch === '{') depth++;
    if (ch === '}' && --depth < 0) broken = true;
  }
  // 閉じ忘れると、そこから後ろの見た目がまるごと効かなくなる（ブラウザは黙って読み飛ばす）。
  check('styles.css の括弧が閉じている', !broken && depth === 0, String(depth));
}

// ---- 確かめリスト ----
{
  const { timelineChecks, audioChecks, visualGaps } = await import('../src/model/checks.ts');
  const { buildThreeBand } = await import('../src/model/threeBand.ts');
  const { createSequence, baseClip, textClip } = await import('../src/model/factory.ts');

  const sequence = createSequence(); // 1080x1920 9:16
  const vt = sequence.tracks.find((t) => t.kind === 'video');
  const tt = sequence.tracks.find((t) => t.kind === 'text');
  const video = (start, duration) => ({ ...baseClip('video', vt.id), mediaId: 'm', start, duration });
  const caption = (start, duration, content, y = 0) => ({ ...textClip(tt.id, start, duration, { content, role: 'caption' }), y });
  // 測り方の代わり: 幅 600・高さ 120 の塊を、clip.y の所に置く
  const measure = (c) => ({ x: (0.5 + c.x) * 1080 - 300, y: (0.5 + c.y) * 1920 - 60, w: 600, h: 120 });
  const kinds = (items) => items.map((i) => i.kind);

  const clean = { ...sequence, clips: [video(0, 10), caption(1, 2, 'こんにちは')] };
  check('穴の無い作品は何も出ない', timelineChecks(clean, measure).length === 0, JSON.stringify(timelineChecks(clean, measure)));

  const fast = { ...sequence, clips: [video(0, 10), caption(1, 0.8, 'とても長い字幕をほんの一瞬だけ出してしまった')] };
  const fastItems = timelineChecks(fast, measure);
  check('速すぎる字幕を見つける', kinds(fastItems).includes('captionFast'));
  check('飛ぶ先は字幕の頭', fastItems.find((i) => i.kind === 'captionFast').time === 1);
  check('短い字幕は、短く出しても速すぎない', !kinds(timelineChecks({ ...sequence, clips: [video(0, 5), caption(1, 0.7, 'はい')] }, measure)).includes('captionFast'));

  const gaps = { ...sequence, clips: [video(0.5, 3), video(4, 3)] };
  check('頭の黒い画面と、間の黒い画面', visualGaps(gaps, 0.04).length === 2);
  check('黒い画面を知らせる', kinds(timelineChecks(gaps, measure)).filter((k) => k === 'gap').length === 2);
  const tail = { ...sequence, clips: [video(0, 3), caption(2, 3, '最後まで')] };
  check('映像が終わったあと文字だけ残るのも黒い画面', kinds(timelineChecks(tail, measure)).includes('gap'));

  const zone = { ...sequence, clips: [video(0, 5), caption(1, 2, '下のほう', 0.45)] };
  check('サービスのボタンに隠れる所を知らせる', kinds(timelineChecks(zone, measure)).includes('safeZone'));
  check('横長ではサービスの隠れる所を見ない', !kinds(timelineChecks({ ...zone, aspect: '16:9' }, measure)).includes('safeZone'));
  const off = { ...sequence, clips: [video(0, 5), { ...caption(1, 2, 'はみ出す'), x: 0.4 }] };
  check('画面からはみ出した文字', kinds(timelineChecks(off, measure)).includes('offscreen'));

  const stacked = { ...sequence, clips: [video(0, 5), caption(1, 2, 'ひとつめ'), { ...caption(2, 2, 'ふたつめ'), trackId: tt.id + 'x' }] };
  stacked.tracks = [...sequence.tracks, { ...tt, id: tt.id + 'x' }];
  check('同じ所に重なった字幕', kinds(timelineChecks(stacked, measure)).includes('captionsStacked'));

  const source = video(0, 5);
  const built = buildThreeBand({ ...sequence, clips: [source] }, source, { width: 1920, height: 1080 }, {
    titleStyle: { content: '見出し', role: 'design' },
    titleText: '見出しを入れる',
  });
  const builtItems = timelineChecks(built, measure);
  check('見出しが仮のままなのを知らせる', kinds(builtItems).includes('titlePlaceholder'));
  const onFace = { ...built, clips: [...built.clips, caption(1, 2, '顔の上', 0.35)] };
  check('字幕が顔の帯にかかるのを知らせる', kinds(timelineChecks(onFace, measure)).includes('faceCovered'));
  const onMain = { ...built, clips: [...built.clips, caption(1, 2, '本編の上', 0)] };
  check('本編の帯の字幕は顔にかからない', !kinds(timelineChecks(onMain, measure)).includes('faceCovered'));

  const long = { ...sequence, clips: [video(0, 200)] };
  check('3 分を超える縦長を知らせる', kinds(timelineChecks(long, measure)).includes('tooLong'));
  check('横長なら長さは知らせない', !kinds(timelineChecks({ ...long, aspect: '16:9' }, measure)).includes('tooLong'));
  check('空のテロップを知らせる', kinds(timelineChecks({ ...sequence, clips: [video(0, 5), caption(1, 2, '  ')] }, measure)).includes('emptyText'));

  // 音
  const rate = 8000;
  const wave = (seconds, fn) => Float32Array.from({ length: seconds * rate }, (_, i) => fn(i / rate));
  const voice = (t) => 0.3 * Math.sin(2 * Math.PI * 220 * t);
  const withHole = wave(8, (t) => (t >= 3 && t < 6 ? 0 : voice(t)));
  const holeItems = audioChecks([withHole], rate);
  const hole = holeItems.find((i) => i.kind === 'silence');
  check('長い無音を見つける', !!hole && Math.abs(hole.time - 3) < 0.06, JSON.stringify(holeItems));
  check('短い間は無音にしない', !audioChecks([wave(8, (t) => (t >= 3 && t < 4 ? 0 : voice(t)))], rate).some((i) => i.kind === 'silence'));
  check('頭が静かなのを知らせる', audioChecks([wave(6, (t) => (t < 3.5 ? 0.012 * Math.sin(t * 900) : voice(t)))], rate).some((i) => i.kind === 'quietStart'));
  check('頭から声があれば知らせない', !audioChecks([wave(6, voice)], rate).some((i) => i.kind === 'quietStart'));
  const clipped = wave(6, (t) => Math.max(-1, Math.min(1, (t > 2 && t < 2.2 ? 3 : 1) * voice(t) * (t > 2 && t < 2.2 ? 2 : 1))));
  const clipItems = audioChecks([clipped], rate);
  check('音割れを見つける', clipItems.some((i) => i.kind === 'clipping' && Math.abs(i.time - 2) < 0.05), JSON.stringify(clipItems));
  check('割れていない音は知らせない', !audioChecks([wave(6, voice)], rate).some((i) => i.kind === 'clipping'));
  const manyClips = wave(20, (t) => (Math.floor(t * 2) % 3 === 0 && t % 0.5 < 0.01 ? Math.sign(Math.sin(t * 5000)) : voice(t)));
  const manyItems = audioChecks([manyClips], rate).filter((i) => i.kind === 'clipping');
  check('音割れが多いときは、まとめて知らせる', manyItems.length <= 6 && manyItems.length >= 2, String(manyItems.length));
}

// ---- テンポのつまみ（間を詰める） ----
{
  const { tempoOptions, cutRanges, removeRanges } = await import('../src/model/tempo.ts');
  const { planJetCut } = await import('../src/analysis/audio/silence.ts');
  const { analyzeLoudness } = await import('../src/analysis/audio/loudness.ts');
  const { placeWithSound, partnerOf } = await import('../src/model/links.ts');
  const { createSequence, clipFromAsset, textClip } = await import('../src/model/factory.ts');
  const { tracksOf } = await import('../src/model/ops.ts');

  const loose = tempoOptions(0);
  const tight = tempoOptions(1);
  check('つまみを上げるほど短い間まで詰める', tight.minSilence < loose.minSilence && tight.padding < loose.padding);
  check('きびきびでも語頭・語尾の余白は残す', tight.padding > 0.04 && tight.minSilence >= 0.2);

  // 声 1 秒・間 1.5 秒・声 1 秒・間 0.5 秒・声 1 秒（8kHz）
  const rate = 8000;
  const pattern = [[1, true], [1.5, false], [1, true], [0.5, false], [1, true]];
  const samples = [];
  for (const [sec, on] of pattern) for (let i = 0; i < sec * rate; i++) samples.push(on ? 0.3 * Math.sin((2 * Math.PI * 220 * i) / rate) : 0.0005 * Math.sin(i));
  const buffer = { sampleRate: rate, numberOfChannels: 1, length: samples.length, getChannelData: () => Float32Array.from(samples) };
  const track = analyzeLoudness(buffer);
  const planLoose = planJetCut(track, { mode: 'level', ...tempoOptions(0) });
  const planTight = planJetCut(track, { mode: 'level', ...tempoOptions(1) });
  check('ゆったりでは長い間だけ詰める', planLoose.cut.filter((r) => r.end - r.start > 0.2).length === 1, JSON.stringify(planLoose.cut));
  check('きびきびでは短い間も詰める', planTight.cut.filter((r) => r.end - r.start > 0.2).length === 2, JSON.stringify(planTight.cut));

  // タイムラインに当てる: 動画（映像と音）＋ 後ろに別の動画、BGM と字幕は別トラック
  const base = createSequence();
  const v1 = tracksOf(base, 'video')[0];
  const first = clipFromAsset({ id: 'talk', kind: 'video', duration: 5 }, v1.id, 0);
  let seq = placeWithSound(base, [first], false, () => true);
  const second = clipFromAsset({ id: 'next', kind: 'video', duration: 2 }, v1.id, 5);
  seq = placeWithSound(seq, [second], false, () => true);
  const t1 = tracksOf(seq, 'text')[0];
  seq = { ...seq, clips: [...seq.clips, textClip(t1.id, 4, 1, { content: '字幕' })] };
  const talk = seq.clips.find((c) => c.kind === 'video' && c.mediaId === 'talk');
  const cuts = cutRanges(talk, planTight.keep);
  check('取り除く範囲は後ろから', cuts.length === 2 && cuts[0].start > cuts[1].start, JSON.stringify(cuts));
  const result = removeRanges(seq, talk.id, cuts);
  const pictures = result.sequence.clips.filter((c) => c.kind === 'video' && c.mediaId === 'talk').sort((a, b) => a.start - b.start);
  const sounds = result.sequence.clips.filter((c) => c.kind === 'audio' && c.mediaId === 'talk').sort((a, b) => a.start - b.start);
  const expected = cuts.reduce((sum, c) => sum + c.end - c.start, 0);
  check('詰めた秒数が合う', Math.abs(result.removed - expected) < 0.01 && result.count === 2, `${result.removed} / ${expected}`);
  check('声の所が 3 本残る', pictures.length === 3, String(pictures.length));
  check('隙間なく並ぶ', pictures.every((c, i) => i === 0 || Math.abs(pictures[i - 1].start + pictures[i - 1].duration - c.start) < 1e-6));
  check('音も同じに割れて詰まる', sounds.length === 3 && sounds.every((s, i) => Math.abs(s.start - pictures[i].start) < 1e-6 && Math.abs(s.sourceIn - pictures[i].sourceIn) < 1e-6 && Math.abs(s.duration - pictures[i].duration) < 1e-6));
  check('映像と音のつなぎが保たれる', pictures.every((p) => partnerOf(result.sequence, p)?.kind === 'audio'));
  const nextPic = result.sequence.clips.find((c) => c.kind === 'video' && c.mediaId === 'next');
  check('後ろの動画も詰まる', Math.abs(nextPic.start - (5 - expected)) < 0.01, String(nextPic.start));
  check('後ろの動画の音も詰まる', Math.abs(partnerOf(result.sequence, nextPic).start - nextPic.start) < 1e-6);
  const caption = result.sequence.clips.find((c) => c.kind === 'text');
  check('ほかのトラック（字幕）は動かさない', caption.start === 4);
  check('声の中身は変わらない（1 本目の頭は素材の頭）', pictures[0].sourceIn === 0);
  check('残すものが無ければ何もしない', cutRanges(talk, []).length === 0);
}

// ---- 一回で全部書き出す ----
{
  const { EXPORT_VARIANTS, variantSequence, normalizeTags, titleOf, captionScript, postNote } = await import('../src/model/batchExport.ts');
  const { createSequence, textClip } = await import('../src/model/factory.ts');
  const { exportFilename } = await import('../src/engine/exporter.ts');

  const base = createSequence();
  const tt = base.tracks.find((t) => t.kind === 'text');
  const seq = {
    ...base,
    clips: [
      textClip(tt.id, 0, 5, { content: '見出しを入れる', role: 'design' }),
      textClip(tt.id, 0.5, 5, { content: 'ただ喋れば\nいいってもんじゃない', role: 'design' }),
      textClip(tt.id, 2, 1, { content: 'ふたつめ', role: 'caption' }),
      textClip(tt.id, 1, 1, { content: 'ひとつ\nめ' }),
    ],
  };
  check('字幕なしは字幕だけを消す', variantSequence(seq, 'clean').clips.length === 2 && variantSequence(seq, 'captions').clips.length === 4);
  check('タグを整える（# の有無・区切り・重複）', JSON.stringify(normalizeTags('#ゲーム実況 切り抜き、Shorts,shorts  ＃ゲーム実況')) === JSON.stringify(['#ゲーム実況', '#切り抜き', '#Shorts']));
  check('空のタグは無し', normalizeTags('  ').length === 0);
  check('見出しは仮の文言を飛ばして、改行は空白に', titleOf(seq) === 'ただ喋れば いいってもんじゃない', String(titleOf(seq)));
  check('見出しが無ければ null', titleOf({ ...seq, clips: seq.clips.slice(2) }) === null);
  check('字幕の全文は出る順', captionScript(seq) === 'ひとつめ\nふたつめ', JSON.stringify(captionScript(seq)));
  const note = postNote({ projectName: '作品', title: titleOf(seq), tags: ['#a', '#b'], script: captionScript(seq), duration: 65 });
  check('投稿メモにタイトル・タグ・長さ・字幕', note.startsWith('タイトル: ただ喋れば') && note.includes('#a #b') && note.includes('長さ: 1:05') && note.includes('ひとつめ'));
  check('タイトルが無ければ作品名', postNote({ projectName: '作品', title: null, tags: [], script: '', duration: 3 }).startsWith('タイトル: 作品'));
  const now = new Date(2026, 10, 4, 9, 5);
  const a = exportFilename('作品', '9:16', 'mp4', now, 'sub');
  const b = exportFilename('作品', '9:16', 'mp4', now, 'nosub');
  check('字幕あり・なしでファイル名が分かれる', a !== b && a === 'short_sub_9x16_20261104-0905.mp4', a);
  check('印が無ければ今までどおりの名前', exportFilename('my clip', '9:16', 'mp4', now) === 'my_clip_9x16_20261104-0905.mp4');
  check('版の印は英数字', EXPORT_VARIANTS.every((v) => /^[a-z]+$/.test(v.tag)));
}

// ---- おまかせ下書き（見どころの候補・下書き） ----
{
  const { findHighlights, baselineLevels, buildDraft } = await import('../src/model/highlights.ts');
  const { createSequence } = await import('../src/model/factory.ts');
  const { partnerOf } = await import('../src/model/links.ts');
  const { flattenNests } = await import('../src/model/nest.ts');

  // 40 分の配信: ふだん -30dB（ゆらぎ ±2dB）、10 分目に +12dB の大笑い、25 分目に +7dB、
  // 15〜20 分目はゲームの音で全体が +6dB（ふだんが上がるだけで、見どころではない）
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const n = 2400;
  const levels = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = -30 + (rand() - 0.5) * 4;
    if (i % 17 < 3) v = -55; // ときどきの間
    if (i >= 900 && i < 1200) v += 6;
    if (i >= 600 && i < 608) v = -18;
    if (i >= 1500 && i < 1506) v = -23;
    levels[i] = v;
  }
  const base = baselineLevels(levels);
  check('ふだんの大きさは、ゲームの音が鳴る所で上がる', base[1050] > base[300] + 4, `${base[1050]} / ${base[300]}`);
  const found = findHighlights(levels, { length: 45, count: 5 });
  check('見どころが見つかる', found.length >= 2, String(found.length));
  check('いちばん上は 10 分目の大笑い', found[0].start <= 600 && found[0].end > 607, JSON.stringify(found[0]));
  check('2 番目は 25 分目', found[1].start <= 1500 && found[1].end > 1505, JSON.stringify(found[1]));
  const h = found[0];
  const at = (h.peak - h.start) / (h.end - h.start);
  check('山は候補の後ろ寄り（前振りが入る）', at > 0.45 && at < 0.85, String(at));
  check('長さはだいたい 45 秒', h.end - h.start >= 40 && h.end - h.start <= 51, String(h.end - h.start));
  check('候補は重ならない', found.every((a, i) => found.every((b, j) => i === j || a.end <= b.start || b.end <= a.start)));
  check('ゲームの音が大きいだけの所は、上に来ない', !found.slice(0, 2).some((f) => f.peak >= 900 && f.peak < 1200));
  check('頭は静かな秒から始まる', levels[h.start] <= Math.min(...Array.from(levels.subarray(Math.max(0, h.start - 3), h.start + 4))) + 1e-6);
  check('ずっと同じ調子なら候補は無し', findHighlights(new Float32Array(1200).fill(-30)).length === 0);
  check('候補より短い録画なら無し', findHighlights(new Float32Array(20).fill(-30), { length: 45 }).length === 0);
  check('数を絞れる', findHighlights(levels, { length: 30, count: 1 }).length === 1);

  // 下書き
  const seq = createSequence();
  const asset = { id: 'stream', kind: 'video', duration: 2400, width: 1920, height: 1080 };
  const plain = buildDraft(seq, asset, { start: 570, end: 615 }, { threeBand: false });
  const pic = plain.clips.find((c) => c.kind === 'video');
  check('下書きは候補の範囲を頭から置く', pic.start === 0 && pic.sourceIn === 570 && Math.abs(pic.duration - 45) < 1e-9);
  check('音もつないで置く', partnerOf(plain, pic)?.kind === 'audio');
  const keep = [{ start: 570, end: 585 }, { start: 590, end: 615 }];
  const tight = buildDraft(seq, asset, { start: 570, end: 615 }, { threeBand: false, keep });
  check('間を詰める（5 秒）', Math.abs(Math.max(...tight.clips.map((c) => c.start + c.duration)) - 40) < 0.01);
  const kit = { bands: { top: { sx: 0, sy: 0, sw: 1, sh: 0.3 }, middle: { sx: 0.1, sy: 0.1, sw: 0.8, sh: 0.6 }, bottom: { sx: 0.75, sy: 0.75, sw: 0.25, sh: 0.25 } }, title: { color: '#ff00aa', role: 'design' } };
  const three = buildDraft(seq, asset, { start: 570, end: 615 }, { threeBand: true, keep, kit, nestId: 'draft1' });
  check('1 本にまとめる', three.clips.length === 1 && three.clips[0].id === 'draft1' && three.clips[0].kind === 'nest');
  const flat = flattenNests(three);
  const videos = flat.clips.filter((c) => c.kind === 'video');
  check('詰めた 2 つがそれぞれ 3 分割になる', videos.length === 6, String(videos.length));
  check('型の位置で切り抜く', videos.filter((c) => c.crop.dy > 0.6).every((c) => Math.abs(c.crop.sx + c.crop.sw - 1) < 1e-6));
  const title = flat.clips.find((c) => c.kind === 'text');
  check('見出しは型の体裁で、下書き全体に出る', title?.text.color === '#ff00aa' && Math.abs(title.duration - 40) < 0.01 && title.text.content === '見出しを入れる');
  check('音は 1 本ぶんだけ鳴る', flat.clips.filter((c) => c.kind === 'audio').length === 2 && videos.filter((c) => !c.muted).length === 0);

  // 下書きの音量
  const loud = flattenNests(buildDraft(seq, asset, { start: 570, end: 615 }, { threeBand: true, keep, kit, nestId: 'draft2', volume: 1.6 }));
  const sounding = loud.clips.filter((c) => c.kind === 'audio');
  check('音量を入れると、詰めて分かれた音のかけら全部に入る', sounding.length === 2 && sounding.every((c) => c.volume === 1.6));
  check('音量を入れなければ、そのまま（100%）', flat.clips.filter((c) => c.kind === 'audio').every((c) => c.volume === 1));

  const { draftVolume, DRAFT_MAX_VOLUME } = await import('../src/model/audioFinish.ts');
  const { measureLoudness } = await import('../src/analysis/audio/lufs.ts');
  const sr = 48000;
  // 話し声の代わり: 1 kHz の正弦（振幅 a）が鳴る所と、無音の所を並べる。
  const tone = (parts) => {
    const n = parts.reduce((m, p) => m + Math.round(p.sec * sr), 0);
    const d = new Float32Array(n);
    let at = 0;
    for (const p of parts) {
      const len = Math.round(p.sec * sr);
      for (let i = 0; i < len; i++) d[at + i] = p.amp * Math.sin((2 * Math.PI * 1000 * (at + i)) / sr);
      at += len;
    }
    return { sampleRate: sr, numberOfChannels: 1, length: n, getChannelData: () => d };
  };
  const scaled = (buf, g) => { const d = Float32Array.from(buf.getChannelData(0), (x) => x * g); return { ...buf, getChannelData: () => d }; };
  const quiet = tone([{ sec: 6, amp: 0.18 }]);
  const vq = draftVolume(quiet, 100, null);
  const resultQ = measureLoudness(scaled(quiet, vq.volume)).integratedLufs;
  check('小さい音は、上げて -14 LUFS にそろう', vq.limitedBy === 'none' && vq.volume > 1 && Math.abs(resultQ + 14) < 0.15, `${vq.volume} ${resultQ}`);
  const hot = tone([{ sec: 6, amp: 0.7 }]);
  const vh = draftVolume(hot, 0, null);
  check('大きい音は、下げて -14 LUFS にそろう', vh.volume < 1 && Math.abs(measureLoudness(scaled(hot, vh.volume)).integratedLufs + 14) < 0.15, String(vh.volume));
  // 詰める間（BGM などで静かだが無音ではない）も含めて測ると、小さく見積もる。残す所だけで測る。
  const gappy = tone([{ sec: 3, amp: 0.18 }, { sec: 6, amp: 0.08 }, { sec: 3, amp: 0.18 }]);
  const kept = draftVolume(gappy, 50, [{ start: 50, end: 53 }, { start: 59, end: 62 }]);
  check('残す所だけを測る（詰めた間の静かな音で数字がずれない）', Math.abs(kept.volume - vq.volume) <= 0.02, `${kept.volume} vs ${vq.volume}`);
  check('測った値と上げたあとの値を返す', kept.beforeLufs !== null && Math.abs(kept.afterLufs + 14) < 0.15);
  // ピークの立った音: 平均は小さいが、ところどころ天井近くまで鳴る → ピークで止める
  const spiky = tone([{ sec: 2, amp: 0.05 }, { sec: 0.05, amp: 0.95 }, { sec: 2, amp: 0.05 }]);
  const vs = draftVolume(spiky, 0, null);
  check('上げると割れる音は、天井（-1 dBTP）の手前で止める', vs.limitedBy === 'peak' && measureLoudness(scaled(spiky, vs.volume)).truePeakDb <= -1 + 1e-6, `${vs.limitedBy} ${vs.volume}`);
  const whisper = tone([{ sec: 6, amp: 0.01 }]);
  const vw = draftVolume(whisper, 0, null);
  check('ずっと小さい音は、つまみの上限（200%）で止める', vw.limitedBy === 'max' && vw.volume === DRAFT_MAX_VOLUME);
  check('無音は測れないので、そのまま', draftVolume(tone([{ sec: 4, amp: 0 }]), 0, null).volume === 1);
}

// ---- 印（マーカー） ----
{
  const { addMarker, removeMarker, nearestMarker, markersOf, draftTimeOf } = await import('../src/model/markers.ts');
  const { createSequence } = await import('../src/model/factory.ts');
  const { buildDraft, isWeakCandidate } = await import('../src/model/highlights.ts');
  let seq = createSequence();
  seq = addMarker(seq, { id: 'b', time: 5, label: 'B' });
  seq = addMarker(seq, { id: 'a', time: 2, label: 'A' });
  check('印は時刻の順に並ぶ', markersOf(seq).map((m) => m.id).join() === 'a,b');
  check('同じ所に重ねては置かない（押しっぱなしで増えない）', addMarker(seq, { id: 'c', time: 2.01, label: 'C' }) === seq);
  check('マイナスの時刻は 0 に', addMarker(createSequence(), { id: 'z', time: -1, label: 'Z' }).markers[0].time === 0);
  check('次の印へ', nearestMarker(seq, 2, 1) === 5 && nearestMarker(seq, 0, 1) === 2 && nearestMarker(seq, 5, 1) === null);
  check('前の印へ', nearestMarker(seq, 5, -1) === 2 && nearestMarker(seq, 2, -1) === null && nearestMarker(seq, 9, -1) === 5);
  check('印を消す', markersOf(removeMarker(seq, 'a')).map((m) => m.id).join() === 'b');
  check('古い保存ファイル（印なし）でも動く', nearestMarker(createSequence(), 0, 1) === null && markersOf(createSequence()).length === 0);

  const range = { start: 100, end: 130 };
  const keep = [{ start: 100, end: 110 }, { start: 115, end: 130 }];
  check('下書きの時刻: 詰めない所はそのまま', draftTimeOf(105, range, null) === 5);
  check('下書きの時刻: 詰めた後ろは、詰めた分だけ前', draftTimeOf(120, range, keep) === 15);
  check('下書きの時刻: 詰めて消えた所は、次に残した所の頭', draftTimeOf(112, range, keep) === 10);

  const asset = { id: 'rec', kind: 'video', duration: 600, width: 1920, height: 1080 };
  const old = addMarker(createSequence(), { id: 'old', time: 1, label: '前の作品の印' });
  const d = buildDraft(old, asset, range, { threeBand: false, keep, nestId: 'n1', peak: { time: 120, weak: false, markerId: 'pk' } });
  check('下書きに山の印が付く（詰めたあとの位置）', d.markers.length === 1 && d.markers[0].id === 'pk' && d.markers[0].kind === 'peak' && d.markers[0].time === 15);
  check('下書きにすると、前の作品の印は片付く', !d.markers.some((m) => m.id === 'old'));
  const w = buildDraft(createSequence(), asset, range, { threeBand: false, peak: { time: 120, weak: true, markerId: 'pk' } });
  check('弱い候補の山は「確かめて」の印', w.markers[0].kind === 'check' && w.markers[0].time === 20);
  check('山が範囲の外なら印は付けない', (buildDraft(createSequence(), asset, range, { threeBand: false, peak: { time: 200, weak: false, markerId: 'pk' } }).markers ?? []).length === 0);
  check('弱い候補: いちばん良い候補の半分未満', isWeakCandidate(0.4, 1) && !isWeakCandidate(0.5, 1) && !isWeakCandidate(0, 0));
}

// ---- プレビューの大きさ・画面の拡大率 ----
{
  const { fitBox } = await import('../src/model/fit.ts');
  const eqj = (name, a, b) => check(name, JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a));
  eqj('横長（16:9）を細い枠へ: 幅いっぱいで、高さは比率どおり（押しつぶさない）', fitBox(316, 306, 16 / 9), { width: 316, height: 177 });
  eqj('横長を広い枠へ: 高さいっぱい', fitBox(796, 306, 16 / 9), { width: 544, height: 306 });
  eqj('縦長（9:16）: 高さいっぱい', fitBox(956, 560, 9 / 16), { width: 315, height: 560 });
  eqj('縦長を細い枠へ: 幅いっぱい', fitBox(100, 560, 9 / 16), { width: 100, height: 177 });
  eqj('枠が無ければ 0', fitBox(0, 300, 1), { width: 0, height: 0 });
  const { shownPanelSizes } = await import('../src/model/fit.ts');
  const lim = { railMin: 200, dockMin: 120 };
  const saved = { leftWidth: 290, rightWidth: 330, dockHeight: 470 };
  const all = { left: true, right: true, bottom: true };
  eqj('100% の広い画面では、保存した大きさのまま', shownPanelSizes(saved, { width: 1440, height: 900 }, all, lim), saved);
  eqj('150%（1440×900 の窓は 960×600 相当）: パネルが画面に占める大きさは変えない', shownPanelSizes(saved, { width: 960, height: 600 }, all, lim, 1.5), { leftWidth: 193, rightWidth: 220, dockHeight: 313 });
  eqj('窓が低いと、プレビューの枠（高さ 200）が残るよう下段を低くする', shownPanelSizes(saved, { width: 1440, height: 600 }, all, lim), { leftWidth: 290, rightWidth: 330, dockHeight: 348 });
  eqj('窓が細いと、プレビューの枠（幅 320）が残るよう左右を同じ割合で細くする', shownPanelSizes(saved, { width: 900, height: 900 }, all, lim), { leftWidth: 271, rightWidth: 309, dockHeight: 470 });
  eqj('左右は最小幅より細くしない', shownPanelSizes(saved, { width: 500, height: 900 }, all, lim), { leftWidth: 200, rightWidth: 200, dockHeight: 470 });
  eqj('出していないパネルは数えない', shownPanelSizes(saved, { width: 700, height: 900 }, { left: false, right: true, bottom: false }, lim), { leftWidth: 290, rightWidth: 330, dockHeight: 470 });
  const U = await import('../src/engine/uiScale.ts');
  check('拡大率は 70%〜160% に収める', U.clampUiScale(3) === 1.6 && U.clampUiScale(0.2) === 0.7 && U.clampUiScale(NaN) === 1);
  check('マウスのホイール 1 刻みで 10%（手前に回すと大きく）', U.wheelUiScale(1, -100) === 1.1 && U.wheelUiScale(1, 100) === 0.9 && U.wheelUiScale(1, -3, 1) === 1.1);
  const pinch = [...Array(10)].reduce((v) => U.wheelUiScale(v, -4), 1);
  check('トラックパッドのピンチ（小さい値が続く）はなめらかに大きくなる', pinch > 1.3 && pinch < 1.6, String(pinch));
  check('端では止まる', U.wheelUiScale(1.6, -100) === 1.6 && U.wheelUiScale(0.7, 100) === 0.7);
}

// ---- おまかせで仕上げる ----
{
  const A = await import('../src/model/autoFinish.ts');
  const F = await import('../src/model/factory.ts');
  const { placeWithSound } = await import('../src/model/links.ts');
  const { flattenNests } = await import('../src/model/nest.ts');
  const { titleOf } = await import('../src/model/batchExport.ts');
  const { groupTranscribeTargets, mergeClipCues } = await import('../src/model/transcript.ts');
  const { TEXT_PRESETS } = await import('../src/presets.ts');
  const eqj = (name, a, b) => check(name, JSON.stringify(a) === JSON.stringify(b), JSON.stringify(a));
  const near = (a, b, tol = 0.02) => Math.abs(a - b) < tol;
  const base = F.createSequence();
  const v1 = base.tracks.filter((t) => t.kind === 'video')[0];
  const a2 = base.tracks.filter((t) => t.kind === 'audio')[1];
  const t1 = base.tracks.find((t) => t.kind === 'text');
  const sizes = { wide: { width: 1920, height: 1080 }, wide2: { width: 1280, height: 720 }, tall: { width: 1080, height: 1920 } };
  const sizeOf = (id) => sizes[id] ?? null;
  const asset = (id, duration) => ({ id, kind: 'video', duration, hasAudio: true, ...sizes[id] });
  const put = (list) => {
    let at = 0;
    const clips = list.map(([id, d]) => { const c = F.clipFromAsset(asset(id, d), v1.id, at); at += d; return c; });
    return placeWithSound(base, clips, false, () => true);
  };
  const end = (s) => Math.max(...s.clips.filter((c) => c.kind !== 'audio' || c.linkId).map((c) => c.start + c.duration));
  const titleStyle = TEXT_PRESETS.find((p) => p.key === 'title').text;
  const opt = (o = {}) => ({ look: 'cover', title: '', titleStyle, nestId: 'fin', ...o });

  const two = put([['wide', 20], ['wide2', 10]]);
  const ids = A.finishTargets(two).map((c) => c.id);
  check('相手は、置いた動画（時刻の順）', ids.length === 2 && A.finishTargets(two)[0].mediaId === 'wide');
  eqj('横長の動画だけなら、縦 3 段も選べる', A.availableLooks(two, sizeOf), ['cover', 'blur', 'three']);
  eqj('縦長が混ざると、縦 3 段は出さない', A.availableLooks(put([['wide', 5], ['tall', 5]]), sizeOf), ['cover', 'blur']);
  eqj('縦長の動画だけなら、見せ方は聞かない', A.availableLooks(put([['tall', 5]]), sizeOf), []);
  eqj('横長の作品なら、見せ方は聞かない', A.availableLooks({ ...two, width: 1920, height: 1080 }, sizeOf), []);

  const plans = [
    { clipId: ids[0], keep: [{ start: 0, end: 5 }, { start: 8, end: 20 }], volume: 1.5 },
    { clipId: ids[1], keep: [{ start: 1, end: 4 }, { start: 6, end: 10 }], volume: 0.8 },
  ];
  {
    // BGM を声より小さく
    const song = (id, start, duration, more = {}) => ({ ...F.baseClip('audio', a2.id), id, mediaId: id, start, duration, ...more });
    const withMusic = { ...two, clips: [...two.clips, song('bgm', 0, 60), song('se', 2, 1.5), song('後ろ', 40, 20), song('消音', 0, 30, { muted: true })] };
    eqj('BGM とみなすのは、動画の間に鳴る短くない音だけ（つないだ音・効果音・消音は触らない）', A.musicTargets(withMusic).map((c) => c.id), ['bgm']);
    eqj('ロックした段の BGM は触らない', A.musicTargets({ ...withMusic, tracks: withMusic.tracks.map((t) => (t.id === a2.id ? { ...t, locked: true } : t)) }), []);
    const v = A.musicVolume(1, -12, -14);
    check('声より 18 LU 小さくなる（わずかに下へ丸める）', near(-12 + 20 * Math.log10(v), -14 - A.MUSIC_BELOW_VOICE_LU, 0.6) && -12 + 20 * Math.log10(v) <= -32, String(v));
    check('自分で下げてある BGM は、大きく戻さない', A.musicVolume(0.05, -12, -14) === null && A.musicVolume(1, -40, -14) === null && A.musicVolume(1, null, -14) === null);
    const m = A.applyFinish(withMusic, plans, opt({ music: new Map([['bgm', 0.1]]) }), sizeOf);
    const after = m.sequence.clips.find((c) => c.id === 'bgm');
    check('BGM の音量だけが変わり、映像の終わりで切れる', m.quietedMusic === 1 && after.volume === 0.1 && near(after.duration, 24) && m.sequence.clips.find((c) => c.id === 'se').volume === 1 && m.levelled === 2, JSON.stringify([m.quietedMusic, after.volume, after.duration]));
    check('BGM が無ければ、いままでどおり', A.applyFinish(two, plans, opt(), sizeOf).quietedMusic === 0);
  }
  const r = A.applyFinish(two, plans, opt({ title: ' 大逆転 ' }), sizeOf);
  check('2 本とも間を詰める（3 か所・6 秒）', r.cuts === 3 && near(r.removed, 6) && near(end(r.sequence), 24), `${r.cuts} ${r.removed} ${end(r.sequence)}`);
  const vids = r.sequence.clips.filter((c) => c.kind === 'video').sort((a, b) => a.start - b.start);
  check('詰めたあとは隙間なく並ぶ', vids.length === 4 && vids.every((c, i) => i === 0 || near(c.start, vids[i - 1].start + vids[i - 1].duration)));
  check('残した所だけが残る（素材の秒）', vids.map((c) => Math.round(c.sourceIn)).join() === '0,8,1,6');
  const snd = (id) => r.sequence.clips.filter((c) => c.kind === 'audio' && c.mediaId === id);
  check('音量は、分かれたかけら全部に入る', snd('wide').length === 2 && snd('wide').every((c) => c.volume === 1.5) && snd('wide2').every((c) => c.volume === 0.8) && r.levelled === 2);
  const title = r.sequence.clips.find((c) => c.kind === 'text');
  check('見出しは、詰めたあとの全体に出る（前後の空白は取る）', title.text.content === '大逆転' && title.start === 0 && near(title.duration, 24) && r.titled);
  check('入れた見出しは、書き出しの見出しとして見つかる', titleOf(r.sequence) === '大逆転');
  check('元のシーケンスは変えない', two.clips.length === 4 && two.clips.every((c) => c.volume === 1));

  const none = A.applyFinish(two, [], opt(), sizeOf);
  check('何も選ばなければ、何も変わらない', JSON.stringify(none.sequence.clips) === JSON.stringify(two.clips) && !none.titled && none.cuts === 0);
  const silent = A.applyFinish(two, [{ clipId: ids[0], keep: [], volume: null }], opt(), sizeOf);
  check('声が 1 つも無い動画は、丸ごと消さない', silent.cuts === 0 && near(end(silent.sequence), 30));

  const blur = A.applyFinish(put([['wide', 5], ['tall', 5]]), [], opt({ look: 'blur' }), sizeOf).sequence.clips.filter((c) => c.kind === 'video');
  check('全体を映す: 横長だけに掛け、縦長はそのまま', blur.find((c) => c.mediaId === 'wide').fit === 'contain' && blur.find((c) => c.mediaId === 'wide').bgBlur.enabled && !blur.find((c) => c.mediaId === 'tall').bgBlur.enabled);

  // 字幕があるところへ見出し・BGM が長いとき
  const cap = F.textClip(t1.id, 2, 3, { content: 'こんにちは', role: 'caption' });
  const bgm = { ...F.baseClip('audio', a2.id), mediaId: 'bgm', start: 0, duration: 200 };
  const rich = { ...two, clips: [...two.clips, cap, bgm] };
  const three = A.applyFinish(rich, plans, opt({ look: 'three', title: '大逆転' }), sizeOf);
  const top = three.sequence.clips;
  check('縦 3 段: 1 本にまとまる', top.filter((c) => c.kind === 'nest').length === 1 && top.find((c) => c.kind === 'nest').id === 'fin' && !top.some((c) => c.kind === 'video'));
  const flat = flattenNests(three.sequence);
  check('縦 3 段: かけらごとに 3 本の帯・見出しは中に', flat.clips.filter((c) => c.kind === 'video').length === 12 && flat.clips.filter((c) => c.kind === 'text' && c.text.content === '大逆転').length === 1);
  check('字幕は上書きされずに残る', top.some((c) => c.id === cap.id && c.text.content === 'こんにちは' && c.duration === 3));
  const music = top.find((c) => c.mediaId === 'bgm');
  check('BGM は映像の終わりで切り、フェードアウトする', near(music.start + music.duration, 24) && music.fadeOut === 1 && three.trimmedMusic === 1 && music.volume === 1);
  check('横長が混ざらないときに縦 3 段を頼んでも、壊さない', A.applyFinish(put([['tall', 5]]), [], opt({ look: 'three' }), sizeOf).look === 'cover');

  // 字幕の相手: 詰めたかけら・まとめた中も、1 回で全部
  const ct = A.captionTargets(three.sequence);
  check('字幕の相手: まとめた中の声を全部（BGM は起こさない）', ct.length === 4 && ct.every((c) => c.mediaId !== 'bgm' && c.kind === 'audio'), String(ct.map((c) => c.mediaId)));
  check('字幕の相手: 音だけの作品なら、音を起こす', A.captionTargets({ ...base, clips: [bgm] }).length === 1);
  const groups = groupTranscribeTargets(ct.map((c) => ({ id: c.id, mediaId: c.mediaId, start: c.start, duration: c.duration, sourceIn: c.sourceIn, speed: 1 })));
  const cues = mergeClipCues(groups, groups.map((g) => (g.mediaId === 'wide' ? [{ start: 9, end: 10, text: 'やった' }] : [{ start: 7, end: 8, text: '終わり' }])));
  eqj('素材の 9 秒の言葉は、詰めたあとの 6 秒に出る', cues.map((c) => [Math.round(c.start * 100) / 100, c.text]), [[6, 'やった'], [21, '終わり']]);
}

// ---- 確かめリスト: 「確かめて」の印 ----
{
  const { timelineChecks } = await import('../src/model/checks.ts');
  const { addMarker, removeMarker, renameMarker } = await import('../src/model/markers.ts');
  const { createSequence, baseClip } = await import('../src/model/factory.ts');
  const { flattenNests, nestClips } = await import('../src/model/nest.ts');
  const base = createSequence();
  const v = base.tracks.filter((t) => t.kind === 'video');
  let seq = { ...base, clips: [{ ...baseClip('video', v[0].id), id: 'x', mediaId: 'm', start: 0, duration: 20 }, { ...baseClip('video', v[1].id), id: 'y', mediaId: 'm', start: 0, duration: 20 }] };
  seq = addMarker(seq, { id: 'c', time: 12, label: '山（弱め）', kind: 'check' });
  seq = addMarker(seq, { id: 'p', time: 5, label: '山', kind: 'peak' });
  seq = addMarker(seq, { id: 'n', time: 8, label: '自分の印' });
  seq = addMarker(seq, { id: 'late', time: 25, label: '終わりの後ろ', kind: 'check' });
  const marks = (s) => timelineChecks(s, () => null).filter((i) => i.kind === 'markerCheck');
  check('「確かめて」の印だけを、直したほうがよい所に出す', marks(seq).length === 1 && marks(seq)[0].markerId === 'c' && marks(seq)[0].time === 12 && marks(seq)[0].level === 'warn' && marks(seq)[0].message.includes('山（弱め）'));
  check('確かめたら（印を消したら）、リストからも消える', marks(removeMarker(seq, 'c')).length === 0);
  check('1 本にまとめた作品でも、外の印が出る（書き出しの画面が見る形）', marks(flattenNests(nestClips(seq, ['x', 'y'], 'まとめ', 'n1').sequence)).length === 1);
  check('印の名前を直しても、種類と時刻は変わらない', JSON.stringify(renameMarker(seq, 'c', '見た').markers.find((m) => m.id === 'c')) === JSON.stringify({ id: 'c', time: 12, label: '見た', kind: 'check' }));
}

// ---- 音を流しながら測る（おまかせで仕上げる・間を詰める） ----
{
  const { createAudioMeter, loudnessOfSpans } = await import('../src/model/audioMeter.ts');
  const { analyzeLoudness } = await import('../src/analysis/audio/loudness.ts');
  const { measureLoudness } = await import('../src/analysis/audio/lufs.ts');
  const { draftVolume, volumeFor } = await import('../src/model/audioFinish.ts');
  const { tempoPlan } = await import('../src/engine/tempoPlan.ts');
  // 声の代わり: 大きさの揺れる音と間。左右で違う音にする。端数の出る長さにする。
  const make = (sr, seconds, seed = 1) => {
    const n = Math.round(sr * seconds) + 137;
    let r = seed;
    const noise = () => { r = (r * 16807) % 2147483647; return r / 2147483647 - 0.5; };
    const ch = [new Float32Array(n), new Float32Array(n)];
    for (let i = 0; i < n; i += 1) {
      const t = i / sr;
      const on = t % 3.3 < 2.2 ? 1 : 0.02;
      const e = on * (0.12 + 0.08 * Math.sin(2 * Math.PI * 0.7 * t));
      ch[0][i] = e * Math.sin(2 * Math.PI * 220 * t) + 0.002 * noise();
      ch[1][i] = 0.7 * e * Math.sin(2 * Math.PI * 1330 * t) + 0.002 * noise();
    }
    return { sampleRate: sr, numberOfChannels: 2, length: n, getChannelData: (c) => ch[c] };
  };
  const feed = (buf, sizes) => {
    const m = createAudioMeter(buf.sampleRate, buf.numberOfChannels);
    const planes = [new Float32Array(9000), new Float32Array(9000)];
    for (let at = 0, k = 0; at < buf.length; k += 1) {
      const len = Math.min(buf.length - at, sizes[k % sizes.length]);
      // 渡す列は使い回す（中で抱えていたら、ここで壊れる）。
      for (let c = 0; c < 2; c += 1) planes[c].fill(9).set(buf.getChannelData(c).subarray(at, at + len));
      m.push(planes, len);
      at += len;
    }
    return m.finish();
  };
  for (const sr of [48000, 44100]) {
    const buf = make(sr, 21);
    const whole = analyzeLoudness(buf);
    const got = feed(buf, [960, 1024, 1, 4097, 313, 9000]);
    const off = Math.max(...Array.from(whole.db, (v, i) => Math.abs(v - got.track.db[i])));
    check(`流して測っても、20ms ごとの大きさは丸ごとと同じ（${sr}Hz）`, whole.db.length === got.track.db.length && off < 1e-4 && whole.hop === got.track.hop && whole.duration === got.track.duration, `${whole.db.length} ${got.track.db.length} ${off}`);
    const a = measureLoudness(buf);
    const b = loudnessOfSpans(got.blocks, null);
    check(`流して測っても、ラウドネスと山は丸ごとと同じ（${sr}Hz）`, Math.abs(a.integratedLufs - b.integratedLufs) < 0.01 && Math.abs(a.truePeakDb - b.truePeakDb) < 0.01, `${a.integratedLufs} ${b.integratedLufs} / ${a.truePeakDb} ${b.truePeakDb}`);
    const keep = tempoPlan(got.track, 0.5, null).keep;
    check(`間は、丸ごと測ったときと同じ所に見つかる（${sr}Hz）`, keep.length > 4 && JSON.stringify(keep) === JSON.stringify(tempoPlan(whole, 0.5, null).keep));
    const va = draftVolume(buf, 0, keep);
    const vb = volumeFor(loudnessOfSpans(got.blocks, keep));
    check(`残す所だけの音量も、切ってつないで測るのと 0.2 LU 以内（${sr}Hz）`, Math.abs(va.beforeLufs - vb.beforeLufs) < 0.2 && Math.abs(va.volume - vb.volume) <= 0.03, `${JSON.stringify(va)} ${JSON.stringify(vb)}`);
  }
  // ますをまたぐ山を落とさない: 0.1 秒の境目に、標本の間で高くなる山を置く
  const sr = 48000;
  const edge = new Float32Array(sr);
  for (let i = -6; i < 6; i += 1) edge[4800 + i] = 0.9 * Math.sin(Math.PI / 4 + (Math.PI / 2) * i);
  const buf = { sampleRate: sr, numberOfChannels: 1, length: sr, getChannelData: () => edge };
  const m = createAudioMeter(sr, 1); m.push([edge], sr);
  const peak = loudnessOfSpans(m.finish().blocks, null).truePeakDb;
  check('0.1 秒の境目にまたがる山も数える', Math.abs(peak - measureLoudness(buf).truePeakDb) < 0.01 && peak > -1.5, String(peak));
  // 残さない所にだけ大きな山があるとき: 音量は、控えめな側にしか外れない
  const pop = new Float32Array(sr * 6);
  for (let i = 0; i < pop.length; i += 1) pop[i] = 0.1 * Math.sin((2 * Math.PI * 440 * i) / sr);
  for (let i = 0; i < 4800; i += 1) pop[i] = 0.95 * Math.sin((2 * Math.PI * 440 * i) / sr);
  const popBuf = { sampleRate: sr, numberOfChannels: 1, length: pop.length, getChannelData: () => pop };
  const pm = createAudioMeter(sr, 1); pm.push([pop], pop.length);
  const rest = [{ start: 1, end: 6 }];
  const exact = draftVolume(popBuf, 0, rest);
  const quick = volumeFor(loudnessOfSpans(pm.finish().blocks, rest));
  check('残さない所の大きな音に引きずられても、音量は上げすぎない側', quick.volume <= exact.volume + 0.01 && quick.volume > 1.5, `${quick.volume} ${exact.volume}`);
  const empty = createAudioMeter(sr, 2); empty.push([new Float32Array(sr * 2), new Float32Array(sr * 2)], sr * 2);
  check('無音は「測れない」', volumeFor(loudnessOfSpans(empty.finish().blocks, null)).limitedBy === 'unmeasurable');
}

// ---- わたし辞書 ----
{
  const { learnCorrection, addEntry, applyDictionary, applyToCaptions, countHits } = await import('../src/model/dictionary.ts');
  const { createSequence, textClip } = await import('../src/model/factory.ts');
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  check('名前の直しを覚える', eq(learnCorrection('今日はりくさんと遊ぶ', '今日は陸さんと遊ぶ'), { from: 'りく', to: '陸' }));
  check('1 文字の直しは前後を含めて覚える', eq(learnCorrection('また会うよ', 'また合うよ'), { from: 'た会う', to: 'た合う' }), JSON.stringify(learnCorrection('また会うよ', 'また合うよ')));
  check('足しただけは覚えない', learnCorrection('そうだね', 'そうだね。') === null);
  check('1 文字消しただけは覚えない', learnCorrection('そうだねえ', 'そうだね') === null);
  check('口癖を消したのは覚える', eq(learnCorrection('えーとそれでね', 'それでね'), { from: 'えーと', to: '' }));
  check('改行の位置を変えただけは覚えない', learnCorrection('ただ喋れば\nいい', 'ただ喋れば いい') === null);
  check('行を丸ごと書き直したのは覚えない', learnCorrection('今日はいい天気', 'あしたも晴れるかな') === null);
  check('同じなら覚えない', learnCorrection('同じ', '同じ') === null);

  let dict = addEntry([], 'りく', '陸', 1);
  dict = addEntry(dict, 'えーと', '', 2);
  dict = addEntry(dict, 'りく', '陸くん', 3);
  check('同じ言葉は新しい直しで置き換える', dict.length === 2 && dict.find((e) => e.from === 'りく').to === '陸くん');
  check('直しを打ち消すと辞書から外れる', addEntry(dict, '陸くん', 'りく').length === 1);

  const r = applyDictionary('えーとりくとりくで', dict);
  check('辞書を当てる', r.text === '陸くんと陸くんで', r.text);
  check('当てた回数を数える', r.counts.get('りく') === 2 && r.counts.get('えーと') === 1);
  check('回数を辞書に足す', countHits(dict, r.counts).find((e) => e.from === 'りく').hits === 2);
  const chain = applyDictionary('AB', [{ from: 'A', to: 'B', hits: 0, createdAt: 0 }, { from: 'B', to: 'C', hits: 0, createdAt: 0 }]);
  check('直した所を 2 度は直さない', chain.text === 'BC', chain.text);
  check('長い言葉から当てる', applyDictionary('東京タワー', [{ from: '東京', to: 'X', hits: 0, createdAt: 0 }, { from: '東京タワー', to: 'Y', hits: 0, createdAt: 0 }]).text === 'Y');

  const base = createSequence();
  const tt = base.tracks.find((t) => t.kind === 'text');
  const seq = { ...base, clips: [textClip(tt.id, 0, 2, { content: 'りくだよ', role: 'caption' }), textClip(tt.id, 0, 2, { content: 'りくの部屋', role: 'design' }), textClip(tt.id, 2, 2, { content: 'こんにちは' })] };
  const applied = applyToCaptions(seq, dict);
  check('タイムラインの字幕に当てる', applied.changed === 1 && applied.sequence.clips[0].text.content === '陸くんだよ');
  check('見出しには当てない', applied.sequence.clips[1].text.content === 'りくの部屋');
  check('直す所が無ければ同じもの', applyToCaptions(seq, []).sequence === seq);
}

// ---- 3 分割のまとめに丸ごと間を詰める ----
{
  const { removeRangesInNest, cutRanges } = await import('../src/model/tempo.ts');
  const { buildThreeBand } = await import('../src/model/threeBand.ts');
  const { nestClips, flattenNests } = await import('../src/model/nest.ts');
  const { placeWithSound, partnerOf } = await import('../src/model/links.ts');
  const { createSequence, clipFromAsset } = await import('../src/model/factory.ts');
  const { tracksOf } = await import('../src/model/ops.ts');

  const base = createSequence();
  const v1 = tracksOf(base, 'video')[0];
  const talk = clipFromAsset({ id: 'talk', kind: 'video', duration: 20 }, v1.id, 0);
  let seq = placeWithSound(base, [{ ...talk, duration: 10 }], false, () => true);
  const picture = seq.clips.find((c) => c.kind === 'video');
  seq = buildThreeBand(seq, picture, { width: 1920, height: 1080 }, { titleStyle: { content: '見出し', role: 'design' }, titleText: '見出し' });
  seq = nestClips(seq, seq.clips.map((c) => c.id), '3分割', 'n1').sequence;
  const after = clipFromAsset({ id: 'next', kind: 'video', duration: 3 }, v1.id, 10);
  seq = { ...seq, clips: [...seq.clips, after] };
  const nest = seq.clips.find((c) => c.id === 'n1');
  // 素材の 2〜4 秒と 7〜8 秒が間（まとめたクリップは 0 秒から）
  const keep = [{ start: 0, end: 2 }, { start: 4, end: 7 }, { start: 8, end: 10 }];
  const cuts = cutRanges({ ...nest, sourceIn: 0, speed: 1 }, keep);
  const r = removeRangesInNest(seq, 'n1', cuts);
  const n = r.sequence.clips.find((c) => c.id === 'n1');
  check('まとめたクリップが 3 秒短くなる', Math.abs(n.duration - 7) < 1e-6 && r.count === 2 && Math.abs(r.removed - 3) < 1e-6, `${n.duration}`);
  const flat = flattenNests(r.sequence);
  const bands = flat.clips.filter((c) => c.kind === 'video' && c.mediaId === 'talk');
  check('3 本の帯がそろって割れる（3 つずつ）', bands.length === 9, String(bands.length));
  const at = (t) => bands.filter((c) => c.start - 1e-6 <= t && t < c.start + c.duration - 1e-6);
  const src = (t) => at(t).map((c) => c.sourceIn + (t - c.start));
  check('詰めたあと 2.5 秒目は、素材の 4.5 秒（3 本とも）', src(2.5).length === 3 && src(2.5).every((v) => Math.abs(v - 4.5) < 1e-6), JSON.stringify(src(2.5)));
  check('詰めたあと 5.5 秒目は、素材の 8.5 秒', src(5.5).every((v) => Math.abs(v - 8.5) < 1e-6));
  const sounds = flat.clips.filter((c) => c.kind === 'audio');
  check('音も同じに割れる', sounds.length === 3 && sounds.every((s) => bands.some((b) => Math.abs(b.start - s.start) < 1e-6 && Math.abs(b.sourceIn - s.sourceIn) < 1e-6)));
  const inner = n.nested.clips;
  check('中の映像と音のつなぎが保たれる', inner.filter((c) => c.kind === 'audio').every((s) => partnerOf(n.nested, s)?.kind === 'video'));
  const titles = flat.clips.filter((c) => c.kind === 'text');
  check('見出しは割れずに縮む（全体にかかったまま）', titles.length === 1 && titles[0].start === 0 && Math.abs(titles[0].duration - 7) < 1e-6, JSON.stringify(titles.map((t) => [t.start, t.duration])));
  const nextClip = r.sequence.clips.find((c) => c.mediaId === 'next');
  check('後ろのクリップが寄る', Math.abs(nextClip.start - 7) < 1e-6, String(nextClip.start));
  check('並び順は変えない', r.sequence.clips.findIndex((c) => c.id === 'n1') === seq.clips.findIndex((c) => c.id === 'n1'));
  check('まとめたクリップでなければ何もしない', removeRangesInNest(seq, after.id, cuts).sequence === seq);
}

// ---- まとめたクリップを外から切ると、中身にも移る ----
{
  const { bakeNests, nestClips, nestedLength, flattenNests, joinClips, canJoin } = await import('../src/model/nest.ts');
  const { buildThreeBand } = await import('../src/model/threeBand.ts');
  const { placeWithSound, reconcileLinks, partnerOf } = await import('../src/model/links.ts');
  const { createSequence, clipFromAsset } = await import('../src/model/factory.ts');
  const { tracksOf, splitAt, trimClip, removeClips } = await import('../src/model/ops.ts');

  /** アプリの apply と同じ: 操作 → 中身へ移す → つなぎを揃える。 */
  const run = (seq, fn) => reconcileLinks(seq, bakeNests(fn(seq)));
  const base = createSequence();
  const v1 = tracksOf(base, 'video')[0];
  let seq = placeWithSound(base, [{ ...clipFromAsset({ id: 'talk', kind: 'video', duration: 20 }, v1.id, 0), duration: 8 }], false, () => true);
  seq = buildThreeBand(seq, seq.clips.find((c) => c.kind === 'video'), { width: 1920, height: 1080 }, { titleStyle: { content: '見出し', role: 'design' }, titleText: '見出し' });
  seq = nestClips(seq, seq.clips.map((c) => c.id), '3分割', 'n1').sequence;
  const look = (s) => flattenNests(s).clips.filter((c) => c.kind !== 'text').map((c) => [c.kind, +c.start.toFixed(4), +c.duration.toFixed(4), +c.sourceIn.toFixed(4)]).sort().join('|');

  const split = run(seq, (s) => splitAt(s, 3, ['n1']));
  const [left, right] = split.clips.filter((c) => c.kind === 'nest').sort((a, b) => a.start - b.start);
  check('分割すると、左の中身は頭の 3 秒だけ', Math.abs(nestedLength(left) - 3) < 1e-6 && left.sourceIn === 0, String(nestedLength(left)));
  check('右の中身は残りの 5 秒だけ（頭は 0 から）', Math.abs(nestedLength(right) - 5) < 1e-6 && right.sourceIn === 0 && Math.min(...right.nested.clips.map((c) => c.start)) === 0);
  const rightBand = right.nested.clips.find((c) => c.kind === 'video');
  check('右の中身の帯は、素材の 3 秒目から', Math.abs(rightBand.sourceIn - 3) < 1e-6, String(rightBand.sourceIn));
  check('見た目は、中身へ移す前と同じ', look(split) === look(splitAt(seq, 3, ['n1'])), `${look(split)}\n${look(splitAt(seq, 3, ['n1']))}`);
  check('中の映像と音のつなぎが保たれる', [left, right].every((n) => n.nested.clips.filter((c) => c.kind === 'audio').every((a) => partnerOf(n.nested, a)?.kind === 'video')));
  check('見出しも切った所で分かれる', left.nested.clips.some((c) => c.kind === 'text' && Math.abs(c.duration - 3) < 1e-6) && right.nested.clips.some((c) => c.kind === 'text' && c.start === 0 && Math.abs(c.duration - 5) < 1e-6));

  const trimmed = run(seq, (s) => trimClip(s, 'n1', 'left', 2));
  const t = trimmed.clips.find((c) => c.id === 'n1');
  check('左を詰めると、中身も頭が詰まる', t.sourceIn === 0 && Math.abs(nestedLength(t) - 6) < 1e-6, `${t.sourceIn} ${nestedLength(t)}`);
  check('詰めたあとの見た目は同じ', look(trimmed) === look(trimClip(seq, 'n1', 'left', 2)));

  const deleted = run(split, (s) => removeClips(s, [left.id], true));
  const only = deleted.clips.filter((c) => c.kind === 'nest');
  check('左を消すと、右の中身だけが残る', only.length === 1 && Math.abs(nestedLength(only[0]) - 5) < 1e-6);

  check('分割した 2 本は繋げる', canJoin(left, right));
  const joined = run(split, (s) => joinClips(s, [left.id, right.id]));
  const j = joined.clips.filter((c) => c.kind === 'nest');
  check('繋ぐと 1 本・中身も 8 秒に戻る', j.length === 1 && Math.abs(j[0].duration - 8) < 1e-6 && Math.abs(nestedLength(j[0]) - 8) < 1e-6);
  check('繋いだ見た目は元と同じ', look(joined) === look(seq), `${look(joined)}\n${look(seq)}`);
  check('繋ぐと中身の切れ目も消える（帯 3 本・音 1 本・見出し 1 枚）', j[0].nested.clips.filter((c) => c.kind === 'video').length === 3 && j[0].nested.clips.filter((c) => c.kind === 'audio').length === 1 && j[0].nested.clips.filter((c) => c.kind === 'text').length === 1);
  check('繋いだ中身のつなぎも保たれる', j[0].nested.clips.filter((c) => c.kind === 'audio').every((x) => partnerOf(j[0].nested, x)?.kind === 'video'));

  // まとめの中のまとめ
  const extra = { ...clipFromAsset({ id: 'more', kind: 'video', duration: 4 }, v1.id, 8), id: 'extra' };
  let deep = nestClips({ ...seq, clips: [...seq.clips, extra] }, ['n1', 'extra'], '外', 'outer').sequence;
  deep = run(deep, (s) => splitAt(s, 5, ['outer']));
  const outerRight = deep.clips.filter((c) => c.kind === 'nest').sort((a, b) => b.start - a.start)[0];
  const innerNest = outerRight.nested.clips.find((c) => c.kind === 'nest');
  check('まとめの中のまとめも切り直す', innerNest.sourceIn === 0 && Math.abs(nestedLength(innerNest) - 3) < 1e-6, `${innerNest.sourceIn} ${nestedLength(innerNest)}`);
  check('ずれが無ければ同じもの', bakeNests(seq) === seq);
}

// ---- 3 分割のレイアウト（顔の位置） ----
{
  const { buildThreeBand, relayoutThreeBand } = await import('../src/model/threeBand.ts');
  const { faceSource, FACE_POSITIONS } = await import('../src/model/kit.ts');
  const { createSequence, baseClip } = await import('../src/model/factory.ts');
  const { removeRanges, removeRangesInNest } = await import('../src/model/tempo.ts');

  check('顔の位置は 5 つ', FACE_POSITIONS.length === 5);
  const seq0 = createSequence();
  const vt = seq0.tracks.find((t) => t.kind === 'video');
  const src = { ...baseClip('video', vt.id), mediaId: 'm', start: 0, duration: 6 };
  const media = { width: 1920, height: 1080 };
  const bandsOf = (s) => s.clips.filter((c) => c.kind === 'video').sort((a, b) => a.crop.dy - b.crop.dy || a.start - b.start);
  const aspectOk = (c) => Math.abs((c.crop.sw * 1920) / (c.crop.sh * 1080) - (c.crop.dw * 1080) / (c.crop.dh * 1920)) < 1e-6;
  for (const { key, label } of FACE_POSITIONS) {
    const built = buildThreeBand({ ...seq0, clips: [src] }, src, media, { sources: { bottom: faceSource(key) } });
    const face = bandsOf(built)[2];
    const right = face.crop.sx + face.crop.sw > 0.999;
    const left = face.crop.sx < 0.001;
    const bottom = face.crop.sy + face.crop.sh > 0.999;
    const top = face.crop.sy < 0.001;
    const want = { bottomRight: right && bottom, bottomLeft: left && bottom, topRight: right && top, topLeft: left && top, center: !right && !left && !top && !bottom }[key];
    check(`${label}: 顔の帯がその位置を切り抜く`, want, JSON.stringify(face.crop));
    check(`${label}: 絵はつぶれない`, aspectOk(face));
  }
  const plain = buildThreeBand({ ...seq0, clips: [src] }, src, media);
  const leftBuilt = buildThreeBand({ ...seq0, clips: [src] }, src, media, { sources: { bottom: faceSource('bottomLeft') } });
  check('顔の位置だけ決めても、上と中は中心から', JSON.stringify(bandsOf(leftBuilt).slice(0, 2).map((c) => c.crop)) === JSON.stringify(bandsOf(plain).slice(0, 2).map((c) => c.crop)));

  // 組んだあとで付け替える（間を詰めて帯が何本にも分かれていても全部）
  const titled = buildThreeBand({ ...seq0, clips: [src] }, src, media, { titleStyle: { content: '見出し', role: 'design' }, titleText: '見出し' });
  let cut = titled;
  for (const band of bandsOf(titled)) cut = removeRanges(cut, band.id, [{ start: 2, end: 3 }]).sequence;
  check('詰めて帯が 6 本になっている', bandsOf(cut).length === 6, String(bandsOf(cut).length));
  const mediaOf = () => media;
  const moved = relayoutThreeBand(cut, { bottom: faceSource('topRight') }, mediaOf);
  const faces = bandsOf(moved.sequence).filter((c) => c.crop.dy > 0.6);
  check('付け替えると、顔の帯は全部その位置に', faces.length === 2 && faces.every((c) => c.crop.sx + c.crop.sw > 0.999 && c.crop.sy < 0.001));
  check('付け替えても時間は変わらない', JSON.stringify(bandsOf(moved.sequence).map((c) => [c.start, c.duration, c.sourceIn])) === JSON.stringify(bandsOf(cut).map((c) => [c.start, c.duration, c.sourceIn])));
  check('付け替えても絵はつぶれない', bandsOf(moved.sequence).every(aspectOk));
  const back = relayoutThreeBand(moved.sequence, undefined, mediaOf);
  check('「中心から」で元の切り抜きに戻る', JSON.stringify(bandsOf(back.sequence).map((c) => c.crop)) === JSON.stringify(bandsOf(cut).map((c) => c.crop)));
  const kitTitle = relayoutThreeBand(cut, undefined, mediaOf, { color: '#123456', role: 'design' });
  const t = kitTitle.sequence.clips.find((c) => c.kind === 'text');
  check('自分の型なら見出しの体裁も付け替える（文言はそのまま）', t.text.color === '#123456' && t.text.content === '見出し');
  check('素材の大きさが分からない帯は変えない', relayoutThreeBand(cut, { bottom: faceSource('topLeft') }, () => null).changed === 0);
}

// ---- まとめたクリップをシーンで分割 ----
{
  const { nestSceneClips, nestSceneTimes, splitClipAtTimes } = await import('../src/model/analysisEdits.ts');
  const { buildThreeBand } = await import('../src/model/threeBand.ts');
  const { nestClips, bakeNests, nestedLength, flattenNests } = await import('../src/model/nest.ts');
  const { placeWithSound, reconcileLinks } = await import('../src/model/links.ts');
  const { createSequence, clipFromAsset } = await import('../src/model/factory.ts');
  const { tracksOf } = await import('../src/model/ops.ts');

  const base = createSequence();
  const v1 = tracksOf(base, 'video')[0];
  // 素材の 10 秒目から 8 秒ぶんを、タイムラインの 2 秒目に置く
  let seq = placeWithSound(base, [{ ...clipFromAsset({ id: 'talk', kind: 'video', duration: 30 }, v1.id, 2), sourceIn: 10, duration: 8 }], false, () => true);
  seq = buildThreeBand(seq, seq.clips.find((c) => c.kind === 'video'), { width: 1920, height: 1080 });
  seq = nestClips(seq, seq.clips.map((c) => c.id), '3分割', 'n1').sequence;
  const nest = seq.clips.find((c) => c.id === 'n1');
  const sources = nestSceneClips(nest);
  check('3 分割では、本編の帯（いちばん大きい映像）で調べる', sources.length === 1 && sources[0].crop.dy > 0.1 && sources[0].crop.dy < 0.4, JSON.stringify(sources.map((c) => c.crop.dy)));
  // 素材の 13 秒目と 16 秒目に切り替わり、5 秒目と 25 秒目は使っていない所
  const times = nestSceneTimes(nest, sources[0], [5, 13, 16, 25]);
  check('外のタイムラインの秒に直す（使っていない所は捨てる）', JSON.stringify(times.map((t) => +t.toFixed(6))) === JSON.stringify([5, 8]), JSON.stringify(times));
  const split = reconcileLinks(seq, bakeNests(splitClipAtTimes(seq, 'n1', times).sequence));
  const nests = split.clips.filter((c) => c.kind === 'nest').sort((a, b) => a.start - b.start);
  check('3 本に割れる', nests.length === 3);
  check('それぞれの中身は自分の範囲だけ（3 秒・3 秒・2 秒）', JSON.stringify(nests.map((n) => +nestedLength(n).toFixed(6))) === JSON.stringify([3, 3, 2]));
  const at = (t) => flattenNests(split).clips.filter((c) => c.kind === 'video' && c.start - 1e-6 <= t && t < c.start + c.duration - 1e-6).map((c) => +(c.sourceIn + (t - c.start)).toFixed(6));
  check('割ったあと 6 秒目は素材の 14 秒目（3 本とも）', JSON.stringify(at(6)) === JSON.stringify([14, 14, 14]), JSON.stringify(at(6)));
  const empty = { ...nest, nested: { ...nest.nested, clips: nest.nested.clips.filter((c) => c.kind !== 'video') } };
  check('映像の無いまとめでは調べない', nestSceneClips(empty).length === 0);
}

// ---- まとめたクリップで見どころを探す・まとめを解く ----
{
  const { nestScan, nestAudibleMedia, keepNestRange, appendNestRange, findHighlights } = await import('../src/model/highlights.ts');
  const { nestClips, unnestClips, bakeNests, nestedLength } = await import('../src/model/nest.ts');
  const { buildThreeBand } = await import('../src/model/threeBand.ts');
  const { removeRangesInNest } = await import('../src/model/tempo.ts');
  const { placeWithSound, reconcileLinks } = await import('../src/model/links.ts');
  const { createSequence, clipFromAsset } = await import('../src/model/factory.ts');
  const { tracksOf } = await import('../src/model/ops.ts');

  // 20 分の録画の 5 分目から 10 分を 3 分割にしてまとめる。録画の 9 分目（まとめの 4 分目）に大笑い
  const base = createSequence();
  const v1 = tracksOf(base, 'video')[0];
  let seq = placeWithSound(base, [{ ...clipFromAsset({ id: 'rec', kind: 'video', duration: 1200 }, v1.id, 0), sourceIn: 300, duration: 600 }], false, () => true);
  seq = buildThreeBand(seq, seq.clips.find((c) => c.kind === 'video'), { width: 1920, height: 1080 });
  seq = nestClips(seq, seq.clips.map((c) => c.id), '3分割', 'n1').sequence;
  const levels = new Float32Array(1200).map((_, i) => (i % 13 < 2 ? -55 : -30) + ((i * 7919) % 5) * 0.4);
  for (let i = 540; i < 548; i++) levels[i] = -17;
  const bright = new Float32Array(1200).fill(-20);
  const scanOf = (id) => (id === 'rec' ? { levels, bright } : null);
  const nest = seq.clips.find((c) => c.id === 'n1');
  check('鳴っている素材は録画 1 本（3 本の帯の映像は数えない）', JSON.stringify(nestAudibleMedia(nest)) === JSON.stringify(['rec']), JSON.stringify(nestAudibleMedia(nest)));
  const mapped = nestScan(nest, scanOf);
  check('まとめの秒に写す（まとめの 240 秒目＝録画の 540 秒目）', mapped.levels.length === 600 && mapped.levels[240] === -17 && mapped.levels[239] !== -17, `${mapped.levels[240]} ${mapped.levels[239]}`);
  const found = findHighlights(mapped.levels, { length: 45, count: 3 });
  check('まとめの中で見どころが見つかる（4 分目）', found.length > 0 && found[0].start <= 240 && found[0].end > 247, JSON.stringify(found[0]));
  // 間を詰めたまとめでも、詰めた後の秒に正しく写る（120〜180 秒を詰める）
  const cut = removeRangesInNest(seq, 'n1', [{ start: 120, end: 180 }]).sequence;
  const cutNest = cut.clips.find((c) => c.id === 'n1');
  const cutMapped = nestScan(cutNest, scanOf);
  check('詰めたまとめでは 60 秒前へずれる', cutMapped.levels.length === 540 && cutMapped.levels[180] === -17 && cutMapped.levels[240] !== -17, `${cutMapped.levels[180]} ${cutMapped.levels[240]}`);
  // ここだけ残す・後ろに足す
  const kept = reconcileLinks(seq, bakeNests(keepNestRange(seq, 'n1', { start: 200, end: 245 })));
  const k = kept.clips.find((c) => c.id === 'n1');
  check('ここだけ残すと 45 秒・中身も 45 秒', Math.abs(k.duration - 45) < 1e-6 && Math.abs(nestedLength(k) - 45) < 1e-6 && k.start === 0);
  check('残した中身は録画の 500 秒目から', Math.min(...k.nested.clips.filter((c) => c.kind === 'video').map((c) => c.sourceIn)) === 500);
  const added = reconcileLinks(seq, bakeNests(appendNestRange(seq, 'n1', { start: 200, end: 245 }, 'n2')));
  const n2 = added.clips.find((c) => c.id === 'n2');
  check('後ろに足すと、元のまとめはそのまま・写しが後ろに 45 秒', added.clips.find((c) => c.id === 'n1').duration === 600 && n2.start === 600 && Math.abs(n2.duration - 45) < 1e-6 && Math.abs(nestedLength(n2) - 45) < 1e-6);
  // まとめを解く（複数）
  const both = unnestClips(added, ['n1', 'n2']);
  check('2 本まとめて解くと、まとめたクリップが無くなる', both.clips.every((c) => c.kind !== 'nest'));
  check('解いた中身は 3 本の帯 × 2 と音 × 2', both.clips.filter((c) => c.kind === 'video').length === 6 && both.clips.filter((c) => c.kind === 'audio').length === 2, `${both.clips.filter((c) => c.kind === 'video').length}/${both.clips.filter((c) => c.kind === 'audio').length}`);
  check('解いた写しは 600 秒目から 45 秒', both.clips.filter((c) => c.kind === 'audio').some((c) => c.start === 600 && Math.abs(c.duration - 45) < 1e-6 && c.sourceIn === 500));
}

// ---- 映像と音のつなぎ ----
{
  const { placeWithSound, reconcileLinks, unlinkClips, partnerOf } = await import('../src/model/links.ts');
  const { createSequence, clipFromAsset } = await import('../src/model/factory.ts');
  const { moveClips, trimClip, splitAt, removeClips, removeTrack, placeClip, tracksOf } = await import('../src/model/ops.ts');
  const { slipClip } = await import('../src/model/editOps.ts');

  const base = createSequence(); // V1 V2 T1 A1 A2
  const v1 = tracksOf(base, 'video')[0];
  const a1 = tracksOf(base, 'audio')[0];
  const a2 = tracksOf(base, 'audio')[1];
  const yes = () => true;
  /** 操作をして、アプリと同じく揃え直す。 */
  const run = (seq, fn) => reconcileLinks(seq, fn(seq));
  const pairOf = (seq, mediaId) => {
    const picture = seq.clips.find((c) => c.kind === 'video' && c.mediaId === mediaId);
    return { picture, sound: picture && partnerOf(seq, picture) };
  };
  const synced = (a, b) => ['start', 'duration', 'sourceIn', 'speed'].every((k) => Math.abs(a[k] - b[k]) < 1e-6);

  const first = clipFromAsset({ id: 'm1', kind: 'video', duration: 10 }, v1.id, 0);
  let seq = placeWithSound(base, [first], false, yes);
  let { picture, sound } = pairOf(seq, 'm1');
  check('動画を置くと、音が音声レーンに並ぶ', !!sound && sound.kind === 'audio' && sound.trackId === a1.id);
  check('映像と音は同じつなぎを持つ', !!picture.linkId && picture.linkId === sound.linkId);
  check('映像の側は鳴らさない', picture.muted === true && sound.muted === false);
  check('音のない動画には作らない', !placeWithSound(base, [first], false, () => false).clips.some((c) => c.kind === 'audio'));

  // 既に BGM がある音声レーンには置かない
  const bgm = { ...clipFromAsset({ id: 'bgm', kind: 'audio', duration: 30 }, a1.id, 0) };
  const withBgm = placeWithSound(placeClip(base, bgm), [first], false, yes);
  check('BGM のある A1 を避けて A2 に置く', pairOf(withBgm, 'm1').sound.trackId === a2.id);
  check('BGM は消えない', withBgm.clips.some((c) => c.id === bgm.id && c.duration === 30));

  // 動かす
  let moved = run(seq, (s) => moveClips(s, [picture.id], 3, 0));
  let p2 = pairOf(moved, 'm1');
  check('映像を動かすと、音も同じだけ動く', p2.sound.start === 3 && synced(p2.picture, p2.sound));
  // 音の側の端を縮める
  moved = run(seq, (s) => trimClip(s, sound.id, 'right', -4));
  p2 = pairOf(moved, 'm1');
  check('音を縮めると、映像も縮む', Math.abs(p2.picture.duration - 6) < 1e-6 && synced(p2.picture, p2.sound));
  moved = run(seq, (s) => trimClip(s, picture.id, 'left', 2));
  p2 = pairOf(moved, 'm1');
  check('映像の頭を詰めると、音のイン点も同じだけ進む', Math.abs(p2.sound.sourceIn - 2) < 1e-6 && synced(p2.picture, p2.sound));
  moved = run(seq, (s) => slipClip(s, picture.id, 1.5, 20));
  p2 = pairOf(moved, 'm1');
  check('スリップも音が付いてくる', Math.abs(p2.sound.sourceIn - p2.picture.sourceIn) < 1e-6 && p2.picture.sourceIn > 0);

  // 分割
  const split = run(seq, (s) => splitAt(s, 4, [picture.id]));
  const pictures = split.clips.filter((c) => c.kind === 'video').sort((a, b) => a.start - b.start);
  const sounds = split.clips.filter((c) => c.kind === 'audio').sort((a, b) => a.start - b.start);
  check('映像を割ると、音も同じ所で割れる', pictures.length === 2 && sounds.length === 2 && sounds[1].start === 4);
  check('割れた同士が 1 組ずつつながる', pictures.every((p, i) => p.linkId === sounds[i].linkId) && pictures[0].linkId !== pictures[1].linkId);

  // 削除（リップル）。後ろにもう 1 組あるとき、音声レーンも詰まる
  const second = clipFromAsset({ id: 'm2', kind: 'video', duration: 5 }, v1.id, 10);
  let two = placeWithSound(seq, [second], false, yes);
  check('続けて置いた動画の音も同じレーンに並ぶ', pairOf(two, 'm2').sound.trackId === a1.id);
  two = run(two, (s) => removeClips(s, [pairOf(s, 'm1').picture.id], true));
  check('映像を消すと、音も消える', !two.clips.some((c) => c.mediaId === 'm1'));
  const after = pairOf(two, 'm2');
  check('リップル削除で、音声レーンも詰まる', after.picture.start === 0 && after.sound.start === 0, `${after.picture.start} ${after.sound.start}`);

  // 上書きで音が消された（同じ所へ別の音を置いた）ときは、映像は残す
  const over = { ...clipFromAsset({ id: 'voice', kind: 'audio', duration: 20 }, a1.id, 0) };
  const covered = run(seq, (s) => placeClip(s, over));
  const left = covered.clips.find((c) => c.id === picture.id);
  check('音を上書きされても、映像は残る', !!left && !left.linkId);

  // 音声レーンごと消したら、映像の音を戻す
  const noTrack = run(seq, (s) => removeTrack(s, a1.id));
  const back = noTrack.clips.find((c) => c.id === picture.id);
  check('音声レーンを消すと、映像の音が戻る', !!back && !back.linkId && back.muted === false);

  // つなぎを外すと、別々に動く
  const free = unlinkClips(seq, [picture.id]);
  const freeMoved = run(free, (s) => moveClips(s, [picture.id], 2, 0));
  check('つなぎを外すと、音は付いてこない', freeMoved.clips.find((c) => c.id === sound.id).start === 0);
  check('つなぎを外しても、音は音声レーンの側で鳴り続ける', free.clips.find((c) => c.id === sound.id).muted === false);

  // つなぎの無いプロジェクトは触らない
  const plain = placeClip(base, first);
  check('つなぎが無ければ、揃え直しは何もしない', reconcileLinks(plain, plain) === plain);
}

// ---- まとめる（ネスト）と、繋ぐ ----
{
  const { nestClips, flattenNests, unnestClip, updateAt, sequenceAt, joinClips, canJoin } = await import('../src/model/nest.ts');
  const { placeWithSound, reconcileLinks, partnerOf } = await import('../src/model/links.ts');
  const { createSequence, clipFromAsset, textClip } = await import('../src/model/factory.ts');
  const { splitAt, tracksOf, trimClip, moveClips } = await import('../src/model/ops.ts');
  const { buildThreeBand } = await import('../src/model/threeBand.ts');

  const base = createSequence();
  const v1 = tracksOf(base, 'video')[0];
  const t1 = tracksOf(base, 'text')[0];
  const run = (seq, fn) => reconcileLinks(seq, fn(seq));

  // 動画（音つき）を 3 分割にして、まとめる
  const video = clipFromAsset({ id: 'm1', kind: 'video', duration: 20 }, v1.id, 5);
  let seq = placeWithSound(base, [video], false, () => true);
  const picture = seq.clips.find((c) => c.kind === 'video');
  seq = run(seq, (s) => buildThreeBand(s, picture, { width: 1920, height: 1080 }, { titleStyle: { content: '見出し' }, titleText: '見出し' }));
  const before = seq;
  const created = seq.clips.filter((c) => c.kind !== 'audio').map((c) => c.id);
  const { sequence: nested, id } = nestClips(seq, created, '3分割', 'NEST');
  check('まとめると 1 本になる', nested.clips.length === 1 && nested.clips[0].kind === 'nest' && id === 'NEST', JSON.stringify(nested.clips.map((c) => c.kind)));
  const nest = nested.clips[0];
  check('つないだ音も一緒に中へ入る', nest.nested.clips.filter((c) => c.kind === 'audio').length === 1);
  check('空になった 3 本目の映像トラックは片付ける（2 本は残す）', nested.tracks.filter((t) => t.kind === 'video').length === 2 && before.tracks.filter((t) => t.kind === 'video').length === 3);
  check('中身の時刻は、まとめたクリップの頭から', nest.start === 5 && nest.nested.clips.every((c) => c.start === 0) && nest.duration === 20);
  check('揃え直しで中身が崩れない', run(before, () => nested) === nested || run(before, () => nested).clips.length === 1);

  // 展開すると、元と同じ時刻・同じ並びで映る
  const flat = flattenNests(nested);
  const orig = before.clips.filter((c) => c.kind !== 'text').sort((a, b) => a.start - b.start);
  check('展開すると、中身が元の時刻に並ぶ', flat.clips.length === before.clips.length && flat.clips.every((c) => c.start === 5 && c.duration === 20));
  check('展開した中身の id は重ならない', new Set(flat.clips.map((c) => c.id)).size === flat.clips.length);
  check('展開した映像と音は、つながったまま', flat.clips.some((c) => c.kind === 'audio' && partnerOf(flat, c)));
  check('展開しても、描く順は元のまま（背景 → 本編 → 顔）', (() => {
    const order = flat.tracks.map((t) => t.id);
    const vids = flat.clips.filter((c) => c.kind === 'video').sort((a, b) => order.indexOf(a.trackId) - order.indexOf(b.trackId));
    const origV = before.clips.filter((c) => c.kind === 'video').sort((a, b) => before.tracks.findIndex((t) => t.id === a.trackId) - before.tracks.findIndex((t) => t.id === b.trackId));
    return vids.map((c) => c.crop.dy).join() === origV.map((c) => c.crop.dy).join();
  })());
  check('まとめたクリップが無ければ、展開しても同じもの', flattenNests(before) === before);

  // まとめたクリップの頭を詰めると、中身もその範囲だけ映る
  const trimmed = trimClip(nested, 'NEST', 'left', 4);
  const tflat = flattenNests(trimmed);
  check('頭を詰めると、中身も詰まる', tflat.clips.every((c) => Math.abs(c.start - 9) < 1e-6 && Math.abs(c.duration - 16) < 1e-6));
  check('映像の素材も、詰めたぶん先から', tflat.clips.filter((c) => c.kind === 'video').every((c) => Math.abs(c.sourceIn - 4) < 1e-6));
  // 動かすと、中身も一緒に
  const moved = moveClips(nested, ['NEST'], 10, 0);
  check('動かすと、中身も一緒に動く', flattenNests(moved).clips.every((c) => c.start === 15));

  // 中に入って編集する
  const inner = sequenceAt(nested, ['NEST']);
  check('中身をたどれる', inner && inner.clips.length === nest.nested.clips.length);
  const edited = updateAt(nested, ['NEST'], (s) => ({ ...s, clips: s.clips.map((c) => (c.kind === 'text' ? { ...c, text: { ...c.text, content: '直した' } } : c)) }));
  check('中で直すと、外のまとめたクリップに入る', sequenceAt(edited, ['NEST']).clips.find((c) => c.kind === 'text').text.content === '直した');
  const longer = updateAt(nested, ['NEST'], (s) => ({ ...s, clips: s.clips.map((c) => ({ ...c, duration: 25 })) }));
  check('中で伸ばすと、まとめたクリップも伸びる', longer.clips[0].duration === 25);
  const cutOutside = trimClip(nested, 'NEST', 'right', -8);
  const keep = updateAt(cutOutside, ['NEST'], (s) => ({ ...s, clips: s.clips.map((c) => (c.kind === 'text' ? { ...c, text: { ...c.text, content: 'x' } } : c)) }));
  check('外で終わりを詰めてあれば、中で直しても長さは保つ', keep.clips[0].duration === 12);

  // まとめを解く
  const back = unnestClip(nested, 'NEST');
  check('まとめを解くと、元の時刻・トラックへ戻る', back.clips.length === before.clips.length && back.clips.every((c) => c.start === 5 && before.tracks.some((t) => t.id === c.trackId)));
  check('まとめを解いても、映像と音はつながったまま', back.clips.some((c) => c.kind === 'audio' && partnerOf(back, c)));
  check('1 本だけでは、まとめない', nestClips(before, [created[0]]).id === null || nestClips(before, [created[0]]).sequence.clips.length > 1);

  // 繋ぐ（分割を元に戻す）
  const one = placeWithSound(base, [clipFromAsset({ id: 'm2', kind: 'video', duration: 10 }, v1.id, 0)], false, () => true);
  const split = run(one, (s) => splitAt(s, 4, [s.clips.find((c) => c.kind === 'video').id]));
  const pieces = split.clips.filter((c) => c.kind === 'video').sort((a, b) => a.start - b.start);
  check('（前提）分割すると 2 本', pieces.length === 2 && canJoin(pieces[0], pieces[1]));
  const joined = run(split, (s) => joinClips(s, [pieces[0].id, pieces[1].id]));
  const jv = joined.clips.filter((c) => c.kind === 'video');
  const ja = joined.clips.filter((c) => c.kind === 'audio');
  check('繋ぐと 1 本に戻る', jv.length === 1 && jv[0].start === 0 && Math.abs(jv[0].duration - 10) < 1e-6 && jv[0].sourceIn === 0);
  check('繋ぐと、つないだ音も 1 本に戻る', ja.length === 1 && Math.abs(ja[0].duration - 10) < 1e-6 && partnerOf(joined, jv[0])?.id === ja[0].id);
  // 間を消して詰めたものは繋がない（話が飛ぶので）
  const three = run(one, (s) => splitAt(splitAt(s, 3, [s.clips.find((c) => c.kind === 'video').id]), 6));
  const vs = three.clips.filter((c) => c.kind === 'video').sort((a, b) => a.start - b.start);
  const gapped = { ...three, clips: three.clips.filter((c) => !(c.start === 3 && c.duration === 3)).map((c) => (c.start === 6 ? { ...c, start: 3 } : c)) };
  const g = gapped.clips.filter((c) => c.kind === 'video').sort((a, b) => a.start - b.start);
  check('間を消したものは繋がない', !canJoin(g[0], g[1]) && joinClips(gapped, g.map((c) => c.id)) === gapped, JSON.stringify(vs.map((c) => [c.start, c.sourceIn])));
  const textA = textClip(t1.id, 0, 2), textB = textClip(t1.id, 2, 2);
  check('テロップは繋がない', !canJoin(textA, textB));
}

// ---- 声の指紋で話者を見分けられるか ----
{
  const { voicePrint, similarity, pickSpeaker } = await import('../src/engine/voiceprint.ts');

  const SR = 24000;
  /** 種を固定した乱数。毎回同じ音になるので、数字がそのまま比べられる。 */
  const rng = (seed) => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

  /**
   * 声のつもりの音を作る。基本の高さの倍音を、フォルマント（声道の共鳴）の
   * 形で重みづけして足す。息継ぎを入れ、高さもゆっくり揺らす。
   */
  function synth({ f0, formants, seconds, seed, gain = 0.5 }) {
    const rand = rng(seed);
    const n = Math.floor(SR * seconds);
    const out = new Float32Array(n);
    const harmonics = Math.min(40, Math.floor(SR / 2 / f0));
    const phase = new Float64Array(harmonics + 1);
    let jitter = 0;
    for (let i = 0; i < n; i += 1) {
      const t = i / SR;
      // 0.28 秒ごとに音節、そのうち 0.06 秒は息継ぎ
      const inSyllable = (t % 0.28) < 0.22;
      const env = inSyllable ? 0.35 + 0.65 * Math.sin((Math.PI * (t % 0.28)) / 0.22) : 0;
      if (i % 200 === 0) jitter = (rand() - 0.5) * 0.06;
      const f = f0 * (1 + jitter);
      let sample = 0;
      for (let h = 1; h <= harmonics; h += 1) {
        const hz = f * h;
        let amp = 1 / h; // 声帯の音は高い倍音ほど弱い
        let shape = 0.02;
        for (const F of formants) shape += 1 / (1 + Math.pow((hz - F) / 110, 2));
        amp *= shape;
        phase[h] += (2 * Math.PI * hz) / SR;
        sample += amp * Math.sin(phase[h]);
      }
      out[i] = gain * env * sample * 0.08 + (rand() - 0.5) * 0.002;
    }
    return out;
  }

  const A = { f0: 208, formants: [720, 1280, 2800] }; // 高めの声
  const B = { f0: 116, formants: [500, 1500, 2400] }; // 低めの声

  const printOf = (spec, seed, gain) => voicePrint(synth({ ...spec, seconds: 1.6, seed, gain }), SR);

  const anchorA = printOf(A, 1);
  const anchorB = printOf(B, 2);
  check('手本の指紋が取れる', !!anchorA && !!anchorB);
  check('高さを当てられる（高い声）', Math.abs(anchorA.pitch - A.f0) / A.f0 < 0.08, `${anchorA.pitch.toFixed(1)}Hz`);
  check('高さを当てられる（低い声）', Math.abs(anchorB.pitch - B.f0) / B.f0 < 0.08, `${anchorB.pitch.toFixed(1)}Hz`);

  const anchors = [{ id: 'A', print: anchorA }, { id: 'B', print: anchorB }];
  let right = 0;
  let total = 0;
  const margins = [];
  for (let i = 0; i < 6; i += 1) {
    for (const [name, spec] of [['A', A], ['B', B]]) {
      const print = printOf(spec, 100 + i * 7 + (name === 'A' ? 0 : 3));
      const decision = pickSpeaker(print, anchors);
      total += 1;
      if (decision.id === name) right += 1;
      margins.push(decision.margin);
    }
  }
  check('12 区間すべてを正しく振り分ける', right === total, `${right} / ${total}`);
  const worst = Math.min(...margins);
  check('いちばん迷った所でも差がある', worst > 0.02, `いちばん小さい差 ${worst.toFixed(3)}`);

  // 同じ人どうしは、違う人どうしより必ず近いこと
  const a2 = printOf(A, 31);
  const b2 = printOf(B, 32);
  check('同じ人どうしのほうが近い（高い声）', similarity(anchorA, a2) > similarity(anchorA, b2),
    `${similarity(anchorA, a2).toFixed(3)} 対 ${similarity(anchorA, b2).toFixed(3)}`);
  check('同じ人どうしのほうが近い（低い声）', similarity(anchorB, b2) > similarity(anchorB, a2),
    `${similarity(anchorB, b2).toFixed(3)} 対 ${similarity(anchorB, a2).toFixed(3)}`);

  // 録りの音量で結論が変わらないこと（マイクの近さで振り分けが変わると使えない）
  const quiet = printOf(A, 55, 0.08);
  const loud = printOf(A, 55, 1.0);
  check('小さく録っても同じ人と判る', pickSpeaker(quiet, anchors).id === 'A');
  check('大きく録っても同じ人と判る', pickSpeaker(loud, anchors).id === 'A');

  // ここからが本番。声の高さがほとんど同じ 2 人（音色だけが手がかり）。
  {
    const C = { f0: 190, formants: [700, 1150, 2700] };
    const D = { f0: 196, formants: [560, 1750, 2500] };
    const ac = printOf(C, 201);
    const ad = printOf(D, 202);
    const pair = [{ id: 'C', print: ac }, { id: 'D', print: ad }];
    let ok2 = 0;
    let n2 = 0;
    const m2 = [];
    for (let i = 0; i < 6; i += 1) {
      for (const [name, spec] of [['C', C], ['D', D]]) {
        const decision = pickSpeaker(printOf(spec, 300 + i * 11 + (name === 'C' ? 0 : 5)), pair);
        n2 += 1;
        if (decision.id === name) ok2 += 1;
        m2.push(decision.margin);
      }
    }
    check('高さが近い 2 人でも振り分けられる', ok2 === n2, `${ok2} / ${n2}`);
    check(
      '高さが近いと差は小さくなる',
      Math.min(...m2) < worst,
      `いちばん小さい差 ${Math.min(...m2).toFixed(3)}（高さが違うときは ${worst.toFixed(3)}）`,
    );
  }

  // 声の出ていない所からは指紋を作らない（間や無音で判定してしまわないこと）
  check('無音からは指紋を作らない', voicePrint(new Float32Array(SR), SR) === null);
  check('短すぎる区間からは作らない', voicePrint(new Float32Array(200), SR) === null);
}

// ---- 切り抜き枠を掴むところ ----
{
  const { handleSize, handleSizeFor, handleRect, moveCropRect, CROP_HANDLES } = await import('../src/engine/crop.ts');
  const W = 1080;
  const source = { x: 0, y: 0, w: 1080, h: 1920 };

  // 大きい枠では、つまみは今までどおりの大きさ
  const big = { x: 100, y: 200, w: 800, h: 1200 };
  check('大きい枠ではつまみの大きさは変わらない', handleSizeFor(W, big) === handleSize(W));

  // 小さい枠では、つまみが枠の 1/3 を超えない
  const small = { x: 400, y: 800, w: 120, h: 90 };
  const s = handleSizeFor(W, small);
  check('小さい枠ではつまみが縮む', s < handleSize(W), `${s.toFixed(1)} < ${handleSize(W).toFixed(1)}`);
  check('つまみは枠の 1/3 まで', s <= small.h / 3 + 1e-9, `${s.toFixed(1)} <= ${(small.h / 3).toFixed(1)}`);

  // 真ん中はどのつまみにも取られていない（＝掴んで動かせる）
  const center = { x: small.x + small.w / 2, y: small.y + small.h / 2 };
  const inside = (r, pt) => pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h;
  const taken = CROP_HANDLES.filter((h) => inside(handleRect(W, small, h), center));
  check('小さい枠でも真ん中は掴める', taken.length === 0, `取られているつまみ: ${taken.join(',') || 'なし'}`);

  // 場所だけずらす＝大きさは変わらない
  const moved = moveCropRect(small, 60, -40, source);
  check('ずらしても大きさは変わらない', moved.w === small.w && moved.h === small.h);
  check('ずらした量どおりに動く', moved.x === 460 && moved.y === 760, `${moved.x} / ${moved.y}`);

  // 素材の外へは出ない
  const pushed = moveCropRect(small, 9999, -9999, source);
  check('右へ押しても素材の外へ出ない', pushed.x === source.w - small.w && pushed.y === 0, `${pushed.x} / ${pushed.y}`);
  check('端まで行っても大きさは保つ', pushed.w === small.w && pushed.h === small.h);
}

// ---- 書き起こしの取り込み ----
{
  const {
    parseTimecode, parseTranscript, parseCueFile, parseWhisperJson,
    splitCue, tidyCues, readableDuration, mapSpeakers,
  } = await import('../src/model/transcript.ts');

  check('時刻: 時分秒コンマ', parseTimecode('00:01:02,500') === 62.5);
  check('時刻: 分秒ピリオド', parseTimecode('01:02.500') === 62.5);
  check('時刻: 秒だけ', parseTimecode('7.25') === 7.25);
  check('時刻: 読めないものは null', parseTimecode('あ') === null);

  const srt = [
    '1',
    '00:00:01,000 --> 00:00:03,500',
    '英語どこから喋れんの',
    '',
    '2',
    '00:00:03,500 --> 00:00:05,000',
    'ペラペラペーニョ',
    '',
  ].join('\n');
  const fromSrt = parseCueFile(srt);
  check('SRT を読める', fromSrt.length === 2, `${fromSrt.length} 行`);
  check('SRT の時刻', fromSrt[0].start === 1 && fromSrt[0].end === 3.5);
  eq('SRT の本文', fromSrt[1].text, 'ペラペラペーニョ');

  const vtt = [
    'WEBVTT',
    '',
    'cue-1',
    '00:00:01.000 --> 00:00:03.500 line:90%',
    '<v ルミ>英語どこから喋れんの</v>',
    '',
  ].join('\n');
  const fromVtt = parseCueFile(vtt);
  check('VTT を読める', fromVtt.length === 1, `${fromVtt.length} 行`);
  eq('VTT の飾りは落とす', fromVtt[0].text, '英語どこから喋れんの');
  check('VTT の後ろの設定は時刻に混ぜない', fromVtt[0].end === 3.5, String(fromVtt[0].end));

  const json = JSON.stringify({
    segments: [
      {
        start: 1, end: 4, text: '英語どこから喋れんの', speaker: 'SPEAKER_00',
        words: [
          { word: '英語', start: 1, end: 1.6 },
          { word: 'どこから', start: 1.6, end: 2.6 },
          { word: '喋れんの', start: 2.6, end: 4 },
        ],
      },
      { start: 4, end: 5, text: 'ペラペラペーニョ', speaker: 'SPEAKER_01' },
    ],
  });
  const fromJson = parseWhisperJson(json);
  check('JSON を読める', fromJson.length === 2);
  check('JSON の話者を持つ', fromJson[0].speaker === 'SPEAKER_00');
  check('JSON の単語を持つ', (fromJson[0].words ?? []).length === 3);
  check('中身を見て選り分ける', parseTranscript(json).length === 2 && parseTranscript(srt).length === 2);

  // 割る（単語の時刻あり）
  const byWords = splitCue(fromJson[0], 6);
  check('長い行は割れる', byWords.length > 1, `${byWords.length} 行`);
  check('割っても頭と尻は動かない', byWords[0].start === 1 && byWords[byWords.length - 1].end === 4);
  check('割った時刻は前後しない', byWords.every((c, i) => i === 0 || c.start >= byWords[i - 1].start && c.end >= c.start));
  check('単語の終わりで切れている', byWords.slice(0, -1).every((c) => [1.6, 2.6, 4].includes(c.end)),
    byWords.map((c) => `${c.start}-${c.end}`).join(' '));

  // 割る（単語の時刻なし）
  const plain = { start: 0, end: 4, text: '自動翻訳できるぐらいには英語喋れるの', speaker: null };
  const byChars = splitCue(plain, 8);
  check('単語が無くても割れる', byChars.length > 1, `${byChars.length} 行`);
  check('按分しても頭と尻は動かない', byChars[0].start === 0 && byChars[byChars.length - 1].end === 4);
  check('割った本文をつなぐと元に戻る', byChars.map((c) => c.text.replace(/\n/g, '')).join('') === plain.text,
    byChars.map((c) => c.text.replace(/\n/g, '/')).join(' | '));

  // 短い行を伸ばす
  {
    const r = tidyCues([
      { start: 0, end: 0.2, text: '英語どこから喋れんの', speaker: null },
      { start: 3, end: 3.1, text: 'うそ', speaker: null },
    ], { maxChars: 40 });
    check('短い行を伸ばした', r.extended === 2, `${r.extended} 行`);
    check('伸ばしても次の行にぶつからない', r.cues[0].end <= r.cues[1].start, `${r.cues[0].end} <= ${r.cues[1].start}`);
    check('読める長さに届いている', r.cues[1].end - r.cues[1].start >= readableDuration('うそ') - 1e-9);
  }
  // 次の行がすぐ来るときは、伸ばしきれないことを数える
  {
    const r = tidyCues([
      { start: 0, end: 0.1, text: '英語どこから喋れんの', speaker: null },
      { start: 0.3, end: 3, text: 'ペラペラペーニョ', speaker: null },
    ], { maxChars: 40 });
    check('伸ばしきれない行を数える', r.stillShort === 1, `${r.stillShort} 行`);
    check('それでも重なってはいない', r.cues[0].end <= r.cues[1].start);
  }
  // 伸ばさない指定
  {
    const r = tidyCues([{ start: 0, end: 0.2, text: 'うそ', speaker: null }], { extendShort: false });
    check('伸ばさない指定が効く', r.extended === 0 && r.cues[0].end === 0.2);
  }
  // 先頭のずれ
  {
    const r = tidyCues([{ start: 1, end: 3, text: 'うそ', speaker: null }], { offset: 10 });
    check('先頭のずれを足せる', r.cues[0].start === 11, String(r.cues[0].start));
  }

  // whisper の返しを行にする
  {
    const { cuesFromSegments, cuesFromWords, clipTimeline } = await import('../src/model/transcript.ts');
    const segs = cuesFromSegments([
      { timestamp: [0, 2], text: ' 英語どこから喋れんの' },
      { timestamp: [2.5, null], text: ' は?' },
    ]);
    check('文ごとの結果を行にする', segs.length === 2);
    eq('前後の空白は落とす', segs[0].text, '英語どこから喋れんの');
    check('終わりが無いものを埋める', segs[1].end === 4.5, String(segs[1].end));

    const words = cuesFromWords([
      { timestamp: [0, 0.4], text: '英語' },
      { timestamp: [0.4, 0.9], text: 'どこから' },
      { timestamp: [0.9, 1.4], text: '喋れんの?' },
      { timestamp: [3.0, 3.4], text: 'は?' },
    ]);
    check('間があいたら切る', words.length === 2, `${words.length} 行`);
    eq('つないだ本文', words[0].text, '英語どこから喋れんの?');
    check('単語の時刻を持ち越す', (words[0].words ?? []).length === 3);
    check('行の頭と尻は単語のとおり', words[0].start === 0 && words[0].end === 1.4);

    const long = cuesFromWords(
      Array.from({ length: 10 }, (_, i) => ({ timestamp: [i * 0.2, i * 0.2 + 0.2], text: 'あいう' })),
      { maxChars: 6 },
    );
    check('長くなりすぎたら切る', long.length === 5, `${long.length} 行`);

    // 素材の中の時刻 → タイムライン上の時刻
    const moved = clipTimeline(
      [
        { start: 0, end: 1, text: '前', speaker: null },
        { start: 10, end: 12, text: '中', speaker: null, words: [{ start: 10, end: 12, text: '中' }] },
        { start: 99, end: 100, text: '後', speaker: null },
      ],
      { start: 5, sourceIn: 8, duration: 6, speed: 1 },
    );
    check('使っていない範囲は落とす', moved.length === 1 && moved[0].text === '中',
      moved.map((c) => c.text).join(','));
    check('タイムラインの時刻へ移す', moved[0].start === 7 && moved[0].end === 9,
      `${moved[0].start} / ${moved[0].end}`);
    check('単語の時刻も移す', moved[0].words[0].start === 7);

    // 速さを変えたクリップ
    const fast = clipTimeline([{ start: 4, end: 6, text: 'あ', speaker: null }],
      { start: 0, sourceIn: 0, duration: 5, speed: 2 });
    check('速さを変えても合う', fast[0].start === 2 && fast[0].end === 3, `${fast[0].start} / ${fast[0].end}`);

    // 端が掛かっているものは、掛かっている所だけ
    const edge = clipTimeline([{ start: 0, end: 10, text: 'あ', speaker: null }],
      { start: 0, sourceIn: 4, duration: 3, speed: 1 });
    check('端は切り詰める', edge[0].start === 0 && edge[0].end === 3, `${edge[0].start} / ${edge[0].end}`);
  }

  // 話者の割り当ては出てきた順
  {
    const map = mapSpeakers([
      { start: 0, end: 1, text: 'あ', speaker: 'B' },
      { start: 1, end: 2, text: 'い', speaker: 'A' },
      { start: 2, end: 3, text: 'う', speaker: 'B' },
    ], ['1', '2']);
    check('話者は出てきた順に割り当てる', map.get('B') === '1' && map.get('A') === '2');
  }
}

// ---- 文字起こしに渡す前の下ごしらえ ----
{
  const { voiceSpans, condense, restoreTime, normalize, highpass } = await import('../src/engine/speech.ts');
  const SR = 16000;

  /** 声のつもりの音（倍音つき）を、その区間だけ置いた波形を作る。 */
  const make = (seconds, spans) => {
    const out = new Float32Array(Math.round(seconds * SR));
    for (const [from, to] of spans) {
      for (let i = Math.round(from * SR); i < Math.round(to * SR) && i < out.length; i += 1) {
        const t = i / SR;
        out[i] = 0.5 * Math.sin(2 * Math.PI * 180 * t) + 0.2 * Math.sin(2 * Math.PI * 360 * t);
      }
    }
    return out;
  };

  // 0–1 秒と 3–4 秒だけ声、あいだは無音
  const audio = make(5, [[0, 1], [3, 4]]);
  const spans = voiceSpans(audio, SR);
  check('声のある所を 2 つ見つける', spans.length === 2, spans.map((s) => `${s.start.toFixed(2)}-${s.end.toFixed(2)}`).join(' '));
  check('1 つ目はだいたい 0〜1 秒', spans[0].start <= 0.05 && Math.abs(spans[0].end - 1) < 0.3,
    `${spans[0].start.toFixed(2)}-${spans[0].end.toFixed(2)}`);
  check('2 つ目はだいたい 3〜4 秒', Math.abs(spans[1].start - 3) < 0.3 && Math.abs(spans[1].end - 4) < 0.3,
    `${spans[1].start.toFixed(2)}-${spans[1].end.toFixed(2)}`);

  // 短い息継ぎでは切らない
  const breath = voiceSpans(make(3, [[0, 1], [1.15, 2.5]]), SR);
  check('短い切れ目では切らない', breath.length === 1, `${breath.length} 区間`);

  // 雑音のような一瞬は拾わない
  const blip = voiceSpans(make(3, [[0, 1], [2.0, 2.05]]), SR);
  check('一瞬の音は拾わない', blip.length === 1, `${blip.length} 区間`);

  // 全部無音なら何も見つけない
  check('無音からは何も見つけない', voiceSpans(new Float32Array(SR * 2), SR).length === 0);

  // 繋いで、時刻を戻す
  {
    const packed = condense(audio, SR, spans);
    check('繋ぐと短くなる', packed.audio.length < audio.length,
      `${(packed.audio.length / SR).toFixed(2)} 秒 < ${(audio.length / SR).toFixed(2)} 秒`);
    check('残した割合を返す', packed.kept > 0.3 && packed.kept < 0.8, packed.kept.toFixed(2));

    // 繋いだあとの 0 秒は、元の 1 つ目の頭
    check('頭の時刻はそのまま', Math.abs(restoreTime(packed.map, 0) - spans[0].start) < 1e-6);
    // 2 つ目の頭（繋いだあと）は、元の 2 つ目の頭に戻る
    const second = packed.map[1].at;
    check('2 つ目の頭が元へ戻る', Math.abs(restoreTime(packed.map, second) - spans[1].start) < 1e-6,
      `${restoreTime(packed.map, second).toFixed(2)} / ${spans[1].start.toFixed(2)}`);
    // 戻した時刻は前後しない
    let prev = -1;
    let ordered = true;
    for (let t = 0; t < packed.audio.length / SR; t += 0.05) {
      const at = restoreTime(packed.map, t);
      if (at < prev - 1e-9) ordered = false;
      prev = at;
    }
    check('戻した時刻は前後しない', ordered);
  }

  // 音量を揃える
  {
    const quiet = new Float32Array(1000);
    for (let i = 0; i < quiet.length; i += 1) quiet[i] = 0.02 * Math.sin(i / 5);
    const loud = normalize(quiet);
    const peak = Math.max(...Array.from(loud).map(Math.abs));
    check('小さい音を持ち上げる', Math.abs(peak - 0.95) < 0.01, peak.toFixed(3));
    // すでに大きいものは触らない
    const already = new Float32Array([0.99, -0.99, 0.5]);
    check('大きい音はそのまま', normalize(already) === already);
  }

  // 低い所を落とす
  {
    const n = SR;
    const low = new Float32Array(n);
    const mid = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      low[i] = Math.sin((2 * Math.PI * 20 * i) / SR);
      mid[i] = Math.sin((2 * Math.PI * 500 * i) / SR);
    }
    const rms = (a) => Math.sqrt(Array.from(a).reduce((s, v) => s + v * v, 0) / a.length);
    const lowAfter = rms(highpass(low, SR)) / rms(low);
    const midAfter = rms(highpass(mid, SR)) / rms(mid);
    check('低い音は落ちる', lowAfter < 0.4, lowAfter.toFixed(3));
    check('声の高さは残る', midAfter > 0.9, midAfter.toFixed(3));
  }
}

// ---- 幻の行を落とす ----
{
  const { dropHallucinations } = await import('../src/model/transcript.ts');
  const cue = (start, end, text) => ({ start, end, text, speaker: null });

  const r = dropHallucinations([
    cue(0, 2, '英語どこから喋れんの'),
    cue(2, 4, 'ご視聴ありがとうございました'),
    cue(4, 6, 'ご視聴ありがとうございました。'),
    cue(6, 8, 'ペラペラペーニョ'),
    cue(8, 10, 'ペラペラペーニョ'),
    cue(10, 12, 'あああああああああ'),
    cue(12, 12.5, 'これはどう考えても一息では言い切れない長さの文章である'),
  ]);
  eq('残った本文', r.cues.map((c) => c.text), ['英語どこから喋れんの', 'ペラペラペーニョ']);
  check('決まり文句を 2 つ落とす', r.boilerplate === 2, String(r.boilerplate));
  check('繰り返しを 1 つ落とす', r.repeated === 1, String(r.repeated));
  check('壊れた出力を 2 つ落とす', r.garbled === 2, String(r.garbled));
  check('繰り返しを畳んだぶん尺は伸びる', r.cues[1].end === 10, String(r.cues[1].end));

  // 短い相槌や、正しく繰り返される言葉は落とさない
  const keep = dropHallucinations([cue(0, 0.4, 'は?'), cue(1, 1.4, 'うそ'), cue(2, 2.4, 'は?')]);
  check('離れた同じ相槌は残す', keep.cues.length === 3, `${keep.cues.length} 行`);
  // 「そうそうそう」くらいは壊れた出力にしない
  const three = dropHallucinations([cue(0, 1.5, 'そうそうそう')]);
  check('三回続く言い回しは残す', three.cues.length === 1);
}

// ---- エフェクトを時間で効かせる ----
{
  const { effectAmount, effectIntensity, EFFECT_NEUTRAL, DEFAULT_EFFECT_TIMING } =
    await import('../src/model/effects.ts');

  const head = { start: 0, duration: 0.25, attack: 0, release: 0.2 };
  check('区間の外は効かない', effectAmount(head, 0.5, 3) === 0 && effectAmount(head, -1, 3) === 0);
  check('区間の頭では効いている', effectAmount(head, 0.01, 3) > 0.9, effectAmount(head, 0.01, 3).toFixed(2));
  check('抜けの途中は中くらい', effectAmount(head, 0.15, 3) > 0.1 && effectAmount(head, 0.15, 3) < 0.9,
    effectAmount(head, 0.15, 3).toFixed(2));
  check('区間の終わりでは戻っている', effectAmount(head, 0.249, 3) < 0.1, effectAmount(head, 0.249, 3).toFixed(2));

  // 長さ 0 は「最後まで」
  const rest = { start: 1, duration: 0, attack: 0, release: 0 };
  check('長さ 0 は最後まで', effectAmount(rest, 2.9, 3) === 1 && effectAmount(rest, 0.5, 3) === 0);

  // 立ち上がりと抜けが区間を超えても、はみ出さない
  const tight = { start: 0, duration: 0.2, attack: 1, release: 1 };
  let inside = true;
  for (let t = -0.5; t < 1; t += 0.01) {
    const v = effectAmount(tight, t, 3);
    if (v > 0 && (t <= 0 || t >= 0.2)) inside = false;
    if (v < 0 || v > 1) inside = false;
  }
  check('立ち上がりと抜けは区間の内側に収まる', inside);

  // 素通しの値へ戻る（明るさは 0 ではなく 0.5 が素通し）
  const dark = { id: 'x', type: 'brightness', intensity: 0.1, timing: head };
  check('効いていない所は素通しの値', Math.abs(effectIntensity(dark, 1.0, 3) - EFFECT_NEUTRAL.brightness) < 1e-9,
    String(effectIntensity(dark, 1.0, 3)));
  check('効いている所は掛けた値', Math.abs(effectIntensity(dark, 0.01, 3) - 0.1) < 0.02,
    String(effectIntensity(dark, 0.01, 3)));

  // 時間の指定が無ければ、これまでどおり
  const plain = { id: 'y', type: 'blur', intensity: 0.4 };
  check('指定が無ければ強さそのまま', effectIntensity(plain, 0, 3) === 0.4 && effectIntensity(plain, 2, 3) === 0.4);

  // 既定の形は「頭だけ」
  check('既定は頭で効く', effectAmount(DEFAULT_EFFECT_TIMING, 0.01, 3) > 0.9);
}

// ---- 外で組み立てたプロジェクト ----
{
  const { buildAutoEdit, toProjectFile } = await import('../src/model/autoedit.ts');
  const media = {
    id: 'asset_x', name: '配信.mp4', kind: 'video', src: '配信/haishin.mp4',
    width: 1920, height: 1080, duration: 3600,
  };
  const cues = [
    { start: 3600 - 3590, end: 3600 - 3588, text: '英語どこから喋れんの', speaker: null },
    { start: 12, end: 14, text: 'ペラペラペーニョ', speaker: null },
    { start: 3000, end: 3002, text: 'これは範囲の外', speaker: null },
  ];

  const r = buildAutoEdit(media, cues, { from: 5, to: 20, name: '切り抜き' });
  check('名前が付く', r.project.name === '切り抜き');
  check('画角は縦', r.project.sequence.width === 1080 && r.project.sequence.height === 1920);

  const video = r.project.sequence.clips.filter((c) => c.kind === 'video');
  check('素材は 1 本', video.length === 1, `${video.length} 本`);
  check('使う範囲だけ切り出す', video[0].sourceIn === 5 && video[0].duration === 15,
    `${video[0].sourceIn} / ${video[0].duration}`);
  check('横長は寄せてある', video[0].crop.enabled && video[0].crop.sw < 1, String(video[0].crop.sw));

  check('範囲の外の行は入らない', r.captions === 2, `${r.captions} 枚`);
  const texts = r.project.sequence.clips.filter((c) => c.kind === 'text');
  check('テロップは 1 行ずつ別のクリップ', texts.length === r.captions);
  check('タイムラインの時刻に直っている', texts.every((c) => c.start >= 0 && c.start < 15),
    texts.map((c) => c.start.toFixed(1)).join(','));
  check('確かめてほしい所を返す', r.notes.length > 0);

  // 範囲が空なら、黙って空のものを作らずに止まる
  let threw = false;
  try { buildAutoEdit(media, cues, { from: 10, to: 10 }); } catch { threw = true; }
  check('範囲が空なら止まる', threw);

  // 見出しは「飾り」なので、字幕なしで書き出しても残る側
  const titled = buildAutoEdit(media, cues, {
    from: 0, to: 20, title: 'ただ喋れば', titleStyle: { fontSize: 140 },
  });
  const title = titled.project.sequence.clips.find((c) => c.text?.content === 'ただ喋れば');
  check('見出しを置ける', !!title);
  check('見出しは飾り扱い', title.text.role === 'design', String(title.text.role));

  // 3 段
  const three = buildAutoEdit(media, cues, { from: 0, to: 20, layout: 'three' });
  const videos = three.project.sequence.clips.filter((c) => c.kind === 'video');
  check('3 段は映像が 3 本', videos.length === 3, `${videos.length} 本`);

  // そのまま書ける形
  const file = toProjectFile(r, media);
  check('アプリが読む形になっている', file.app === 'vivid-edit' && file.version === 1);
  check('素材の在り処が入っている', file.assets[0].src === '配信/haishin.mp4');
  check('JSON にできる', typeof JSON.stringify(file) === 'string');
}

// ---- 解析の結果を編集に直す ----
{
  const { segmentCenters } = await import('../src/analysis/segments.ts');
  const {
    sourceToTimeline, timelineToSource, splitClipAtTimes, splitAtSceneBoundaries,
    reframeWindow, reframeCrop, applyReframeSegments,
  } = await import('../src/model/analysisEdits.ts');
  const { createProject, clipFromAsset } = await import('../src/model/factory.ts');
  const { placeClip, tracksOf } = await import('../src/model/ops.ts');

  // --- 中心の列 → 止まった区間 ---
  const track = (fn, seconds = 6, fps = 30) =>
    Array.from({ length: seconds * fps }, (_, i) => ({ time: i / fps, center: fn(i / fps) }));

  check('空の列は空', segmentCenters([]).length === 0);

  const flat = segmentCenters(track(() => 0.5));
  check('動かない列は 1 区間', flat.length === 1 && Math.abs(flat[0].center - 0.5) < 1e-9, `${flat.length} 区間`);

  const three = segmentCenters(track((t) => (t < 2 ? 0.3 : t < 4 ? 0.7 : 0.3)));
  check('3 つに分かれる', three.length === 3, `${three.length} 区間`);
  check('中心が合っている', Math.abs(three[0].center - 0.3) < 0.01 && Math.abs(three[1].center - 0.7) < 0.01);
  check('区間は隙間なく並ぶ', three[0].to === three[1].from && three[1].to === three[2].from);
  check('境目はだいたい 2 秒と 4 秒', Math.abs(three[1].from - 2) < 0.1 && Math.abs(three[2].from - 4) < 0.1,
    `${three[1].from.toFixed(2)} / ${three[2].from.toFixed(2)}`);

  // 0.3 秒だけ寄り道する列は、区間にしない（短すぎて割るとちらつく）
  const blip = segmentCenters(track((t) => (t > 2.9 && t < 3.2 ? 0.8 : 0.3)));
  check('短い寄り道は区間にしない', blip.length === 1, `${blip.length} 区間`);

  // 上限を超えるときは畳んで収める
  const zigzag = track((t) => (Math.floor(t / 1) % 2 ? 0.8 : 0.2), 20);
  const capped = segmentCenters(zigzag, { maxSegments: 5 });
  check('数の上限に収まる', capped.length <= 5, `${capped.length} 区間`);
  check('畳んでも全部の秒をまたぐ', capped[0].from === 0 && capped[capped.length - 1].to > 19.9);

  // --- 2 つの時計 ---
  const project = createProject('test');
  let seq = project.sequence;
  const videoTrack = tracksOf(seq, 'video')[0];
  const base = { ...clipFromAsset({ id: 'm', kind: 'video', duration: 100 }, videoTrack.id, 5), sourceIn: 20, duration: 10 };
  seq = placeClip(seq, base);

  check('素材の秒 → タイムライン', sourceToTimeline(base, 23) === 8);
  check('タイムライン → 素材の秒', timelineToSource(base, 8) === 23);
  const fast = { ...base, speed: 2 };
  check('速さ 2 倍で往復が合う', Math.abs(timelineToSource(fast, sourceToTimeline(fast, 27)) - 27) < 1e-9);
  check('速さ 2 倍だと素材の 2 秒が 1 秒', sourceToTimeline(fast, 22) === 6);

  // --- クリップを割る ---
  const split = splitClipAtTimes(seq, base.id, [8, 12]);
  const pieces = split.pieceIds.map((id) => split.sequence.clips.find((c) => c.id === id));
  check('3 つに割れる', pieces.length === 3 && pieces.every(Boolean), `${pieces.length} 本`);
  check('割った長さの合計は元と同じ', Math.abs(pieces.reduce((n, c) => n + c.duration, 0) - 10) < 1e-9);
  check('素材のイン点が連なる', pieces[0].sourceIn === 20 && pieces[1].sourceIn === 23 && pieces[2].sourceIn === 27,
    pieces.map((c) => c.sourceIn).join(','));
  check('時間順に並ぶ', pieces[0].start === 5 && pieces[1].start === 8 && pieces[2].start === 12);

  // 端に近い・重複した秒は飛ばす
  const edgy = splitClipAtTimes(seq, base.id, [5.02, 8, 8, 14.97]);
  check('端と重複は飛ばす', edgy.pieceIds.length === 2, `${edgy.pieceIds.length} 本`);

  // 存在しない id
  check('無い id は何もしない', splitClipAtTimes(seq, 'nope', [8]).sequence === seq);

  // シーンの切れ目：使っていない範囲は無視する
  const scene = splitAtSceneBoundaries(seq, base.id, [10, 23, 27, 50]);
  check('使っている範囲の切れ目だけで割る', scene.pieceIds.length === 3, `${scene.pieceIds.length} 本`);

  // --- リフレーム ---
  const wide = reframeWindow({ width: 1920, height: 1080 }, 1080 / 1920);
  check('横長 → 横の窓', wide.axis === 'x' && Math.abs(wide.size - 0.3164) < 0.001, JSON.stringify(wide));
  const tall = reframeWindow({ width: 1080, height: 1920 }, 1);
  check('縦長 → 縦の窓', tall.axis === 'y' && Math.abs(tall.size - 0.5625) < 1e-9, JSON.stringify(tall));
  check('同じ縦横比なら要らない', reframeWindow({ width: 1080, height: 1920 }, 1080 / 1920) === null);
  check('寸法が無ければ null', reframeWindow({ width: 0, height: 0 }, 1) === null);

  const left = reframeCrop(wide, 0.02);
  check('左へはみ出さない', left.sx === 0 && left.sw === wide.size);
  const right = reframeCrop(wide, 0.99);
  check('右へはみ出さない', Math.abs(right.sx + right.sw - 1) < 1e-9);
  const mid = reframeCrop(wide, 0.5);
  check('中央なら窓が真ん中', Math.abs(mid.sx - (0.5 - wide.size / 2)) < 1e-9);
  check('全面へ置く', mid.dx === 0 && mid.dy === 0 && mid.dw === 1 && mid.dh === 1 && mid.enabled);
  const vertical = reframeCrop(tall, 0.3);
  check('縦の窓は縦を切る', vertical.sx === 0 && vertical.sw === 1 && vertical.sh === tall.size);

  // 区間を適用する
  const segs = [
    { from: 20, to: 24, center: 0.3 },
    { from: 24, to: 30, center: 0.7 },
  ];
  const applied = applyReframeSegments(seq, base.id, segs, wide);
  check('区間の数だけクリップになる', applied.segments === 2, `${applied.segments} 本`);
  const parts = applied.sequence.clips.filter((c) => c.kind === 'video').sort((a, b) => a.start - b.start);
  check('クリップが 2 本', parts.length === 2);
  check('区間ごとに別の枠', Math.abs(parts[0].crop.sx - parts[1].crop.sx) > 0.3,
    `${parts[0].crop.sx.toFixed(2)} / ${parts[1].crop.sx.toFixed(2)}`);
  check('境目は区間の頭', Math.abs(parts[1].start - 9) < 1e-9, String(parts[1].start));
  check('合計の長さは元と同じ', Math.abs(parts[0].duration + parts[1].duration - 10) < 1e-9);

  // 1 区間だけなら割らずにクロップだけ入れる
  const one = applyReframeSegments(seq, base.id, [{ from: 20, to: 30, center: 0.5 }], wide);
  const single = one.sequence.clips.filter((c) => c.kind === 'video');
  check('1 区間は割らない', one.segments === 1 && single.length === 1 && single[0].crop.enabled);

  // 使っていない範囲の区間は無視する
  const none = applyReframeSegments(seq, base.id, [{ from: 60, to: 70, center: 0.5 }], wide);
  check('範囲外の区間だけなら何もしない', none.segments === 0 && none.sequence === seq);
}

// ---- 音量仕上げ（LUFS 正規化 + 真のピークのリミッタ） ----
{
  const { finishAudio } = await import('../src/model/audioFinish.ts');
  const { measureLoudness } = await import('../src/analysis/audio/lufs.ts');
  const sr = 48000;
  const make = (seconds, f) => {
    const n = Math.round(seconds * sr);
    const d = new Float32Array(n);
    for (let i = 0; i < n; i += 1) d[i] = f(i / sr);
    return { sampleRate: sr, numberOfChannels: 1, length: n, getChannelData: () => d };
  };
  const dbToAmp = (db) => Math.pow(10, db / 20);

  const quiet = make(6, (t) => dbToAmp(-30) * Math.sin(2 * Math.PI * 997 * t));
  const q = finishAudio(quiet);
  const qm = measureLoudness(q.buffer);
  check('小さい音が -14 LUFS 付近へ上がる', q.report.applied && Math.abs((qm.integratedLufs ?? -99) + 14) < 0.5, String(qm.integratedLufs));
  check('上げても真のピークは -1dBTP 以内', qm.truePeakDb <= -0.95, String(qm.truePeakDb));

  const loud = make(6, (t) => dbToAmp(-2) * Math.sin(2 * Math.PI * 997 * t));
  const l = finishAudio(loud);
  const lm = measureLoudness(l.buffer);
  check('大きすぎる音は下がる', l.report.gainDb < 0 && lm.truePeakDb <= -0.95, `${l.report.gainDb} / ${lm.truePeakDb}`);

  // ときどき鋭いピークが立つ声（平均は小さいのに山が高い）: 上げるとリミッタが働く
  const peaky = make(8, (t) => {
    const base = dbToAmp(-26) * Math.sin(2 * Math.PI * 440 * t);
    const spike = Math.abs(t % 1 - 0.5) < 0.0005 ? dbToAmp(-6) : 0;
    return base + spike;
  });
  const p = finishAudio(peaky);
  check('ピークの立つ素材でも天井を守る', p.report.truePeakDb <= -0.9, String(p.report.truePeakDb));
  check('リミッタの下げ量が報告に出る', p.report.limiterReductionDb >= 0 && p.report.limiterReductionDb <= 6.01);

  const silent = make(3, () => 0);
  const s = finishAudio(silent);
  check('無音は測れず、そのまま返す', !s.report.applied && s.buffer === silent);

  const orig = quiet.getChannelData(0)[1000];
  check('元の音は壊さない', quiet.getChannelData(0)[1000] === orig && q.buffer !== quiet);
}

// ---- 編集操作の追加（挿入 / lift・extract / 隙間詰め / リップルトリム / ロール / スリップ / スライド） ----
{
  const { createSequence, baseClip } = await import('../src/model/factory.ts');
  const { insertClip, liftRange, extractRange, closeGap, rippleTrim, rollEdit, slipClip, slideClip } =
    await import('../src/model/editOps.ts');
  const { tracksOf, clipsOnTrack } = await import('../src/model/ops.ts');
  const base = createSequence('9:16');
  const track = tracksOf(base, 'video')[0];
  const mk = (start, duration, sourceIn = 0, speed = 1) => ({
    ...baseClip('video', track.id),
    mediaId: 'm',
    start,
    duration,
    sourceIn,
    speed,
  });
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  const lay = (...clips) => ({ ...base, clips });
  const row = (seq) => clipsOnTrack(seq, track.id).map((c) => [c.start, c.duration, c.sourceIn]);

  // 挿入: 途中なら割って、後ろを送る。素材は 1 コマも失われない
  const a = mk(0, 6);
  const ins = insertClip(lay(a), { ...mk(2, 1.5), sourceIn: 10 });
  const r1 = row(ins);
  check('挿入は途中のクリップを割る', r1.length === 3 && near(r1[0][1], 2) && near(r1[1][0], 2) && near(r1[1][1], 1.5));
  check('挿入で後ろへ送る（尺が増える）', near(r1[2][0], 3.5) && near(r1[2][1], 4) && near(r1[2][2], 2));

  // lift: 隙間が残る / extract: 詰まる
  const three = lay(mk(0, 3), mk(3, 3, 3), mk(6, 3, 6));
  const lifted = row(liftRange(three, [track.id], 2, 5));
  check('lift は範囲を空ける', lifted.length === 3 && near(lifted[0][1], 2) && near(lifted[1][0], 5) && near(lifted[1][2], 5));
  const extracted = row(extractRange(three, [track.id], 2, 5));
  check('extract は範囲を取り除いて詰める', extracted.length === 3 && near(extracted[1][0], 2) && near(extracted[1][1], 1) && near(extracted[2][0], 3));
  check('extract で全体の尺が範囲ぶん縮む', near(extracted[2][0] + extracted[2][1], 6));

  // 隙間詰め
  const gappy = lay(mk(0, 2), mk(5, 2), mk(8, 1));
  const closed = row(closeGap(gappy, track.id, 3));
  check('隙間詰めは後続をまとめて詰める', near(closed[1][0], 2) && near(closed[2][0], 5));
  check('クリップの上では隙間詰めしない', closeGap(gappy, track.id, 1) === gappy);

  // リップルトリム
  const rt = lay(mk(0, 4, 0), mk(4, 3, 0));
  const shorter = row(rippleTrim(rt, rt.clips[0].id, 'right', -1.5));
  check('右端のリップルトリムで後続が詰まる', near(shorter[0][1], 2.5) && near(shorter[1][0], 2.5));
  const longer = row(rippleTrim(rt, rt.clips[0].id, 'right', 2, 10));
  check('右端を伸ばすと後続が送られる', near(longer[0][1], 6) && near(longer[1][0], 6));
  const capped = row(rippleTrim(rt, rt.clips[0].id, 'right', 20, 6));
  check('素材の終わりで伸びが止まる', near(capped[0][1], 6));
  const lt = lay(mk(0, 4, 2), mk(4, 3, 0));
  const head = row(rippleTrim(lt, lt.clips[0].id, 'left', 1));
  check('左端のリップルトリム: 始まりは動かず、イン点が進み、後続が詰まる', near(head[0][0], 0) && near(head[0][1], 3) && near(head[0][2], 3) && near(head[1][0], 3));
  const headCap = row(rippleTrim(lt, lt.clips[0].id, 'left', -5));
  check('左端を広げるのはイン点 0 まで', near(headCap[0][1], 6) && near(headCap[0][2], 0));

  // ロール
  const rl = lay(mk(0, 4, 0), mk(4, 4, 6));
  const rolled = row(rollEdit(rl, rl.clips[0].id, rl.clips[1].id, 1.5, 20));
  check('ロールは境目だけ動かす', near(rolled[0][1], 5.5) && near(rolled[1][0], 5.5) && near(rolled[1][2], 7.5));
  check('ロールは全体の尺を変えない', near(rolled[1][0] + rolled[1][1], 8));
  const rolledBack = row(rollEdit(rl, rl.clips[0].id, rl.clips[1].id, -99, 20));
  check('ロールは左の最短（0.1 秒）で止まる', near(rolledBack[0][1], 0.1) && near(rolledBack[1][0], 0.1) && near(rolledBack[1][2], 6 - 3.9));
  const apart = lay(mk(0, 2), mk(5, 2));
  check('離れたクリップにはロールしない', rollEdit(apart, apart.clips[0].id, apart.clips[1].id, 1) === apart);

  // スリップ
  const sp = lay(mk(2, 3, 4));
  const slipped = row(slipClip(sp, sp.clips[0].id, 2, 20));
  check('スリップは位置と尺を保ってイン点だけ動く', near(slipped[0][0], 2) && near(slipped[0][1], 3) && near(slipped[0][2], 6));
  check('スリップは素材の終わりで止まる', near(row(slipClip(sp, sp.clips[0].id, 99, 10))[0][2], 7));
  check('スリップは素材の頭で止まる', near(row(slipClip(sp, sp.clips[0].id, -99, 10))[0][2], 0));
  const fast = lay(mk(0, 2, 0, 2));
  check('倍速でもスリップの限度は素材の秒で数える', near(row(slipClip(fast, fast.clips[0].id, 99, 10))[0][2], 6));

  // スライド
  const sl = lay(mk(0, 3, 0), mk(3, 2, 10), mk(5, 3, 4));
  const slid = row(slideClip(sl, sl.clips[1].id, 1, { previous: 20 }));
  check('スライドは中身を変えず位置だけ動く', near(slid[1][0], 4) && near(slid[1][1], 2) && near(slid[1][2], 10));
  check('スライドで前が伸び、後ろが縮む（イン点も進む）', near(slid[0][1], 4) && near(slid[2][0], 6) && near(slid[2][1], 2) && near(slid[2][2], 5));
  check('スライドは全体の尺を変えない', near(slid[2][0] + slid[2][1], 8));
  const slidMax = row(slideClip(sl, sl.clips[1].id, 99, { previous: 20 }));
  check('後ろが最短になるところで止まる', near(slidMax[2][1], 0.1));
  const lone = lay(mk(0, 2));
  check('隣が無ければスライドしない', slideClip(lone, lone.clips[0].id, 1) === lone);
}

// ---- 素材ビンのツリー ----
{
  const B = await import('../src/model/bins.ts');
  check('パスを分けて繋ぐ', B.splitPath('a//b/') .join('|') === 'a|b' && B.joinPath('a', '/b/', 'c') === 'a/b/c');
  check('親と名前', B.parentOf('a/b/c') === 'a/b' && B.parentOf('a') === '' && B.baseName('a/b/c') === 'c');
  check('入れ子の判定', B.isWithin('a/b', 'a') && B.isWithin('a', 'a') && !B.isWithin('ab', 'a') && B.isWithin('x', ''));
  check('名前の検査', B.binNameProblem('') !== null && B.binNameProblem('a/b') !== null && B.binNameProblem(' ok ') === null);

  const tree = B.buildTree(['未分類', '映像/配信1', '映像/配信1', '映像/配信2', '効果音', '音/BGM'], ['空', '映像/空き'], ['未分類', '効果音']);
  const tops = tree.map((n) => n.path);
  const rest = tops.slice(2);
  check('最上位は固定のビンが先頭（指定した順）', tops[0] === '未分類' && tops[1] === '効果音');
  check('残りは名前順で、全部そろう', rest.length === 3 && rest.every((p, i) => i === 0 || rest[i - 1].localeCompare(p, 'ja') <= 0) && ['音', '映像', '空'].every((p) => rest.includes(p)));
  const video = tree.find((n) => n.path === '映像');
  check('祖先だけの階層も作られる', video && video.count === 0 && video.children.length === 3);
  check('子孫を含めた件数', video.total === 3 && video.children.find((c) => c.name === '配信1').count === 2);
  check('空のビンも出る', tree.some((n) => n.path === '空') && video.children.some((c) => c.name === '空き'));
  check('深さ', video.children[0].depth === 1 && video.depth === 0);

  const flat = B.visibleNodes(tree, new Set(['映像']));
  check('畳んだ子は出さない', !B.visibleNodes(tree, new Set()).some((n) => n.path === '映像/配信1'));
  check('開いた子は出る', flat.some((n) => n.path === '映像/配信1') && flat.findIndex((n) => n.path === '映像') < flat.findIndex((n) => n.path === '映像/配信1'));
  check('祖先の一覧', B.ancestorsOf('a/b/c').join('|') === 'a|a/b' && B.ancestorsOf('a').length === 0);

  check('付け替え', B.rebase('映像/配信1/x', '映像', '素材/映像') === '素材/映像/配信1/x' && B.rebase('他', '映像', 'z') === '他');
  check('名前変更', B.renamedPath('映像/配信1', '配信A', ['映像/配信1']) === '映像/配信A');
  check('同名への変更は不可', B.renamedPath('映像/配信1', '配信2', ['映像/配信1', '映像/配信2']) === null);
  check('名前変更で /含みは不可', B.renamedPath('映像/配信1', 'a/b', []) === null);
  check('自分の中へは移せない', !B.checkMoveBin('映像', '映像/配信1', ['映像', '映像/配信1']).ok);
  check('同じ場所へは移さない', !B.checkMoveBin('映像/配信1', '映像', []).ok);
  check('同名がぶつかる移動は不可', !B.checkMoveBin('音/配信1', '映像', ['音/配信1', '映像/配信1']).ok);
  const mv = B.checkMoveBin('音/BGM', '', []);
  check('最上位へ移せる', mv.ok && mv.to === 'BGM');

  check('検索は名前とビンの両方・AND', B.matchesQuery('opening.mp4', '映像/配信1', '配信 open') && !B.matchesQuery('opening.mp4', '映像', 'zzz') && B.matchesQuery('a', 'b', '  '));
}

// ---- 編集モード / 編集点の移動 / ナッジ / 複数配置 ----
{
  const { createSequence, baseClip } = await import('../src/model/factory.ts');
  const { nextEditPoint, prevEditPoint, editPoints, closeGapsAt, placeClips, unlockedTrackIds } = await import('../src/model/editOps.ts');
  const { trimByMode, dragByMode, nudgeByMode, neighborOf } = await import('../src/model/editModes.ts');
  const { tracksOf, clipsOnTrack } = await import('../src/model/ops.ts');
  const base = createSequence('9:16');
  const track = tracksOf(base, 'video')[0];
  const mk = (start, duration, sourceIn = 0) => ({ ...baseClip('video', track.id), mediaId: 'm', start, duration, sourceIn });
  const lay = (...clips) => ({ ...base, clips });
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  const row = (seq) => clipsOnTrack(seq, track.id).map((c) => [c.start, c.duration, c.sourceIn]);
  const len = () => 100;

  // 編集点の移動
  const s3 = lay(mk(0, 2), mk(2, 3), mk(8, 1));
  check('編集点は昇順・重複なし', editPoints(s3).join(',') === '0,2,5,8,9');
  check('次の編集点', nextEditPoint(s3, 2) === 5 && nextEditPoint(s3, 5.5) === 8 && nextEditPoint(s3, 9) === null);
  check('前の編集点', prevEditPoint(s3, 2) === 0 && prevEditPoint(s3, 6) === 5 && prevEditPoint(s3, 0) === null);
  check('現在位置の編集点は飛ばす', nextEditPoint(s3, 0) === 2);

  // モード: ノーマル／リップル／ロール
  const two = lay(mk(0, 4, 0), mk(4, 4, 6));
  const [a, b] = two.clips;
  check('通常のトリムは後続を動かさない', near(row(trimByMode(two, a.id, 'right', -1, 'normal', len))[1][0], 4));
  check('リップルのトリムは後続が追う', near(row(trimByMode(two, a.id, 'right', -1, 'ripple', len))[1][0], 3));
  const rollR = row(trimByMode(two, a.id, 'right', 1, 'roll', len));
  check('ロール: 右端で隣との境目が動く', near(rollR[0][1], 5) && near(rollR[1][0], 5) && near(rollR[1][2], 7));
  const rollL = row(trimByMode(two, b.id, 'left', -1, 'roll', len));
  check('ロール: 左端でも同じ境目が動く', near(rollL[0][1], 3) && near(rollL[1][0], 3));
  const lone = lay(mk(0, 4, 0));
  check('隣が無ければロールは通常のトリムになる', near(row(trimByMode(lone, lone.clips[0].id, 'right', -1, 'roll', len))[0][1], 3));
  check('隣の取り方', neighborOf(two, b, 'prev')?.id === a.id && neighborOf(two, a, 'next')?.id === b.id && neighborOf(two, a, 'prev') === null);

  // スリップ／スライド（ドラッグ）
  const sp = lay(mk(2, 3, 10));
  const slipped = row(dragByMode(sp, sp.clips[0].id, 1, 'slip', len));
  check('スリップ: 右へドラッグで素材は手前へ戻る', near(slipped[0][2], 9) && near(slipped[0][0], 2) && near(slipped[0][1], 3));
  const sl = lay(mk(0, 3, 0), mk(3, 2, 10), mk(5, 3, 4));
  const slid = row(dragByMode(sl, sl.clips[1].id, 1, 'slide', len));
  check('スライドは位置が動いて前後が埋める', near(slid[1][0], 4) && near(slid[0][1], 4) && near(slid[2][0], 6));
  check('通常モードのドラッグは null（移動へ任せる）', dragByMode(sp, sp.clips[0].id, 1, 'normal', len) === null);

  // ナッジ
  const idle = lay(mk(2, 1));
  check('選択が無ければナッジは何も変えない', nudgeByMode(idle, [], 1, 'normal', len) === idle && nudgeByMode(idle, ['none'], 1, 'slip', len) === idle);
  const one = lay(mk(2, 1));
  check('通常のナッジは位置が動く', near(row(nudgeByMode(one, [one.clips[0].id], 0.5, 'normal', len))[0][0], 2.5));
  const sp2 = lay(mk(2, 1, 5));
  check('スリップのナッジはイン点が動く', near(row(nudgeByMode(sp2, [sp2.clips[0].id], 0.5, 'slip', len))[0][2], 4.5));

  // 隙間詰め（複数トラック）
  const gap = lay(mk(0, 2), mk(5, 2));
  check('指定トラックの隙間を詰める', near(row(closeGapsAt(gap, 3, [track.id]))[1][0], 2));

  // 複数配置
  const placed = row(placeClips(lay(mk(0, 6)), [mk(2, 1), mk(3, 1)], false));
  check('上書きの複数配置', placed.length === 4 && near(placed[1][0], 2) && near(placed[2][0], 3));
  const inserted = row(placeClips(lay(mk(0, 6)), [mk(2, 1), mk(3, 1)], true));
  check('挿入の複数配置は尺が増える', near(inserted[inserted.length - 1][0] + inserted[inserted.length - 1][1], 8));
  check('ロックされていないトラックの一覧', unlockedTrackIds(base).length === base.tracks.length);
}

// ---- 素材一覧: 並び替えと複数選択 ----
{
  const { sortAssets, pick, prune } = await import('../src/model/assetView.ts');
  const A = (id, name, kind, duration, size, createdAt) => ({ id, name, kind, duration, size, createdAt });
  const list = [
    A('1', 'clip10.mp4', 'video', 5, 300, 3),
    A('2', 'clip2.mp4', 'video', 20, 100, 1),
    A('3', 'bgm.mp3', 'audio', 60, 200, 2),
    A('4', 'pic.png', 'image', 0, 50, 4),
  ];
  const ids = (xs) => xs.map((x) => x.id).join(',');
  check('名前は自然順（clip2 < clip10）', ids(sortAssets(list, 'name', 'asc')) === '3,2,1,4');
  check('名前の降順', ids(sortAssets(list, 'name', 'desc')) === '4,1,2,3');
  check('追加順（新しい順）', ids(sortAssets(list, 'added', 'desc')) === '4,1,3,2');
  check('長さの昇順', ids(sortAssets(list, 'duration', 'asc')) === '4,1,2,3');
  check('サイズの降順', ids(sortAssets(list, 'size', 'desc')) === '1,3,2,4');
  check('種類は 動画 → 画像 → 音声（同種は名前順）', ids(sortAssets(list, 'kind', 'asc')) === '2,1,4,3');
  check('並び替えで元の配列は壊さない', ids(list) === '1,2,3,4');

  const order = ['a', 'b', 'c', 'd', 'e'];
  const s0 = { selected: [], anchor: null };
  const s1 = pick(s0, order, 'b');
  check('普通のクリックは 1 つだけ', s1.selected.join() === 'b' && s1.anchor === 'b');
  const s2 = pick(s1, order, 'd', { range: true });
  check('Shift で範囲（起点は動かない）', s2.selected.join() === 'b,c,d' && s2.anchor === 'b');
  const s2b = pick(s2, order, 'a', { range: true });
  check('起点より前への範囲も取れる', s2b.selected.join() === 'a,b' && s2b.anchor === 'b');
  const s3 = pick(s2, order, 'c', { toggle: true });
  check('Ctrl で外す', s3.selected.join() === 'b,d' && s3.anchor === 'c');
  const s4 = pick(s3, order, 'e', { toggle: true });
  check('Ctrl で足す', s4.selected.join() === 'b,d,e');
  const s5 = pick({ selected: ['a'], anchor: 'a' }, order, 'c', { range: true, toggle: true });
  check('Ctrl+Shift は選択に範囲を足す', s5.selected.sort().join() === 'a,b,c');
  check('起点が無ければ Shift は普通のクリック', pick(s0, order, 'c', { range: true }).selected.join() === 'c');
  check('見えていない素材への Shift は変えない', pick(s1, order, 'zz', { range: true }) === s1);
  const pr = prune({ selected: ['a', 'x'], anchor: 'x' }, order);
  check('消えた素材を選択から外す', pr.selected.join() === 'a' && pr.anchor === null);
  const same = { selected: ['a'], anchor: 'a' };
  check('変わらなければ同じ参照', prune(same, order) === same);
}

// ---- 文字起こし: 選んだクリップの割り振り ----
{
  const { groupTranscribeTargets, cuesByPart, mergeClipCues, clipTimeline } = await import('../src/model/transcript.ts');
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  const T = (id, mediaId, start, duration, sourceIn, speed = 1) => ({ id, mediaId, start, duration, sourceIn, speed });
  const cue = (start, end, text) => ({ start, end, text, speaker: null });

  // 素材ごとにまとめ、使う範囲だけ（余白つき）を求める
  const clips = [T('b', 'M2', 20, 4, 100), T('a', 'M1', 0, 5, 3600), T('c', 'M1', 5, 5, 7200), T('d', 'M1', 12, 2, 3602, 2)];
  const groups = groupTranscribeTargets(clips, 1);
  check('素材ごとに 2 つへまとまる（先頭のクリップの時刻順）', groups.length === 2 && groups[0].mediaId === 'M1' && groups[1].mediaId === 'M2');
  check('同じ素材は、使う範囲の最初から最後まで（余白 1 秒）', near(groups[0].from, 3599) && near(groups[0].to, 7206), JSON.stringify([groups[0].from, groups[0].to]));
  check('3 時間のうち使わない部分は含めない（範囲は 3599〜7206 の外へ出ない）', groups[0].from > 3000 && groups[0].to < 7300);
  check('倍速クリップは素材内の長さで数える（3602 + 2×2）', groups[0].clips.length === 3 && near(groups[1].to, 105));
  check('余白で 0 を下回らない', near(groupTranscribeTargets([T('x', 'M', 0, 3, 0.4)], 1)[0].from, 0));

  // つないだ音 → 区間ごとの素材内時刻
  const parts = [{ offset: 0, length: 10, from: 3600 }, { offset: 12, length: 6, from: 100 }];
  const cues = [cue(1, 3, 'あ'), cue(13, 15, 'い'), cue(8.5, 10.5, '境目'), cue(11.2, 11.8, '無音の中')];
  const byPart = cuesByPart(cues, parts);
  check('1 つ目の区間の行は素材内の時刻へ戻る', byPart[0].some((c) => c.text === 'あ' && near(c.start, 3601) && near(c.end, 3603)));
  check('2 つ目の区間の行も戻る（offset 12 → 素材の 100 秒〜）', byPart[1].some((c) => c.text === 'い' && near(c.start, 101) && near(c.end, 103)));
  check('区間にまたがる行は、区間の中だけ残す', byPart[0].some((c) => c.text === '境目' && near(c.end, 3610)));
  check('区間のあいだの無音に出た行は捨てる', byPart.flat().every((c) => c.text !== '無音の中'));

  // 素材内時刻 → 各クリップのタイムライン時刻
  const g1 = [{ mediaId: 'M', from: 9, to: 31, clips: [T('p', 'M', 0, 10, 10), T('q', 'M', 50, 10, 20)] }];
  const merged = mergeClipCues(g1, [[cue(11, 13, 'x'), cue(21, 23, 'y'), cue(35, 36, '使われない')]]);
  check('各クリップの窓に合わせて時刻が移る', merged.length === 2 && near(merged[0].start, 1) && near(merged[1].start, 51), JSON.stringify(merged.map((c) => [c.text, c.start])));
  check('どのクリップにも使われない行は落ちる', merged.every((c) => c.text !== '使われない'));
  const overlap = mergeClipCues(
    [{ mediaId: 'M', from: 0, to: 10, clips: [T('p', 'M', 0, 10, 0), T('q', 'M', 0, 10, 0)] }],
    [[cue(1, 2, '同じ')]],
  );
  check('同じ場面を重ねて使うと、同じ行は 1 つにする', overlap.length === 1);
  check('結果は時刻順', mergeClipCues(groups.map((g) => ({ ...g })), [[cue(3601, 3602, 'm1')], [cue(101, 102, 'm2')]]).every((c, i, a) => i === 0 || a[i - 1].start <= c.start));
}

// ---- 素材の色タグとメモ ----
{
  const L = await import('../src/model/labels.ts');
  const A = (name, folder, color, note) => ({ name, folder, color, note });
  check('色は 7 色', L.LABEL_COLORS.length === 7 && L.LABEL_COLORS.every((c) => L.LABEL_NAMES[c] && L.LABEL_HEX[c]));
  check('色の判定', L.isLabelColor('red') && !L.isLabelColor('pink') && !L.isLabelColor(3) && !L.isLabelColor(undefined));
  check('絞り込みなし（null）は全部通す', L.matchesLabel(A('a', ''), null) && L.matchesLabel(A('a', '', 'red'), null));
  check('色で絞る', L.matchesLabel(A('a', '', 'red'), 'red') && !L.matchesLabel(A('a', '', 'blue'), 'red') && !L.matchesLabel(A('a', ''), 'red'));
  check('「色なし」で絞る', L.matchesLabel(A('a', ''), 'none') && !L.matchesLabel(A('a', '', 'red'), 'none'));
  eq('空白だけのメモはメモなし', L.normalizeNote('  \n  '), undefined);
  eq('メモは前後の空白を落とす', L.normalizeNote('  どこが良い \n'), 'どこが良い');
  eq('改行は \\n に揃える', L.normalizeNote('a\r\nb\rc'), 'a\nb\nc');
  check('メモは上限で切る', L.normalizeNote('あ'.repeat(L.NOTE_MAX + 50)).length === L.NOTE_MAX);
  check('検索: 名前', L.matchesAssetQuery(A('配信1.mp4', '未分類'), '配信'));
  check('検索: メモの中身', L.matchesAssetQuery(A('a.mp4', '未分類', undefined, '3分あたりが面白い'), '面白い'));
  check('検索: 色の名前', L.matchesAssetQuery(A('a.mp4', '未分類', 'red'), '赤') && !L.matchesAssetQuery(A('a.mp4', '未分類', 'blue'), '赤'));
  check('検索: 空白区切りは AND（名前とメモにまたがってもよい）', L.matchesAssetQuery(A('a.mp4', 'x', undefined, '採用'), 'a.mp4 採用') && !L.matchesAssetQuery(A('a.mp4', 'x'), 'a.mp4 採用'));
  eq('色ごとの件数', L.labelCounts([A('1', '', 'red'), A('2', '', 'red'), A('3', ''), A('4', '', 'gray')]), { red: 2, orange: 0, yellow: 0, green: 0, blue: 0, purple: 0, gray: 1, none: 1 });
  eq('壊れた保存値は捨てる', L.sanitizeLabels({ color: 'pink', note: 42 }), {});
  eq('正しい保存値は残す', L.sanitizeLabels({ color: 'green', note: ' ok ' }), { color: 'green', note: 'ok' });
}

// ---- 版の印の比べ方 ----
{
  const V = await import('../src/model/version.ts');
  eq('印から日時を取り出す', V.stampTime('2026-10-16 17:26（日本時間）'), '2026-10-16 17:26');
  eq('読めない印は null', V.stampTime('不明'), null);
  check('新しい版を見分ける', V.isNewer('2026-10-17 09:00（日本時間）', '2026-10-16 17:26（日本時間）'));
  check('同じ版は新しくない', !V.isNewer('2026-10-16 17:26（日本時間）', '2026-10-16 17:26（日本時間）'));
  check('古い版は新しくない', !V.isNewer('2026-10-15 23:59（日本時間）', '2026-10-16 00:00（日本時間）'));
  check('どちらかが読めなければ出さない', !V.isNewer('2026-10-17 09:00', '') && !V.isNewer(null, '2026-10-16 17:26'));
  check('年をまたいでも正しく比べる', V.isNewer('2027-01-01 00:00', '2026-12-31 23:59'));
}

// ---- コピー・貼り付け・複製 ----
{
  const { copyClips, pasteClips, duplicateClips } = await import('../src/model/clipboard.ts');
  const { placeWithSound, partnerOf, reconcileLinks } = await import('../src/model/links.ts');
  const { createSequence, clipFromAsset, textClip } = await import('../src/model/factory.ts');
  const { tracksOf } = await import('../src/model/ops.ts');
  const { nestClips } = await import('../src/model/nest.ts');

  const base = createSequence();
  const v1 = tracksOf(base, 'video')[0];
  const t1 = tracksOf(base, 'text')[0];
  const a = clipFromAsset({ id: 'a', kind: 'video', duration: 4 }, v1.id, 0);
  const b = clipFromAsset({ id: 'b', kind: 'video', duration: 3 }, v1.id, 4);
  let seq = placeWithSound(base, [a, b], false, () => true);
  const near = (x, y) => Math.abs(x - y) < 1e-6;

  check('何も選ばなければ束は無い', copyClips(seq, []) === null);
  const bundle = copyClips(seq, [b.id]);
  check('つないだ音も一緒に束になり、頭は 0 秒', bundle.clips.length === 2 && bundle.clips.every((c) => c.start === 0) && near(bundle.duration, 3));

  // 上書きで貼る
  const over = pasteClips(seq, bundle, 10, false);
  const pasted = over.sequence.clips.filter((c) => over.ids.includes(c.id));
  check('貼ったものは新しい id', pasted.length === 2 && pasted.every((c) => !seq.clips.some((o) => o.id === c.id)));
  check('貼った映像と音は、新しいつなぎで結ばれる', pasted[0].linkId && pasted[0].linkId === pasted[1].linkId && pasted[0].linkId !== seq.clips.find((c) => c.id === b.id).linkId);
  check('貼った位置は 10 秒', pasted.every((c) => near(c.start, 10)));
  check('元のクリップはそのまま', seq.clips.every((o) => over.sequence.clips.some((c) => c.id === o.id && c.start === o.start && c.duration === o.duration)));
  check('揃え直しても変わらない', reconcileLinks(seq, over.sequence) === over.sequence);
  const twice = pasteClips(over.sequence, bundle, 20, false);
  const links = new Set(twice.sequence.clips.map((c) => c.linkId));
  check('同じ束を 2 回貼っても、つなぎは混ざらない', links.size === 4);

  // 差し込みで貼る
  const ins = pasteClips(seq, bundle, 4, true);
  const movedB = ins.sequence.clips.find((c) => c.id === b.id);
  check('差し込むと、後ろは束の長さだけ送られる', near(movedB.start, 7) && near(partnerOf(ins.sequence, movedB).start, 7), String(movedB.start));

  // 複製
  const dup = duplicateClips(seq, [a.id]);
  const copy = dup.sequence.clips.find((c) => dup.ids.includes(c.id) && c.kind === 'video');
  check('複製は、すぐ後ろに置く', near(copy.start, 4) && copy.mediaId === 'a' && near(copy.duration, 4));
  check('複製しても、後ろのクリップは消えない', near(dup.sequence.clips.find((c) => c.id === b.id).start, 8));
  check('選んだものが無ければ何もしない', duplicateClips(seq, ['nope']).sequence === seq);

  // テロップ
  const caption = textClip(t1.id, 1, 2, { content: 'こんにちは' });
  seq = { ...seq, clips: [...seq.clips, caption] };
  const capDup = duplicateClips(seq, [caption.id]);
  const capCopy = capDup.sequence.clips.find((c) => capDup.ids.includes(c.id));
  check('テロップの複製は中身も同じで、別の入れ物', capCopy.text.content === 'こんにちは' && capCopy.text !== caption.text && near(capCopy.start, 3));

  // まとめたクリップ
  const nested = nestClips(seq, [a.id], 'まとめ', 'n1').sequence;
  const nestDup = duplicateClips(nested, ['n1']);
  const nestCopy = nestDup.sequence.clips.find((c) => nestDup.ids.includes(c.id));
  const innerIds = nested.clips.find((c) => c.id === 'n1').nested.clips.map((c) => c.id);
  check('まとめたクリップの複製は、中身の id も振り直す', nestCopy.kind === 'nest' && nestCopy.nested.clips.length === innerIds.length && nestCopy.nested.clips.every((c) => !innerIds.includes(c.id)));

  // 貼る先に同じトラックが無い（まとめたクリップの中へ貼るとき）
  const other = createSequence();
  const moved = pasteClips(other, bundle, 0, false);
  check('別のシーケンスへは、同じ種類のトラックに貼る', moved.ids.length === 2 && moved.sequence.clips.every((c) => other.tracks.some((t) => t.id === c.trackId)));
  const noAudio = { ...other, tracks: other.tracks.filter((t) => t.kind !== 'audio') };
  const alone = pasteClips(noAudio, bundle, 0, false);
  check('相手を置けないときは、つなぎを外す', alone.ids.length === 1 && !alone.sequence.clips[0].linkId);
}

// ---- 動きのエフェクト（寄る・揺らす・周りを暗く） ----
{
  const { effectMotion, SLOW_IN_TIMING } = await import('../src/model/effects.ts');
  const fx = (type, intensity, timing) => ({ id: type, type, intensity, timing });
  const near = (x, y) => Math.abs(x - y) < 1e-6;
  const none = effectMotion([fx('brightness', 1)], 1, 4);
  check('色のエフェクトだけなら動かない', none.scale === 1 && none.dx === 0 && none.dy === 0 && none.vignette === 0);
  check('寄る: 強さ 0.5 で 1.3 倍', near(effectMotion([fx('zoom', 0.5)], 1, 4).scale, 1.3));
  check('寄る: 強さ 0 なら等倍', effectMotion([fx('zoom', 0)], 1, 4).scale === 1);
  const slow = [fx('zoom', 0.5, { ...SLOW_IN_TIMING, attack: 4 })];
  const s0 = effectMotion(slow, 0.01, 4).scale;
  const s2 = effectMotion(slow, 2, 4).scale;
  const s4 = effectMotion(slow, 3.99, 4).scale;
  check('じわっと寄る: 頭は等倍に近く、だんだん寄って、終わりでいっぱい', s0 < 1.01 && s0 < s2 && s2 < s4 && s4 > 1.29, `${s0} ${s2} ${s4}`);
  const punch = [fx('zoom', 0.5, { start: 0, duration: 0.3, attack: 0.05, release: 0.22 })];
  check('一瞬寄る: 効かせる時間を過ぎたら等倍に戻る', effectMotion(punch, 0.1, 4).scale > 1.2 && effectMotion(punch, 0.5, 4).scale === 1);
  const sh = effectMotion([fx('shake', 1)], 0.37, 4);
  check('揺らす: ずれは小さく（短い辺の 3.5% まで）、端が見えない分だけ寄せる', Math.abs(sh.dx) <= 0.0351 && Math.abs(sh.dy) <= 0.0351 && sh.scale >= 1 + 2 * Math.max(Math.abs(sh.dx), Math.abs(sh.dy)), JSON.stringify(sh));
  const again = effectMotion([fx('shake', 1)], 0.37, 4);
  check('揺れは時刻だけで決まる（プレビューと書き出しが同じ絵）', again.dx === sh.dx && again.dy === sh.dy);
  check('揺れは時刻で変わる', effectMotion([fx('shake', 1)], 0.4, 4).dx !== sh.dx);
  check('周りを暗く: 強さがそのまま出る', near(effectMotion([fx('vignette', 0.6)], 1, 4).vignette, 0.6));
  check('寄ると揺らすは重ねられる', effectMotion([fx('zoom', 0.5), fx('shake', 0.5)], 0.37, 4).scale > 1.3);
}

// ---- テロップのスタイルの並び ----
{
  const { TEXT_PRESETS, TEXT_PRESET_GROUPS } = await import('../src/presets.ts');
  const keys = TEXT_PRESETS.map((p) => p.key);
  check('スタイルの名前（保存用）は重ならない', new Set(keys).size === keys.length);
  check('前からあるスタイルは、同じ名前（保存用）で残っている', ['caption', 'headline', 'box', 'neon', 'mono', 'triple', 'tv', 'zabuton', 'solid', 'title', 'card', 'pop'].every((k) => keys.includes(k)));
  check('どのスタイルも、どれかのグループに入っている', TEXT_PRESETS.every((p) => TEXT_PRESET_GROUPS.some((g) => g.key === p.group)));
  const members = TEXT_PRESETS.filter((p) => p.group === 'member');
  check('メンバーのスタイルが 7 人分あり、色がかぶらない', members.length === 7 && new Set(members.map((p) => p.text.color)).size === 7);
  check('メンバーのスタイルは、文字とすぐ外のフチが同じ色にならない', members.every((p) => p.text.color !== p.text.strokeColor && p.text.strokeColor !== p.text.strokeColor2));
  check('空のグループは無い', TEXT_PRESET_GROUPS.every((g) => TEXT_PRESETS.some((p) => p.group === g.key)));
}

// ---- 色味（ルック）: 色だけを入れ替えて、動きは残す ----
{
  const { LOOK_PRESETS, applyLook, activeLook } = await import('../src/presets.ts');
  const { MOTION_EFFECTS, EFFECT_META } = await import('../src/model/types.ts');
  let n = 0;
  const id = () => `t${n++}`;
  const punch = { id: 'z', type: 'zoom', intensity: 0.3, timing: { start: 0, duration: 0.3, attack: 0.05, release: 0.22 } };
  const old = [punch, { id: 'b', type: 'blur', intensity: 0.5 }];
  const vivid = LOOK_PRESETS.find((l) => l.key === 'vivid');
  const after = applyLook(old, vivid, id);
  check('ルックを当てても、付けておいた「一瞬寄る」は残る', after.some((e) => e.id === 'z' && e.timing));
  check('ルックを当てると、前の色のエフェクトは外れる', !after.some((e) => e.type === 'blur'));
  check('ルックを当てると、そのルックの色が入る', vivid.effects.every((le) => after.some((e) => e.type === le.type && e.intensity === le.intensity)));
  check('オリジナルに戻すと、色は全部外れて動きだけ残る', applyLook(after, LOOK_PRESETS[0], id).every((e) => MOTION_EFFECTS.includes(e.type)));
  check('当てたルックが「選んでいる」と分かる', activeLook(after) === 'vivid');
  check('色が何もなければ「オリジナル」', activeLook([punch]) === 'none');
  check('強さを動かしたら、どのルックでもない', activeLook(after.map((e) => (e.type === 'saturate' ? { ...e, intensity: 0.9 } : e))) === null);
  const keys = LOOK_PRESETS.map((l) => l.key);
  check('ルックの名前（保存用）は重ならない', new Set(keys).size === keys.length);
  check('ルックは色のエフェクトだけでできている', LOOK_PRESETS.every((l) => l.effects.every((e) => EFFECT_META[e.type] && !MOTION_EFFECTS.includes(e.type))));
  check('ルックの組み合わせは、互いに見分けられる（同じ中身が 2 つ無い）', new Set(LOOK_PRESETS.map((l) => JSON.stringify([...l.effects].sort((a, b) => a.type.localeCompare(b.type))))).size === LOOK_PRESETS.length);
}

// ---- 入場アニメーション: ふわっと・ぷるん ----
{
  const R = await import('../src/engine/renderer.ts');
  const { DEFAULT_TEXT } = await import('../src/model/factory.ts');
  const { TEXT_ANIMATION_LABELS } = await import('../src/model/types.ts');
  const { TEXT_PRESETS } = await import('../src/presets.ts');
  const t = (animation) => ({ ...DEFAULT_TEXT, animation, animationDuration: 0.4 });
  const rise0 = R.textAnimation(t('rise'), 0.02, 3);
  const rise1 = R.textAnimation(t('rise'), 1, 3);
  check('ふわっと: 出はじめは少し下にいて、薄い', rise0.offsetY > 20 && rise0.offsetY <= 36 && rise0.alpha < 0.2);
  check('ふわっと: 出きったら元の位置で、はっきり見える', rise1.offsetY === 0 && rise1.alpha === 1);
  check('ふわっと: 動く量は「下から」より小さい（字幕の邪魔をしない）', rise0.offsetY < R.textAnimation(t('slideUp'), 0.02, 3).offsetY);
  const st = [0.02, 0.1, 0.2, 0.3].map((x) => R.textAnimation(t('stretch'), x, 3));
  check('ぷるん: 出はじめは縦につぶれて横に広い', st[0].stretchY < 0.5 && st[0].stretchX > 1.1);
  check('ぷるん: 途中で縦に行き過ぎる（伸びる）', st.some((a) => a.stretchY > 1.05 && a.stretchX < 1));
  const st1 = R.textAnimation(t('stretch'), 1, 3);
  check('ぷるん: 出きったら元の形', st1.stretchX === 1 && st1.stretchY === 1);
  check('ほかの動きは、形を変えない', ['fade', 'pop', 'zoom', 'slideUp', 'shake'].every((a) => { const x = R.textAnimation(t(a), 0.1, 3); return x.stretchX === 1 && x.stretchY === 1; }));
  check('どのスタイルの動きにも、名前がある', TEXT_PRESETS.every((p) => TEXT_ANIMATION_LABELS[p.text.animation]));
}

// ---- 字幕が潰れていないか・小さすぎないか・話者が決まっているか ----
{
  const { timelineChecks, strokeRatio, STROKE_CRUSH_RATIO } = await import('../src/model/checks.ts');
  const { createSequence, baseClip, textClip } = await import('../src/model/factory.ts');
  const { TEXT_PRESETS } = await import('../src/presets.ts');
  const sequence = createSequence();
  const vt = sequence.tracks.find((t) => t.kind === 'video');
  const tt = sequence.tracks.find((t) => t.kind === 'text');
  const video = { ...baseClip('video', vt.id), mediaId: 'm', start: 0, duration: 10 };
  const caption = (text) => textClip(tt.id, 1, 3, { content: 'こんにちは', role: 'caption', ...text });
  const measure = () => ({ x: 240, y: 900, w: 600, h: 120 });
  const kinds = (clip) => timelineChecks({ ...sequence, clips: [video, clip] }, measure).map((i) => i.kind);

  check('縁が太すぎる字幕を知らせる（大きさ 56 に縁 16）', kinds(caption({ fontSize: 56, strokeWidth: 16 })).includes('captionCrushed'));
  check('手本の単層字幕（大きさ 56・縁 6）は知らせない', !kinds(caption({ fontSize: 56, strokeWidth: 6, letterSpacing: 2 })).includes('captionCrushed'));
  check('外側の縁も合わせて数える', kinds(caption({ fontSize: 60, strokeWidth: 8, strokeWidth2: 8 })).includes('captionCrushed'));
  check('字を詰めていると、早めに知らせる', kinds(caption({ fontSize: 100, strokeWidth: 20, letterSpacing: -2 })).includes('captionCrushed') && !kinds(caption({ fontSize: 100, strokeWidth: 20, letterSpacing: 0 })).includes('captionCrushed'));
  check('用意してあるスタイルは、どれも潰れない', TEXT_PRESETS.every((p) => strokeRatio(p.text) <= STROKE_CRUSH_RATIO - (p.text.letterSpacing < 0 ? 0.03 : 0)), TEXT_PRESETS.filter((p) => strokeRatio(p.text) > 0.19).map((p) => `${p.key}:${strokeRatio(p.text).toFixed(3)}`).join(' '));
  check('小さすぎる文字を知らせる', kinds(caption({ fontSize: 30, strokeWidth: 3 })).includes('captionSmall'));
  check('ふつうの大きさは知らせない', !kinds(caption({ fontSize: 56, strokeWidth: 6 })).includes('captionSmall'));
  check('拡大してあれば、小さいとは言わない', !kinds({ ...caption({ fontSize: 30, strokeWidth: 3 }), scale: 2 }).includes('captionSmall'));
  check('縮めて合わせる文字は、大きさを見ない', !kinds(caption({ fontSize: 30, strokeWidth: 3, fit: 'shrink' })).includes('captionSmall'));
  check('話者を決めきれなかった字幕を知らせる', kinds(caption({ speakerGuess: '2' })).includes('speakerUnsure'));
  check('話者を決めたら知らせない', !kinds(caption({ speaker: '2', speakerGuess: null })).includes('speakerUnsure'));
}

// ---- 複数の信号で候補を選ぶ・評価 ----
{
  const C = await import('../src/model/candidates.ts');
  const n = 1200;
  const flat = () => new Float32Array(n).fill(-30);
  const bump = (arr, at, width, value) => { for (let i = at; i < at + width && i < arr.length; i++) arr[i] = value; return arr; };
  const sig = (key, at, width = 4, value = 2) => ({ key, strength: bump(new Float32Array(n), at, width, value) });
  const levels = flat();

  const both = C.findCandidates(levels, [sig('loud', 300), sig('chat', 310)], { length: 45 });
  check('2 つの信号が 30 秒以内に重なった所を候補にする', both.length === 1 && both[0].start <= 300 && both[0].end > 310 && both[0].signals.length === 2, JSON.stringify(both));
  check('理由が 1 行で分かる', both[0].reason === '音が大きくなった ＋ チャットが盛り上がった' || both[0].reason === 'チャットが盛り上がった ＋ 音が大きくなった', both[0].reason);
  check('1 つの信号だけの所は候補にしない', C.findCandidates(levels, [sig('loud', 300), sig('chat', 900)], { length: 45 }).length === 0);
  check('離れすぎた 2 つは重なりにしない（40 秒）', C.findCandidates(levels, [sig('loud', 300), sig('chat', 340)], { length: 45 }).length === 0);
  check('信号が弱い（1 未満）なら数えない', C.findCandidates(levels, [sig('loud', 300, 4, 0.8), sig('chat', 305)], { length: 45 }).length === 0);
  const three = C.findCandidates(levels, [sig('loud', 300), sig('chat', 305), sig('loud', 800), sig('chat', 805), sig('words', 802)].reduce((acc, s) => {
    const have = acc.find((x) => x.key === s.key);
    if (have) { for (let i = 0; i < n; i++) have.strength[i] = Math.max(have.strength[i], s.strength[i]); } else acc.push(s);
    return acc;
  }, []), { length: 45 });
  check('重なった信号が多い所を上に出す', three.length === 2 && three[0].signals.length === 3 && three[0].peak >= 780 && three[0].peak <= 830, JSON.stringify(three.map((c) => [c.peak, c.signals])));
  check('信号が 1 種類しか無ければ、候補は出ない（単一信号では出さない）', C.findCandidates(levels, [sig('loud', 300)], { length: 45 }).length === 0);

  // 信号を作る
  const quiet = flat();
  bump(quiet, 500, 6, -12);
  const loud = C.loudSignal(quiet);
  check('音が大きくなった所で、音の信号が立つ', loud.strength[502] >= 1 && loud.strength[100] < 1, `${loud.strength[502]}`);
  const bright = new Float32Array(n).fill(-20);
  bump(bright, 500, 6, -10);
  check('声が高まった所で、声の信号が立つ（鳴っている秒だけ）', C.voiceSignal(bright, quiet).strength[502] >= 1 && C.voiceSignal(bright, flat()).strength[502] === 0);
  const chat = C.chatSignal([...Array.from({ length: 60 }, (_, i) => i * 20), 700, 700.5, 701, 701.2, 702, 703, 703.5, 704], n);
  check('チャットが急に流れた所で、チャットの信号が立つ', chat.strength[702] >= 1 && chat.strength[200] < 1, `${chat.strength[702]} ${chat.strength[200]}`);
  const words = C.wordsSignal([{ start: 100, text: 'そうですね' }, { start: 400, text: 'うわやばい！まじで勝った' }, { start: 402, text: 'すごい' }], n);
  check('盛り上がる言葉が続いた所で、言葉の信号が立つ', words.strength[401] >= 1 && words.strength[100] < 1, `${words.strength[401]}`);
  check('盛り上がる言葉を数える', C.hypeCount('やばい、まじで勝った') === 3 && C.hypeCount('今日はいい天気ですね') === 0);

  // チャットのファイル
  eq('チャット: TwitchDownloader の JSON', C.parseChatTimes(JSON.stringify({ comments: [{ content_offset_seconds: 12.5 }, { content_offset_seconds: 3 }] })), [3, 12.5]);
  eq('チャット: chat-downloader の JSON', C.parseChatTimes(JSON.stringify([{ time_in_seconds: 5 }, { time_in_seconds: 61.2 }])), [5, 61.2]);
  eq('チャット: テキスト（[時:分:秒]）', C.parseChatTimes('[0:01:05] a: こんにちは\n[1:02:03] b: 草\n関係ない行'), [65, 3723]);
  eq('チャット: 読めないものは空', C.parseChatTimes('なにもない'), []);
  const yt = (ms, kind = 'liveChatTextMessageRenderer') => JSON.stringify({ replayChatItemAction: { videoOffsetTimeMsec: String(ms), actions: [{ addChatItemAction: { item: { [kind]: { message: { runs: [{ text: 'x' }] } } } } }] } });
  eq('チャット: yt-dlp の live_chat.json（発言とスーパーチャットだけを数える）', C.parseChatTimes([yt(65000), yt(70500, 'liveChatPaidMessageRenderer'), yt(80000, 'liveChatViewerEngagementMessageRenderer')].join('\n')), [65, 70.5]);

  // 評価
  const asset = C.ratingAssetKey({ name: 'rec.mp4', duration: 1200.4 });
  const r = (start, good, signals, at = 1) => ({ asset, start, end: start + 45, good, signals, at });
  let ratings = C.rate([], r(300, true, ['loud', 'chat']));
  check('評価を付けられる', C.ratingFor(ratings, asset, { start: 305, end: 350 })?.good === true);
  ratings = C.rate(ratings, r(300, false, ['loud', 'chat'], 2));
  check('付け直すと置き換わる', ratings.length === 1 && ratings[0].good === false);
  check('同じ評価をもう一度付けると、取り消す', C.rate(ratings, r(300, false, ['loud', 'chat'], 3)).length === 0);
  check('別の録画の評価は当てない', C.ratingFor(ratings, 'other|10', { start: 300, end: 345 }) === null);
  const many = [r(0, true, ['loud', 'chat']), r(100, true, ['chat', 'words']), r(200, true, ['chat']), r(300, false, ['loud', 'voice']), r(400, false, ['loud', 'voice']), r(500, false, ['voice'])];
  const pref = C.signalPreference(many);
  check('良いと言われた候補に多い信号ほど、好みが高い', pref.chat > 0.7 && pref.voice < 0.3 && pref.loud < pref.chat, JSON.stringify(pref));
  const cands = [
    { start: 600, end: 645, peak: 630, lift: 5, talk: 0.8, score: 4, signals: ['loud', 'voice'], reason: '' },
    { start: 700, end: 745, peak: 730, lift: 5, talk: 0.8, score: 3.6, signals: ['chat', 'words'], reason: '' },
  ];
  check('評価が少ないうちは、順番を変えない', C.applyRatings(cands, many.slice(0, 3), asset)[0].start === 600);
  check('評価が溜まると、好みの信号の候補が上に来る', C.applyRatings(cands, many, asset)[0].start === 700);
  const marked = C.applyRatings(cands, [...many, r(600, false, ['loud', 'voice'], 9)], asset);
  check('「違う」と言った候補は後ろへ回し、印を付ける', marked[marked.length - 1].start === 600 && marked[marked.length - 1].rated === 'bad' && marked[0].rated === null);
}

// ---- まとめ書き出しの続き・完成品の置き場 ----
{
  const P = await import('../src/model/exportProgress.ts');
  const id = P.batchId({ clips: [1, 2] }, { quality: 1080 });
  check('同じ中身・同じ設定なら、同じ印', id === P.batchId({ clips: [1, 2] }, { quality: 1080 }));
  check('中身が変われば、印が変わる', id !== P.batchId({ clips: [1, 3] }, { quality: 1080 }));
  check('設定が変われば、印が変わる', id !== P.batchId({ clips: [1, 2] }, { quality: 720 }));
  let rec = P.startBatch(id, '作品', [{ key: 'captions', label: '字幕あり' }, { key: 'clean', label: '字幕なし' }, { key: 'note', label: '投稿メモ' }], 1);
  check('始めたばかりは「続きから」にしない', !P.isResumable(rec, id));
  rec = P.markDone(rec, 'captions', 'a_sub.mp4');
  check('1 本終わっていれば、続きから再開できる', P.isResumable(rec, id));
  eq('残りは、終わっていないものだけ', P.remainingSteps(rec).map((s) => s.key), ['clean', 'note']);
  check('作品や設定が変わっていたら、再開しない', !P.isResumable(rec, 'other'));
  rec = P.markDone(P.markDone(rec, 'clean', 'a_nosub.mp4'), 'note');
  check('全部終わったら、再開するものは無い', !P.isResumable(rec, id) && P.remainingSteps(rec).length === 0);
  check('保存した記録を読み戻せる', P.sanitizeBatch(JSON.parse(JSON.stringify(rec)))?.steps.length === 3);
  check('壊れた記録は捨てる', P.sanitizeBatch({ id: 1 }) === null && P.sanitizeBatch(null) === null && P.sanitizeBatch({ id: 'a', name: 'b', steps: [] }) === null);

  const O = await import('../src/model/outputs.ts');
  const item = (n, at, project = '作品') => ({ id: `o${n}`, project, filename: `f${n}.mp4`, variant: '字幕あり', aspect: '9:16', quality: 1080, duration: 55, bytes: 1000, at, status: 'check', memo: '' });
  let list = O.addOutput(O.addOutput([], item(1, 1000)), item(2, 2000));
  eq('新しいものが先頭', list.map((i) => i.id), ['o2', 'o1']);
  eq('確認待ち → 確認済み → 投稿済み', [O.nextStatus('check'), O.nextStatus('ok'), O.nextStatus('posted')], ['ok', 'posted', null]);
  list = O.updateOutput(list, 'o1', { status: 'ok', memo: 'あ'.repeat(600) });
  check('状態とメモを変えられる（メモは 500 文字まで）', list.find((i) => i.id === 'o1').status === 'ok' && list.find((i) => i.id === 'o1').memo.length === 500);
  eq('状態ごとの件数', O.outputCounts(list), { check: 1, ok: 1, posted: 0 });
  check('一覧から外せる', O.removeOutput(list, 'o2').length === 1);
  const groups = O.groupOutputs([item(1, 0), item(2, 60000), item(3, 5 * 3600000), item(4, 5 * 3600000 + 1000, '別の作品')]);
  eq('同じ回に書き出したものを 1 組にする', groups.map((g) => g.map((i) => i.id)), [['o4'], ['o3'], ['o2', 'o1']]);
  check('壊れた行は捨て、足りない所は埋める', O.sanitizeOutputs([{ id: 'a', filename: 'x.mp4', status: 'weird' }, { nope: 1 }, null]).length === 1 && O.sanitizeOutputs([{ id: 'a', filename: 'x.mp4', status: 'weird' }])[0].status === 'check');
  let many = [];
  for (let i = 0; i < O.OUTPUT_LIMIT + 5; i++) many = O.addOutput(many, item(i, i));
  check('覚える数に上限がある（古いものから捨てる）', many.length === O.OUTPUT_LIMIT && many[0].id === `o${O.OUTPUT_LIMIT + 4}`);
}

{
  // フィルタが使えない端末（iPadOS 17 以前の Safari）: 効かない色のエフェクトを名前で出す・ぼかしは代わりの描き方の半径
  const R = await import('../src/engine/renderer.ts');
  check('画面の無い所では、フィルタは使えないとみなす', R.canvasFilterSupported() === false);
  const fx = [
    { id: 'a', type: 'blur', intensity: 0.2 },
    { id: 'b', type: 'grayscale', intensity: 1 },
    { id: 'c', type: 'grayscale', intensity: 0.5 },
    { id: 'd', type: 'brightness', intensity: 0.7 },
    { id: 'e', type: 'zoom', intensity: 0.5 },
  ];
  R.setCanvasFilterSupportForTest(false);
  eq('使えないとき: 色のエフェクトだけを 1 度ずつ（ぼかし・動きは入れない）', R.unsupportedEffectTypes(fx), ['grayscale', 'brightness']);
  R.setCanvasFilterSupportForTest(true);
  eq('使えるとき: 何も出さない', R.unsupportedEffectTypes(fx), []);
  R.setCanvasFilterSupportForTest(null);
  check('ぼかしの半径は強さ × 30（画角の座標）', Math.abs(R.softBlurRadius(fx, 0, 5) - 6) < 1e-9);
  check('ぼかしが 2 つなら足す・無ければ 0', Math.abs(R.softBlurRadius([fx[0], { ...fx[0], id: 'z' }], 0, 5) - 12) < 1e-9 && R.softBlurRadius(fx.slice(1), 0, 5) === 0);
}

{
  // 自動保存が入りきらないとき（projectSave.ts）: 消してよい控えを消して入れる・予備の置き場も無ければ「控えられない」
  const store = new Map();
  let quota = 1000;
  const used = () => [...store].reduce((n, [k, v]) => n + k.length + v.length, 0);
  const fake = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      const before = store.get(k);
      store.set(k, String(v));
      if (used() > quota) {
        if (before === undefined) store.delete(k);
        else store.set(k, before);
        throw new Error('QuotaExceededError');
      }
    },
    removeItem: (k) => store.delete(k),
  };
  const hadLocal = 'localStorage' in globalThis;
  const prevLocal = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { value: fake, configurable: true, writable: true });
  const PS = await import('../src/store/projectSave.ts');
  eq('入るときは、ふつうに控える', await PS.saveProjectText('vivid.project', 'a'.repeat(300)), 'ok');
  store.set('vivid-edit.media-log', 'x'.repeat(500));
  eq('入りきらないときは、消してよい控え（読み込みの記録）を消して入れる', [await PS.saveProjectText('vivid.project', 'b'.repeat(600)), store.has('vivid-edit.media-log'), store.get('vivid.project')?.length], ['ok', false, 600]);
  eq('それでも入らず、予備の置き場も無ければ「控えられない」', [await PS.saveProjectText('vivid.project', 'c'.repeat(2000)), PS.saveState()], ['failed', 'failed']);
  check('控えられなかったときも、前の控えは消さない', store.get('vivid.project')?.length === 600);
  eq('また入るようになったら、知らせも消える', [await PS.saveProjectText('vivid.project', 'd'.repeat(100)), PS.saveState()], ['ok', 'ok']);
  check('印が無ければ、予備は読まない', PS.hasSpareProject('vivid.project') === false && (await PS.loadSpareProject('vivid.project')) === null);
  if (hadLocal) Object.defineProperty(globalThis, 'localStorage', { value: prevLocal, configurable: true, writable: true });
  else delete globalThis.localStorage;
}

{
  // 止まっているプレビューの頭のコマ: テロップは出きった姿で描く（出きる時刻）
  const R = await import('../src/engine/renderer.ts');
  const F = await import('../src/model/factory.ts');
  const text = (over = {}) => ({ ...F.DEFAULT_TEXT, ...over });
  const clip = (over = {}) => ({ duration: 3, fadeIn: 0, fadeOut: 0, ...over });
  const near = (a, b) => Math.abs(a - b) < 1e-6;
  check('出てくる動きの長さのあと', near(R.settledTime(clip(), text({ animation: 'pop', animationDuration: 0.4 })), 0.4));
  check('フェードインのほうが長ければ、そのあと', near(R.settledTime(clip({ fadeIn: 1 }), text({ animation: 'fade', animationDuration: 0.4 })), 1));
  check('タイプライターは、全部の字が出たあと（7 字 × 0.045 秒）', near(R.settledTime(clip(), text({ animation: 'typewriter', animationDuration: 0.1 })), 7 * 0.045));
  check('消えていく動き・フェードアウトには入らない', R.settledTime(clip({ duration: 1, fadeIn: 2, fadeOut: 0.5 }), text({ animationDuration: 0.4 })) < 0.5);
  check('とても短いテロップでも、負にならない', R.settledTime(clip({ duration: 0.1, fadeOut: 0.5 }), text()) === 0);
}

{
  // はじめかたの「入れた動画を並べる」: 最後にまとめて入れた動画だけ（古い素材まで並べない）
  const G = await import('../src/model/latestBatch.ts');
  {
    const a = (id, kind, at) => ({ id, name: id, kind, createdAt: at });
    const now = 10_000_000;
    eq('2 分以内に入れた動画だけを、入れた順に', G.latestBatch([a('old', 'video', now - 600_000), a('b', 'video', now), a('a', 'video', now - 30_000), a('pic', 'image', now), a('bgm', 'audio', now)]).map((x) => x.id), ['a', 'b']);
    eq('動画が無ければ空', G.latestBatch([a('pic', 'image', now)]), []);
  }
}

{
  // プレビューのピンチ（指 2 本）で大きさを変える
  const P = await import('../src/model/pinch.ts');
  check('指の間隔が 2 倍なら、大きさも 2 倍', Math.abs(P.pinchScale(1.5, 100, 200) - 3) < 1e-9);
  check('閉じれば小さく', Math.abs(P.pinchScale(1, 120, 40) - 1 / 3) < 1e-9);
  eq('上限・下限で止まる（ホイールと同じ 0.1〜6）', [P.pinchScale(2, 10, 1000), P.pinchScale(1, 1000, 1)], [6, 0.1]);
  check('間隔が 0 のときは変えない', P.pinchScale(1.2, 0, 50) === 1.2 && P.pinchScale(1.2, 50, 0) === 1.2);
}

{
  // 音だけ書き出す（WAV）: 頭と 16bit の並び
  let X = null;
  try { X = await import('../src/engine/offline-export.ts'); } catch (e) { X = { error: e }; }
  if (X.wavHeader) {
    const h = new DataView(X.wavHeader(48000, 2, 48000));
    const tag = (at) => String.fromCharCode(h.getUint8(at), h.getUint8(at + 1), h.getUint8(at + 2), h.getUint8(at + 3));
    eq('WAV の頭: RIFF・WAVE・PCM 2ch 48kHz 16bit・中身の長さ', [tag(0), tag(8), h.getUint16(20, true), h.getUint16(22, true), h.getUint32(24, true), h.getUint16(34, true), h.getUint32(40, true), h.getUint32(4, true)], ['RIFF', 'WAVE', 1, 2, 48000, 16, 48000 * 4, 36 + 48000 * 4]);
    const pcm = new DataView(X.toPcm16([new Float32Array([0, 1, -1, 2]), new Float32Array([0.5, -0.5, 0, -2])], 4));
    eq('左右を交互に・はみ出しは切る', [0, 1, 2, 3, 4, 5, 6, 7].map((i) => pcm.getInt16(i * 2, true)), [0, 16383, 32767, -16384, -32768, 0, 32767, -32768]);
  } else {
    check('offline-export を読み込める（WAV の試験）', false, String(X.error).slice(0, 200));
  }
}

{
  // タイムラインの段を足す・空の段を消す
  const T = await import('../src/model/tracks.ts');
  const F = await import('../src/model/factory.ts');
  let seq = F.createSequence();
  const added = T.appendTrack(seq, 'video');
  seq = added.sequence;
  eq('映像の段を足すと V3（並びの最後＝いちばん上に重なる）', [seq.tracks.at(-1).name, seq.tracks.at(-1).id === added.trackId], ['V3', true]);
  seq = T.appendTrack(seq, 'text').sequence;
  seq = T.appendTrack(seq, 'audio').sequence;
  eq('テロップは T2・音は A3', seq.tracks.slice(-2).map((t) => t.name), ['T2', 'A3']);
  const v2 = seq.tracks.find((t) => t.name === 'V2');
  seq = T.removeEmptyTrack(seq, v2.id);
  eq('途中を消しても、次の名前は重ならない（V1・V3 → V4）', T.appendTrack(seq, 'video').sequence.tracks.filter((t) => t.kind === 'video').map((t) => t.name), ['V1', 'V3', 'V4']);
  const v1 = seq.tracks.find((t) => t.name === 'V1');
  const withClip = { ...seq, clips: [{ id: 'c', trackId: v1.id, start: 0, duration: 1 }] };
  check('クリップのある段は消せない（そのまま）', T.removeEmptyTrack(withClip, v1.id) === withClip && !T.trackRemovable(withClip, v1.id).ok);
  const t1 = seq.tracks.find((t) => t.name === 'T1');
  const t2 = seq.tracks.find((t) => t.name === 'T2');
  const oneText = T.removeEmptyTrack(seq, t2.id);
  check('種類ごとの最後の 1 段は消せない', T.removeEmptyTrack(oneText, t1.id) === oneText && /最後の 1 つ/.test(T.trackRemovable(oneText, t1.id).reason));
}

{
  // 録画: 入れ物の選び方と、ファイル名
  const R = await import('../src/engine/recorder.ts');
  eq('MP4 が使えれば MP4（Safari・iPad）', R.pickRecordType((m) => m.startsWith('video/mp4'))?.ext, 'mp4');
  eq('MP4 が無ければ WebM（Chromium）', R.pickRecordType((m) => m.startsWith('video/webm'))?.mime, 'video/webm;codecs=vp9,opus');
  eq('どれも無ければ null', R.pickRecordType(() => false), null);
  eq('名前に種類と日時', [R.recordingName('camera', 'mp4', new Date(2026, 10, 28, 9, 5, 7)), R.recordingName('screen', 'webm', new Date(2026, 0, 2, 3, 4, 5))], ['カメラ録画_20261128-090507.mp4', '画面録画_20260102-030405.webm']);
}

{
  // 連番の画像: ZIP（格納だけ）と、書き出すコマの番号
  const Z = await import('../src/engine/zip.ts');
  eq('CRC32（"123456789" → CBF43926）', Z.crc32(new TextEncoder().encode('123456789')).toString(16), 'cbf43926');
  const zip = new Z.ZipWriter(new Date(2026, 11, 3, 9, 8, 10));
  zip.add('a.txt', new Uint8Array(new TextEncoder().encode('hello')));
  zip.add('b/c.bin', new Uint8Array([1, 2, 3]));
  const bytes = new Uint8Array(await zip.finish().arrayBuffer());
  const v = new DataView(bytes.buffer);
  const end = bytes.length - 22;
  eq('ZIP: 先頭は PK0304・終わりの目次に 2 件・目次の位置', [v.getUint32(0, true).toString(16), v.getUint32(end, true).toString(16), v.getUint16(end + 10, true), v.getUint32(end + 16, true)], ['4034b50', '6054b50', 2, 30 + 5 + 5 + 30 + 7 + 3]);
  check('ZIP: 中身はそのまま（格納）', new TextDecoder().decode(bytes.slice(30 + 5, 30 + 5 + 5)) === 'hello');
  let threw = false;
  try { zip.add('日本語.png', new Uint8Array(1)); } catch { threw = true; }
  check('ZIP: 名前は英数字だけ（日本語は断る）', threw);
  let X = null;
  try { X = await import('../src/engine/offline-export.ts'); } catch (e) { X = { error: e }; }
  if (X.sequenceFrameIndexes) {
    eq('全部のコマ（0〜0.2 秒・30fps）', X.sequenceFrameIndexes(0, 0.2, 30, 1), [0, 1, 2, 3, 4, 5]);
    eq('1 秒に 1 枚（0〜4 秒）', X.sequenceFrameIndexes(0, 4, 30, 30), [0, 30, 60, 90]);
    eq('範囲（1.5〜2.6 秒・1 秒に 1 枚）', X.sequenceFrameIndexes(1.5, 2.6, 30, 30), [45, 75]);
    eq('長さの端数は動画の書き出しと同じに数える（4.01 秒 → 120 コマ）', X.sequenceFrameIndexes(0, 4.01, 30, 1).length, 120);
  } else check('offline-export を読み込める（連番）', false, String(X.error).slice(0, 200));
}

{
  // チャットで編集を頼む: 計画を当てる（おかしな手は飛ばす）・タイムラインの要約・返事の読み取り
  const C = await import('../src/model/chatEdit.ts');
  const F = await import('../src/model/factory.ts');
  const empty = { start: null, end: null, time: null, clip_ids: null, clip_id: null, ripple: null, text: null, duration: null, font_size: null, color: null, volume: null, speed: null, scale: null, x: null, y: null, muted: null };
  const op = (o) => ({ ...empty, ...o });
  let seq = F.createSequence();
  const v1 = seq.tracks.find((t) => t.name === 'V1');
  const a1 = seq.tracks.find((t) => t.name === 'A1');
  const t1 = seq.tracks.find((t) => t.name === 'T1');
  const vid = { ...F.baseClip('video', v1.id), id: 'v', start: 0, duration: 10, mediaId: 'm', linkId: 'L', volume: 1 };
  const aud = { ...F.baseClip('audio', a1.id), id: 'a', start: 0, duration: 10, mediaId: 'm', linkId: 'L', volume: 1 };
  const cap = { ...F.textClip(t1.id, 2, 3, { content: '字幕' }), id: 't' };
  seq = { ...seq, clips: [vid, aud, cap] };
  const r1 = C.applyPlan(seq, [op({ op: 'cut_range', start: 0, end: 3 })]);
  eq('頭の 3 秒を切る: 映像と音は 7 秒に、字幕は前へ', [r1.done, r1.sequence.clips.find((c) => c.kind === 'video').duration, r1.sequence.clips.find((c) => c.kind === 'audio').duration], [1, 7, 7]);
  const r2 = C.applyPlan(seq, [op({ op: 'edit_text', clip_id: 't', font_size: 96, color: '#ffcc00' }), op({ op: 'edit_clip', clip_id: 'v', volume: 0.5, speed: 2 })]);
  const by = (s, id) => s.clips.find((c) => c.id === id);
  eq('字幕を大きく・黄色に', [by(r2.sequence, 't').text.fontSize, by(r2.sequence, 't').text.color], [96, '#ffcc00']);
  eq('つないだ動画の音量は音の側へ、速度は両方へ（長さも半分）', [by(r2.sequence, 'a').volume, by(r2.sequence, 'v').volume, by(r2.sequence, 'v').duration, by(r2.sequence, 'a').duration], [0.5, 1, 5, 5]);
  const r3 = C.applyPlan(seq, [op({ op: 'edit_clip', clip_id: 'nope', volume: 2 }), op({ op: 'cut_range', start: 5, end: 5 }), op({ op: 'add_text', text: '登録してね', start: 7, duration: 3, font_size: 9999 })]);
  eq('おかしな手（無い id・空の範囲）は飛ばして、理由を返す', [r3.done, r3.skipped.length], [1, 2]);
  check('足したテロップの大きさは範囲に収める', r3.sequence.clips.some((c) => c.kind === 'text' && c.text.content === '登録してね' && c.text.fontSize === 400));
  const r4 = C.applyPlan(seq, [op({ op: 'edit_clip', clip_id: 'v', volume: 5, speed: 100, x: -9 })]);
  eq('値は範囲に収める（音量 2・速度 4・左右 -1）', [by(r4.sequence, 'a').volume, by(r4.sequence, 'v').speed, by(r4.sequence, 'v').x], [2, 4, -1]);
  const summary = JSON.parse(C.timelineSummary(seq, 1.234, ['t'], () => '配信.mp4'));
  eq('要約: 長さ・再生位置・クリップ（字幕の文字・名前・選択）', [summary.length, summary.playhead, summary.clips.length, summary.clips.find((c) => c.id === 't').text, summary.clips.find((c) => c.id === 't').selected, summary.clips.find((c) => c.id === 'v').name], [10, 1.23, 3, '字幕', true, '配信.mp4']);
  eq('返事を計画として読む', C.parsePlan('{"reply":"切ります","operations":[]}').reply, '切ります');
  let bad = false;
  try { C.parsePlan('{"reply":1}'); } catch { bad = true; }
  check('形の違う返事は断る', bad);
  check('計画の形（構造化出力）: 全部の項目が必須・余計な項目なし', C.PLAN_SCHEMA.properties.operations.items.required.length === Object.keys(C.PLAN_SCHEMA.properties.operations.items.properties).length && C.PLAN_SCHEMA.properties.operations.items.additionalProperties === false);
}

{
  // 小さい素材をきれいに拡大: 使えないとき・拡大でないときは null（呼び出し側はふつうに描く）
  const U = await import('../src/engine/upscale.ts');
  const src = { sx: 0, sy: 0, sw: 540, sh: 960 };
  check('拡大の差が小さい（1.2 倍未満）ときは使わない', U.upscale({}, src, { width: 540, height: 960 }, 600, 1000) === null);
  check('大きすぎる（4096 超）ときは使わない', U.upscale({}, src, { width: 540, height: 960 }, 5000, 9000) === null);
  check('画面の無い所（WebGL2 が無い）では使えない', U.upscaleAvailable() === false && U.upscale({}, src, { width: 540, height: 960 }, 1080, 1920) === null);
}

{
  // 確かめリスト: 頭 3 秒の絵の動き
  const K = await import('../src/model/checks.ts');
  eq('取るコマの時刻（0〜3 秒、0.5 秒おき）', K.motionSampleTimes(10), [0, 0.5, 1, 1.5, 2, 2.5, 3]);
  eq('ちょうど 3 秒の作品は、終わりの少し手前まで（作品の外の黒を取らない）', K.motionSampleTimes(3).at(-1), 2.95);
  const flat = new Uint8ClampedArray(100).fill(120);
  const noisy = (seed) => Uint8ClampedArray.from({ length: 100 }, (_, i) => 120 + (((i * 7 + seed) % 3) - 1));
  check('止まった絵（明るさのゆらぎ 1 未満）は知らせる', K.motionChecks([flat, noisy(1), noisy(2), flat, noisy(3)], 10).some((i) => i.kind === 'stillStart'));
  const moved = Uint8ClampedArray.from({ length: 100 }, (_, i) => (i < 50 ? 20 : 220));
  check('どこかで場面が変われば知らせない', K.motionChecks([flat, flat, moved, moved], 10).length === 0);
  check('3 秒より短い作品・コマが足りないときは見ない', K.motionChecks([flat, flat, flat], 2).length === 0 && K.motionChecks([flat, flat], 10).length === 0);
  eq('差の平均', K.frameDifference([0, 10, 20], [10, 10, 0]), 10);
}

// ---- 候補リスト（ピーク探し → ViViD Edit の受け渡し） ----
{
  const L = await import('../src/model/peakList.ts');
  const list = L.makePeakList({ name: 'rec.mp4', duration: 10800.456 }, [
    { start: 100.123, end: 145, peak: 130, reason: '音が大きくなった ＋ チャットで笑い', score: 4.567 },
    { start: 300, end: 290, peak: 295, reason: '逆さま', score: 1 },
  ], 1000);
  check('作ったリストは、自分で読める', JSON.stringify(L.parsePeakList(JSON.stringify(list))) === JSON.stringify(list));
  check('終わりが頭より前のものは入れない', list.items.length === 1 && list.items[0].start === 100.12);
  check('同じ録画とみなす（名前が同じで、長さの差が 2 秒以内）', L.matchesRecording(list, { name: 'rec.mp4', duration: 10801.9 }));
  check('名前が違えば別の録画', !L.matchesRecording(list, { name: 'other.mp4', duration: 10800.456 }));
  check('長さが 2 秒より違えば別の録画', !L.matchesRecording(list, { name: 'rec.mp4', duration: 10790 }));
  check('違う形のものは読まない', L.parsePeakList({ kind: 'x', version: 1 }) === null && L.parsePeakList('{壊れた') === null && L.parsePeakList(null) === null);
  check('新しすぎる版は読まない（知らない形を読み違えない）', L.parsePeakList({ ...list, version: L.PEAK_LIST_VERSION + 1 }) === null);
  const messy = L.parsePeakList({ ...list, items: [{ start: 1, end: 5 }, { start: 'a', end: 3 }, { start: 9000, end: 99999, reason: 'x'.repeat(500) }] });
  check('壊れた候補は捨て、足りない所は埋め、録画の長さで切る', messy.items.length === 2 && messy.items[0].peak === 1 && messy.items[0].reason === '' && messy.items[1].end === 10800.46 && messy.items[1].reason.length === 200);
  eq('ファイル名', L.peakListFilename('配信 2026/12/10: 雑談.mp4'), '配信_2026_12_10_雑談_peaks.json');
}

// ---- 音の大きさを秒ごとに積み上げる（本体とピーク探しで共通） ----
{
  const { createLevelAccumulator } = await import('../src/engine/levelScan.ts');
  const rate = 100;
  const acc = createLevelAccumulator(3.7);
  check('秒の数は切り捨て', acc.seconds === 3);
  const loud = new Float32Array(rate).fill(0.5);
  const quiet = new Float32Array(rate).fill(0.05);
  acc.add([loud], rate, 0);
  acc.add([quiet], rate, 1);
  const r = acc.finish();
  check('大きい秒ほど大きい値（0.5 は約 -6dB）', Math.abs(r.levels[0] - 20 * Math.log10(0.5)) < 0.01 && r.levels[1] < r.levels[0]);
  check('音の無い秒は -100', r.levels[2] === -100 && r.bright[2] === -100);
  const acc2 = createLevelAccumulator(3);
  acc2.add([new Float32Array(3 * rate).fill(0.2)], rate, 0, 1, 2);
  const r2 = acc2.finish();
  check('頼んだ範囲の秒だけを数える', r2.levels[0] === -100 && r2.levels[1] > -100 && r2.levels[2] === -100);
  const hi = createLevelAccumulator(1);
  hi.add([Float32Array.from({ length: rate }, (_, i) => (i % 2 ? 0.3 : -0.3))], rate, 0);
  const lo = createLevelAccumulator(1);
  lo.add([Float32Array.from({ length: rate }, (_, i) => 0.3 * Math.sin(i / 10))], rate, 0);
  check('高い音ほど「高い成分の割合」が大きい', hi.finish().bright[0] > lo.finish().bright[0]);
}

// ---- もっと探す ----
{
  const C = await import('../src/model/candidates.ts');
  const n = 3600;
  const levels = new Float32Array(n).fill(-30);
  const loud = new Float32Array(n);
  const chat = new Float32Array(n);
  // 2 つの信号が重なる所を 8 か所（強さを少しずつ変える）、音だけの所を 3 か所
  for (let k = 0; k < 8; k++) for (let i = 0; i < 4; i++) { loud[200 + k * 400 + i] = 2 + k * 0.1; chat[205 + k * 400 + i] = 2; }
  for (const at of [100, 1500, 3300]) for (let i = 0; i < 6; i++) levels[at + i] = -10;
  const signals = [{ key: 'loud', strength: loud }, { key: 'chat', strength: chat }];
  const first = C.candidatePage(levels, signals, { length: 45, count: 5 });
  check('はじめは 5 件・まだある', first.strong.length === 5 && !first.exhausted);
  const more = C.candidatePage(levels, signals, { length: 45, count: 10 });
  check('もっと探すと、前の 5 件はそのままで後ろに足される', more.strong.slice(0, 5).every((c, i) => c.start === first.strong[i].start) && more.strong.length === 8);
  check('重なる所が尽きたら「これで全部」', more.exhausted && more.weak.length === 0);
  const withLoud = C.candidatePage(levels, signals, { length: 45, count: 10, withLoud: true });
  check('頼めば、残りを音の大きさだけの候補で埋める（重なった候補とは重ならない）', withLoud.weak.length === 2 && withLoud.weak.every((w) => w.reason === C.LOUD_ONLY_REASON && !withLoud.strong.some((s) => w.start < s.end && s.start < w.end)), JSON.stringify(withLoud.weak.map((w) => [w.start, w.end])));
  const all = C.candidatePage(levels, signals, { length: 45, count: 20, withLoud: true });
  check('音の大きさだけの候補も尽きたら「これで全部」', all.exhausted && all.strong.length + all.weak.length < 20);
}

{
  // まとめて書き出す: 3 分までに切った版
  const B = await import('../src/model/batchExport.ts');
  const F = await import('../src/model/factory.ts');
  let seq = F.createSequence();
  const v1 = seq.tracks.find((t) => t.name === 'V1');
  const a1 = seq.tracks.find((t) => t.name === 'A1');
  const t1 = seq.tracks.find((t) => t.name === 'T1');
  const clip = (id, track, kind, start, duration, extra = {}) => ({ ...F.baseClip(kind, track.id), id, start, duration, ...extra });
  seq = { ...seq, clips: [clip('v1', v1, 'video', 0, 120), clip('v2', v1, 'video', 120, 100, { fadeIn: 0.5 }), clip('a', a1, 'audio', 0, 220), clip('t', t1, 'text', 175, 10), clip('late', t1, 'text', 200, 5)] };
  const cut = B.trimToLength(seq, 180);
  const by = (id) => cut.clips.find((c) => c.id === id);
  eq('3 分で切る: またがるクリップは短く・後から始まるものは除く', [by('v2').duration, by('a').duration, by('t').duration, by('late'), by('v1').duration], [60, 180, 5, undefined, 120]);
  eq('切った映像・音には短いフェードアウト（テロップには付けない）', [by('v2').fadeOut, by('a').fadeOut, by('t').fadeOut, by('v1').fadeOut], [0.3, 0.3, 0, 0]);
  check('3 分の版: 縦長で 3 分を超えるときだけ作る', B.needsShortVersion('9:16', seq) && !B.needsShortVersion('16:9', seq) && !B.needsShortVersion('9:16', cut));
  eq('「3 分までに切った版」を選ぶと、そのシーケンス', B.variantSequence(seq, 'short').clips.length, 4);

  // 話の切れ目で切る
  const near = (name, a, b) => check(name, Math.abs(a - b) < 1e-6, String(a));
  const cap = (id, start, duration) => F.textClip(t1.id, start, duration, { content: id, role: 'caption' });
  const talk = (caps, extra = []) => ({ ...seq, clips: [clip('rec', v1, 'video', 0, 240), clip('snd', a1, 'audio', 0, 240), ...caps, ...extra] });
  // 字幕が 3:00 をまたぐ: その字幕の言い出す直前で切る
  const across = talk([cap('c1', 170, 6), cap('c2', 177, 5)]);
  near('字幕が 3:00 をまたぐなら、その字幕を言い出す直前で切る', B.shortCutPoint(across, 180), 177);
  near('つながった字幕の間では切らず、言い出す前で切る', B.shortCutPoint(talk([cap('c1', 170, 6), cap('c2', 176, 6)]), 180), 170);
  near('間が短くても（0.2 秒）、次を言い出す前で切る', B.shortCutPoint(talk([cap('c1', 160, 16), cap('c2', 176.2, 5)]), 180), 176.2);
  near('上限の時刻が字幕と字幕の間なら、上限ちょうど', B.shortCutPoint(talk([cap('c1', 160, 16), cap('c2', 178, 5)]), 177), 177);
  check('切った版に、言いかけの字幕は入らない', !B.variantSequence(across, 'short').clips.some((c) => c.text?.content === 'c2'));
  near('3:00 で字幕が出ていなければ、ちょうど 3:00 で切る（手前の字幕の終わりより後ろ）', B.shortCutPoint(talk([cap('c1', 170, 6), cap('c2', 181, 3)]), 180), 180);
  // 間を詰めた継ぎ目で切る（字幕なし）
  const jet = { ...seq, clips: [clip('p1', v1, 'video', 0, 172.4), clip('p2', v1, 'video', 172.4, 60)] };
  near('字幕が無ければ、手前の継ぎ目（間を詰めた所）で切る', B.shortCutPoint(jet, 180), 172.4);
  const jetCut = B.variantSequence(jet, 'short');
  eq('継ぎ目ちょうどで切っても、そこで終わる映像に短いフェードアウト', [jetCut.clips.length, jetCut.clips[0].fadeOut], [1, 0.3]);
  check('切り落とすものが無ければ、フェードは付けない', B.trimToLength(jet, 300).clips.every((c) => c.fadeOut === 0));
  near('継ぎ目が遠すぎる（15 秒より前）なら、3:00 ちょうど', B.shortCutPoint({ ...seq, clips: [clip('p1', v1, 'video', 0, 150), clip('p2', v1, 'video', 150, 90)] }, 180), 180);
  near('しゃべっている途中の継ぎ目では切らず、言い出す前で切る', B.shortCutPoint(talk([cap('c1', 170, 12)], [clip('p3', v1, 'video', 175, 30)]), 180), 170);
  near('1 本の録画をそのまま置いただけなら、3:00 ちょうど（いままでどおり）', B.shortCutPoint(talk([]), 180), 180);
}

{
  // 間を詰める: 音の大きさだけ / 声だけを見る（tempoPlan）
  const TP = await import('../src/engine/tempoPlan.ts');
  const L = await import('../src/analysis/audio/loudness.ts');
  const sr = 16000;
  const len = sr * 4;
  // 0〜1 秒と 3〜4 秒に音、間は 2 秒（声ではない一定の音）
  const data = new Float32Array(len);
  for (let i = 0; i < len; i++) { const t = i / sr; data[i] = (t < 1 || t >= 3) ? 0.3 * Math.sin(2 * Math.PI * 220 * t) : 0; }
  const buf = { sampleRate: sr, length: len, numberOfChannels: 1, duration: len / sr, getChannelData: () => data };
  const track = L.analyzeLoudness(buf);
  const level = TP.tempoPlan(track, 0.5, null);
  check('声らしさの列が無ければ、音の大きさだけで見る（間の 2 秒を見つける）', level.usedMode === 'level' && level.removed > 1.5, `${level.usedMode} ${level.removed}`);
  const voice = TP.tempoPlan(track, 0.5, TP.voiceFeatures(buf, track));
  check('声だけを見るときは speech で見る（声らしくない一定の音だけなら、何もしない）', voice.usedMode === 'speech' && voice.noSpeechFound && voice.removed === 0, `${voice.usedMode} ${voice.noSpeechFound} ${voice.removed}`);
}

{
  // 文字起こしの音: 読みながら 16kHz・モノラルへ縮める（resample）
  const R = await import('../src/model/resample.ts');
  const tone = (rate, hz, sec, amp = 0.5) => Float32Array.from({ length: Math.round(rate * sec) }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate));
  const pass = (planes, rate, chunk) => {
    const r = R.createMonoResampler(rate, 16000, 0.1); // わざと短い見込み（入れ物が伸びること）
    const n = planes[0].length;
    for (let i = 0; i < n; i += chunk) { const len = Math.min(chunk, n - i); r.push(planes.map((p) => p.subarray(i, i + len)), len); }
    return r.finish();
  };
  const rms = (a, from = 0, to = a.length) => { let e = 0; for (let i = from; i < to; i++) e += a[i] * a[i]; return Math.sqrt(e / (to - from)); };
  for (const rate of [48000, 44100, 32000]) {
    const got = pass([tone(rate, 1000, 1)], rate, 1024);
    const want = tone(16000, 1000, 1);
    let worst = 0;
    for (let i = 200; i < want.length - 200; i++) worst = Math.max(worst, Math.abs(got[i] - want[i]));
    check(`${rate}Hz → 16kHz で、長さが合う`, got.length === 16000, `${got.length}`);
    check(`${rate}Hz → 16kHz で、声の高さの音は時刻も大きさもそのまま`, worst < 0.002, `${worst}`);
    const hiss = pass([tone(rate, 11000, 1)], rate, 1024);
    check(`${rate}Hz → 16kHz で、表せない高い音は折り返さず消える（-60dB より下）`, rms(hiss, 200, 15800) < 0.3536 / 1000, `${rms(hiss, 200, 15800)}`);
  }
  const l = tone(48000, 300, 0.5); const r = tone(48000, 900, 0.5);
  const whole = pass([l, r], 48000, l.length); const bits = pass([l, r], 48000, 617);
  check('切れ目の位置で結果が変わらない', whole.length === bits.length && whole.every((v, i) => v === bits[i]));
  check('同じレートなら、そのまま通す', pass([tone(16000, 440, 0.2)], 16000, 333).every((v, i) => v === tone(16000, 440, 0.2)[i]));
  const mix = (n) => { const out = new Float32Array(1); R.downmix(Array.from({ length: n }, (_, i) => Float32Array.of(i + 1)), 1, out); return out[0]; };
  check('ステレオは平均で混ぜる', Math.abs(mix(2) - 1.5) < 1e-6);
  check('5.1 は中央を中心に、低音の専用は入れずに混ぜる', Math.abs(mix(6) - (Math.SQRT1_2 * 3 + 3 + 0.5 * 11)) < 1e-5);
  check('音が 1 つも来なければ空', R.createMonoResampler(48000, 16000, 1).finish().length === 0);
}

{
  // 話す人の振り分け: どの素材の、どこを読むか（speakerRows）
  const SR = await import('../src/model/speakerRows.ts');
  const F = await import('../src/model/factory.ts');
  const { nestClips } = await import('../src/model/nest.ts');
  const base = F.createSequence();
  const [v] = base.tracks.filter((t) => t.kind === 'video'); const [a] = base.tracks.filter((t) => t.kind === 'audio'); const [t] = base.tracks.filter((x) => x.kind === 'text');
  const mk = (id, trackId, kind, mediaId, start, duration, sourceIn = 0, speed = 1) => ({ ...F.baseClip(kind, trackId), id, mediaId, start, duration, sourceIn, speed });
  const row = F.textClip(t.id, 12, 2, { content: 'あ' });
  const flat = { ...base, clips: [mk('v', v.id, 'video', 'REC', 0, 30, 100, 2), mk('bgm', a.id, 'audio', 'BGM', 0, 60), row] };
  const at = (seq, clip = row) => { const r = SR.speakerRows(seq, [clip]).get(clip.id); return r ? [r.mediaId, r.from, r.to].join() : 'なし'; };
  check('行の時間を、素材の秒に直す（速さ込み）', at(flat) === 'REC,124,128', at(flat));
  const nested = { ...nestClips(flat, ['v'], '縦 3 段', 'n').sequence };
  check('まとめたクリップの中の声も見つける（BGM ではなく）', at(nested) === 'REC,124,128', at(nested));
  const late = F.textClip(t.id, 40, 2, { content: 'い' });
  check('動画の声が無い時間は、音だけのクリップを見る', at({ ...flat, clips: [...flat.clips, late] }, late) === 'BGM,40,42');
  const none = F.textClip(t.id, 80, 2, { content: 'う' });
  check('何も鳴っていない行は入らない', at({ ...flat, clips: [...flat.clips, none] }, none) === 'なし');

  const span = (id, from, to) => ({ clipId: id, mediaId: 'REC', from, to });
  const runs = SR.readingRuns([span('c', 3600, 3603), span('a', 0, 2), span('b', 10, 12), span('d', 3601, 3602)]);
  check('近い行は続けて読み、離れた場面のあいだは飛ばす', runs.map((r) => r.map((x) => x.clipId).join('')).join('|') === 'ab|cd', JSON.stringify(runs));

  // 100Hz の「録画」: 標本の値 = 番号
  const collect = (rows, total, chunk, start = 0) => {
    const got = new Map();
    const c = SR.createRowCollector(rows, (r, samples) => got.set(r.clipId, samples && [samples[0], samples.length]));
    for (let i = 0; i < total; i += chunk) { const n = Math.min(chunk, total - i); const p = Float32Array.from({ length: n }, (_, k) => start * 100 + i + k); c.push([p, p], n, 100, start + i / 100); }
    c.finish();
    return got;
  };
  const got = collect([span('a', 1, 2), span('b', 1.5, 3), span('end', 9.5, 12), span('out', 20, 21)], 1000, 7);
  check('かけらの切れ目に関係なく、行の範囲だけを集める（重なる行も）', JSON.stringify([got.get('a'), got.get('b')]) === '[[100,100],[150,150]]', JSON.stringify([...got]));
  check('素材の端にかかる行は、音のある所だけ', JSON.stringify(got.get('end')) === '[950,50]', JSON.stringify(got.get('end')));
  check('素材の外の行は null（黙って抜けない）', got.has('out') && got.get('out') === null);
}

// ---- テロップを消さずに足す・まとめて見た目を変える ----
{
  const F = await import('../src/model/factory.ts');
  const { addTextClip, applyTextLook, CLEAR_LOOK } = await import('../src/model/textBulk.ts');
  const base = F.createSequence();
  const t1 = base.tracks.find((t) => t.kind === 'text');
  const a = F.textClip(t1.id, 1, 3, { content: 'A', color: '#111111', speaker: '1' });
  const seq = { ...base, clips: [a] };
  const same = (s, clip) => JSON.stringify(s.clips.find((c) => c.id === clip.id)) === JSON.stringify(clip);

  const over = F.textClip(t1.id, 2, 3, { content: 'B' });
  const one = addTextClip(seq, over);
  check('重なる所へテロップを足しても、前のテロップは 1 コマも減らない', same(one, a) && one.clips.length === 2);
  const t2 = one.clips.find((c) => c.id === over.id).trackId;
  check('埋まっていたら、段を足してそこへ置く', t2 !== t1.id && one.tracks.filter((t) => t.kind === 'text').length === 2 && one.tracks.some((t) => t.id === t2));
  const free = addTextClip(seq, F.textClip(t1.id, 4, 3, { content: 'C' }));
  check('空いていれば、今までどおり 1 つ目の段（ぴったり隣り合うのは重なりではない）', free.clips[1].trackId === t1.id && free.tracks.length === base.tracks.length);
  const again = addTextClip(one, F.textClip(t1.id, 10, 3, { content: 'D' }));
  check('足した段があっても、空いている前の段から使う', again.clips[2].trackId === t1.id);
  const locked = addTextClip({ ...base, tracks: base.tracks.map((t) => (t.id === t1.id ? { ...t, locked: true } : t)) }, over);
  check('鍵の付いた段には置かない', locked.clips[0].trackId !== t1.id);

  const b = F.textClip(t1.id, 5, 2, { content: 'B', color: '#222222', fontSize: 50, speaker: '2', role: 'design' });
  const c = F.textClip(t1.id, 8, 2, { content: 'C', color: '#333333' });
  const three = { ...base, clips: [a, b, c] };
  const color = applyTextLook(three, [a.id, b.id], { color: '#ff0000' });
  check('変えた項目だけが、選んだ全部に当たる', color.clips[0].text.color === '#ff0000' && color.clips[1].text.color === '#ff0000' && color.clips[1].text.fontSize === 50);
  check('選んでいない行は変わらない', color.clips[2] === c);
  const style = applyTextLook(three, [a.id, b.id], { ...c.text });
  check('スタイルを当てても、文字・種類・話す人は行ごとに残る', style.clips[1].text.content === 'B' && style.clips[1].text.role === 'design' && style.clips[1].text.speaker === '2' && style.clips[1].text.color === '#333333' && style.clips[1].text.fontSize === c.text.fontSize);
  const gold = { ...base, clips: [{ ...a, text: { ...a.text, color2: '#ffaa00', shadowColor: '#000000' } }] };
  const plain = applyTextLook(gold, [a.id], { ...CLEAR_LOOK, ...c.text }).clips[0].text;
  check('スタイルを当て替えると、前のグラデーションや影の色が残らない', plain.color2 === undefined && plain.shadowColor === undefined && plain.color === '#333333');
  const moved = applyTextLook(three, [a.id, b.id], {}, { x: 0, y: 0.28 });
  check('位置もまとめてそろえられる（見た目はそのまま）', moved.clips[0].y === 0.28 && moved.clips[1].y === 0.28 && moved.clips[1].text.color === '#222222');
}

{
  // プロジェクトの棚
  const P = await import('../src/model/projectShelf.ts');
  const F = await import('../src/model/factory.ts');
  const p = { ...F.createProject('あ'), id: 'p1' };
  const v = p.sequence.tracks.find((t) => t.kind === 'video').id;
  p.sequence = { ...p.sequence, clips: [{ ...F.baseClip('video', v), id: 'b', mediaId: 'M2', start: 4, duration: 6 }, { ...F.baseClip('video', v), id: 'a', mediaId: 'M1', start: 0, duration: 4 }] };
  const m = P.metaOf(p, 1000);
  check('棚の情報: 長さ・本数・頭の動画', m.seconds === 10 && m.clips === 2 && m.coverMedia === 'M1' && m.createdAt === 1000, JSON.stringify(m));
  check('棚の情報: 作った日時は引き継ぐ', P.metaOf(p, 5000, m).createdAt === 1000 && P.metaOf(p, 5000, m).updatedAt === 5000);
  check('新しいものが先', P.sortShelf([{ updatedAt: 1 }, { updatedAt: 3 }, { updatedAt: 2 }]).map((x) => x.updatedAt).join() === '3,2,1');
  check('名前がぶつからない', P.freeName('動画', ['動画', '動画 2']) === '動画 3' && P.freeName(' ', []) === 'ショート動画');
  const now = new Date(2026, 11, 29, 12, 0).getTime();
  check('いつ触ったか', [P.whenLabel(now - 1000, now), P.whenLabel(now - 5 * 60000, now), P.whenLabel(now - 3 * 3600000, now), P.whenLabel(new Date(2026, 11, 1, 9, 5).getTime(), now), P.whenLabel(new Date(2025, 0, 2, 9, 5).getTime(), now)].join('|') === 'さっき|5 分前|3 時間前|12/1 09:05|2025/1/2 09:05');
}

{
  // 切り抜きを自動編集
  const C = await import('../src/model/clipMaker.ts');
  const A = await import('../src/model/clipAdvice.ts');
  const F = await import('../src/model/factory.ts');
  const { TEXT_PRESETS } = await import('../src/presets.ts');
  const style = (k) => TEXT_PRESETS.find((p) => p.key === k).text;
  const styles = { title: style('title'), card: style('card'), members: { a: style('member-maryo'), b: style('member-saku') }, plain: style('member-rumi') };
  const near = (a, b, e = 0.011) => Math.abs(a - b) < e;
  const L = (id, start, end, text, speaker = 'a', more = {}) => ({ id, start, end, text, speaker, use: true, punch: null, ...more });

  const rows = [L('1', 100, 102, 'あ'), L('2', 103, 105, 'い', 'a', { use: false }), L('3', 106, 108, 'う', 'a', { use: false }), L('4', 110, 112, 'え')];
  const k1 = C.keepForLines({ start: 98, end: 114 }, null, rows);
  check('外した行は、間ごと映像から抜く（使う行の前後には余白）', k1.length === 2 && near(k1[0].start, 98) && near(k1[0].end, 102.25) && near(k1[1].start, 109.75) && near(k1[1].end, 114), JSON.stringify(k1));
  const k2 = C.keepForLines({ start: 98, end: 114 }, [{ start: 99, end: 104 }, { start: 105, end: 113 }], rows);
  check('詰めた間と、外した行の両方が抜ける', JSON.stringify(k2.map((r) => [r.start, r.end])) === '[[99,102.25],[109.75,113]]', JSON.stringify(k2));
  check('全部外すと、何も残らない', C.keepForLines({ start: 98, end: 114 }, null, rows.map((r) => ({ ...r, use: false }))).length === 0);
  check('ピークは -6dB まで。小さい録画は 200% で止める', near(C.volumeUnderPeak(2, 0), 0.5) && C.volumeUnderPeak(1.2, -20) === 1.2 && C.volumeUnderPeak(9, -60) === 2);

  const recipe = {
    media: { id: 'REC', width: 1920, height: 1080, hasAudio: true },
    keep: [{ start: 100, end: 110 }, { start: 115, end: 125 }, { start: 300, end: 310 }],
    lines: [L('1', 101, 103, 'ひとつめ'), L('2', 104, 106, 'だれ', null), L('3', 116, 118, 'いまのなに', 'b', { punch: 'scene' }), L('4', 301, 309, 'これはとても長いセリフなので、話す速さに合わせて、短く分けて順番に出します'), L('5', 302, 304, 'かぶせた声', 'b')],
    title: '一行め\n二行めのツッコミ', comment: 'hello', outro: '来てね', volume: 0.5,
    bands: { middle: { sx: 0.23, sy: 0.03, sw: 0.54, sh: 0.85 }, bottom: { sx: 0.78, sy: 0.6, sw: 0.22, sh: 0.21 } },
  };
  const made = C.buildClip(F.createSequence(), recipe, styles);
  const cl = made.sequence.clips; const track = (n) => made.sequence.tracks.find((t) => t.name === n)?.id;
  check('長さ = コメントの 3.5 秒 + 残した所', near(made.seconds, 33.5), String(made.seconds));
  const vids = cl.filter((c) => c.kind === 'video'); const sound = cl.filter((c) => c.kind === 'audio');
  check('3 か所 × 上・中・下 + 見せ場 1 枚', vids.length === 10, String(vids.length));
  check('音は、つないだ 1 本ずつだけが鳴る', sound.length === 3 && vids.every((c) => c.muted) && sound.every((c) => c.volume === 0.5), JSON.stringify([sound.length, vids.filter((c) => !c.muted).length]));
  check('冒頭は、本編の直前の映像から', near(Math.min(...sound.map((c) => c.sourceIn)), 96.5));
  const zooms = vids.filter((c) => c.effects.some((e) => e.type === 'zoom'));
  check('1 分以上飛ぶ所だけ、頭に軽いズーム（ゲームの段だけ）', zooms.length === 1 && near(zooms[0].start, 23.5), JSON.stringify(zooms.map((c) => c.start)));
  const caps = cl.filter((c) => c.trackId === track('字幕')).sort((a, b) => a.start - b.start);
  check('字幕の時刻が、並べ直したあとの秒になっている', near(caps[0].start, 4.5) && caps[0].text.content === 'ひとつめ', String(caps[0]?.start));
  check('人の色が付く。分からない人はグレー', caps[0].text.color === '#9900ff' && caps[1].text.color === C.UNKNOWN_COLOR);
  check('分からない行には、確かめての印', made.unknown === 1 && made.sequence.markers.length === 1 && made.sequence.markers[0].kind === 'check' && near(made.sequence.markers[0].time, caps[1].start));
  const long = caps.filter((c) => c.start >= 24); check('長いセリフは、縮めずに分けて順に出す', long.length >= 2 && long.every((c, i) => i === 0 || c.start >= long[i - 1].start + long[i - 1].duration - 0.011) && long.map((c) => c.text.content).join('').replace(/[\n、。]/g, '') === recipe.lines[3].text.replace(/[、。]/g, ''), JSON.stringify(long.map((c) => c.text.content)));
  const over = cl.filter((c) => c.trackId === track('重なった声')); check('重なった別の人の声は、上に出す', over.length === 1 && over[0].text.content === 'かぶせた声' && over[0].y < 0 && caps[0].y > 0);
  const shot = vids.find((c) => c.crop.dh === 1 && c.crop.dw === 1 && c.trackId === track('見せ場'));
  check('見せ場は、顔の枠の中から縦長に切った全画面', shot && shot.crop.sx >= 0.78 && shot.crop.sx + shot.crop.sw <= 1.0001 && near((shot.crop.sw * 1920) / (shot.crop.sh * 1080), 9 / 16, 0.01) && near(shot.start, 14.5) && near(shot.sourceIn, 116), JSON.stringify(shot?.crop));
  const titles = cl.filter((c) => c.trackId === track('見出し')); check('見出しは全体に出て、見せ場の間だけ隠れる', titles.length === 2 && titles[0].start === 0 && near(titles[1].start + titles[1].duration, 33.5) && near(titles[0].duration, 14.5));
  const extra = cl.filter((c) => c.trackId === track('札と締め')).sort((a, b) => a.start - b.start); check('札は頭の 3.5 秒、締めは終わりの 5 秒', extra.length === 2 && extra[0].text.frame && near(extra[0].duration, 3.5) && near(extra[1].start, 28.5));
  check('終わりにかかるものは、映像も音も文字も消えていく', cl.filter((c) => c.start + c.duration > 33.48).every((c) => c.fadeOut > 0) && cl.filter((c) => c.start + c.duration < 33).every((c) => !c.fadeOut));
  check('同じ段で、クリップが重ならない', made.sequence.tracks.every((t) => { const r = cl.filter((c) => c.trackId === t.id).sort((a, b) => a.start - b.start); return r.every((c, i) => i === 0 || c.start >= r[i - 1].start + r[i - 1].duration - 0.011); }));
  const plain = C.buildClip(F.createSequence(), { ...recipe, comment: '', outro: '', title: '', lines: [L('1', 101, 103, 'ひとり', null)] }, { ...styles, members: {} });
  check('人を分けないときは、グレーにも印にもしない', plain.unknown === 0 && plain.sequence.markers.length === 0 && plain.sequence.clips.find((c) => c.kind === 'text').text.color === '#ffffff' && near(plain.seconds, 30));
{
    const cut = (t) => C.captionLines(t).replace(/\n/g, '|');
    const got = ['あの宝箱、開けてもいいですか', '逃げて', 'だから言ったじゃん、逃げて逃げて', 'あ、開けちゃいました', '光ってる時がいちばん危ないんだって', '自動翻訳できるぐらいには'].map(cut);
    check('字幕は、意味の切れ目で 2 行に分ける', got[0] === 'あの宝箱、|開けてもいいですか' && got[1] === '逃げて' && got[2] === 'だから言ったじゃん、|逃げて逃げて' && ['光ってる時が|いちばん危ないんだって', '光ってる時がいちばん|危ないんだって'].includes(got[4]), JSON.stringify(got));
    check('良い切れ目が無ければ、言葉の途中で切らない', !/\|[んた]/.test(got[3]) && !/ぐ\|ら/.test(got[5]), JSON.stringify(got));
    check('手で入れた改行は、そのまま', cut('ほら\n見てよこれすごいでしょう') === 'ほら|見てよこれすごいでしょう');
  }
  {
    const talk = '今日はみんなで新しいゲームを遊びます。まずは洞窟に入って、宝箱を探しましょう。危ないので、気をつけてください。';
    const rows = C.splitSentences({ start: 0, end: 10, text: talk });
    check('続けて話した行は、文の終わりで分ける（時間は言葉の長さで）', rows.length === 3 && rows[0].start === 0 && rows[2].end === 10 && rows.every((r, i) => i === 0 || r.start === rows[i - 1].end) && rows.map((r) => r.text).join('') === talk, JSON.stringify(rows));
    check('短い相づちだけの行は作らない', C.splitSentences({ start: 0, end: 3, text: 'え？なんで開けたの？' }).length === 1);
    const chunks = rows.flatMap((r) => C.captionChunks(r.text));
    check('長い字幕は、言葉の途中で切らずに分ける', chunks.join('') === talk && !chunks.some((c) => /探$|^し|^んな/.test(c)) && chunks.every((c) => [...c].length <= 20 && [...c].length >= 4), JSON.stringify(chunks));
  }
  let threw = false; try { C.buildClip(F.createSequence(), { ...recipe, keep: [] }, styles); } catch { threw = true; } check('使う所が無ければ、組まない', threw);

  check('見出しの気になる所', C.titleIssues('神回\nこれは十三文字をこえている長い行', []).length === 2 && C.titleIssues('仲間に足を見られて\nいまのなにこれ', [L('x', 0, 1, 'いまのなにこれ？')]).join() === '字幕で出るセリフと同じ' && C.titleIssues('僕どんな格好してんの？', []).length === 0, JSON.stringify([C.titleIssues('神回\nこれは十三文字をこえている長い行', [])]));

  const adv = A.parseAdvice(JSON.stringify({ scenes: [{ from: 3, to: 2, why: '' }, { from: 0, to: 0, why: '' }, { from: 2, to: 99, why: '' }], titles: [{ type: '具体型', line1: 'あ', line2: 'い', reason: '' }], best: 7, punch: [1, 1, 50, 0] }), 5);
  check('AI の返事: 逆さま・はみ出し・重なりを直す', JSON.stringify(adv.scenes.map((s) => [s.from, s.to])) === '[[0,0],[2,4]]' && adv.best === 0 && adv.punch.join() === '1,0', JSON.stringify(adv));
  check('AI の返事どおりに、使う行が決まる', A.applyAdvice(recipe.lines, adv).map((l) => (l.use ? 1 : 0)).join('') === '10111');
  let bad = false; try { A.parseAdvice('えーと', 5); } catch { bad = true; } check('AI の返事が読めなければ、そう言う', bad);
  check('AI に渡すのは、番号・時刻・名前・言葉だけ', A.adviceContent(recipe.lines.slice(0, 2), () => 'まりょ') === '0 [1:41-1:43] まりょ: ひとつめ\n1 [1:44-1:46] だれ');
}

{
  // 詰めて削除: 時間ごと、重なっている同じ録画・音・字幕から抜く
  const D = await import('../src/model/rippleDelete.ts');
  const C = await import('../src/model/clipMaker.ts');
  const F = await import('../src/model/factory.ts');
  const O = await import('../src/model/ops.ts');
  const { reconcileLinks } = await import('../src/model/links.ts');
  const { TEXT_PRESETS } = await import('../src/presets.ts');
  const st = (k) => TEXT_PRESETS.find((p) => p.key === k).text;
  const L = (id, start, end, text) => ({ id, start, end, text, speaker: 'a', use: true, punch: null });
  const three = C.buildClip(F.createSequence(), { media: { id: 'REC', width: 1920, height: 1080, hasAudio: true }, keep: [{ start: 0, end: 4 }, { start: 5, end: 9 }, { start: 10, end: 14 }], lines: [L('1', 1, 2, 'あ'), L('2', 6, 7, 'い'), L('3', 11, 12, 'う')], title: '題', comment: '', outro: '', bands: {}, volume: 1 }, { title: st('title'), card: st('card'), members: { a: st('member-rumi') }, plain: st('member-rumi') }).sequence;
  const T = (s, name) => s.tracks.find((t) => t.name === name).id;
  const show = (s, name) => s.clips.filter((c) => c.trackId === T(s, name)).sort((a, b) => a.start - b.start).map((c) => `${+c.start.toFixed(2)}-${+(c.start + c.duration).toFixed(2)}${c.text ? c.text.content : '@' + +c.sourceIn.toFixed(2)}`).join(' ');
  const go = (s, ids, mode) => reconcileLinks(s, D.deleteClips(s, ids, mode));
  const at = (s, name, t) => s.clips.find((c) => c.trackId === T(s, name) && c.start <= t && c.start + c.duration > t).id;
  const whole = (s) => ['V1', 'V2', 'V3', 'A1'].every((n) => show(s, n) === '0-4@0 4-8@10') && show(s, '字幕') === '1-2あ 5-6う' && show(s, '見出し') === '0-8題';
  for (const lane of ['V1', 'V2', 'V3', 'A1']) { const r = go(three, [at(three, lane, 5)], 'ripple'); check(`3 段の ${lane} を詰めて削除すると、3 段・音・字幕・見出しがそろって詰まる`, whole(r), ['V1', 'V2', 'V3', 'A1', '字幕', '見出し'].map((n) => show(r, n)).join(' | ')); }
  check('かんたん表示の「削除」でも同じ', whole(go(three, [at(three, 'V2', 5)], 'easy')));
  check('字幕を詰めて削除すると、その言葉の所が映像ごと切れる', (() => { const r = go(three, [at(three, '字幕', 5.5)], 'ripple'); return ['V1', 'V2', 'V3', 'A1'].every((n) => show(r, n) === '0-4@0 4-5@5 5-7@7 7-11@10') && show(r, '字幕') === '1-2あ 8-9う'; })(), show(go(three, [at(three, '字幕', 5.5)], 'ripple'), 'V2'));
  check('かんたん表示で字幕を消しても、ほかの字幕と映像は動かない', (() => { const r = go(three, [at(three, '字幕', 5.5)], 'easy'); return show(r, '字幕') === '1-2あ 9-10う' && show(r, 'V2') === show(three, 'V2'); })());
  check('見出しを詰めて削除しても、映像は消えない', show(go(three, [at(three, '見出し', 1)], 'ripple'), 'V2') === show(three, 'V2'));
  check('ただの「削除」は、選んだ段だけ・穴を残す', (() => { const r = go(three, [at(three, 'V3', 5)], 'keep'); return show(r, 'V3') === '0-4@0 8-12@10' && show(r, 'V2') === show(three, 'V2'); })());
  // 1 段だけ割って消しても、割っていない段も同じ所で切れる
  const once = reconcileLinks(three, O.splitAt(three, 5, [at(three, 'V2', 5)]));
  const linked = reconcileLinks(once, O.splitAt(once, 6, [at(once, 'V2', 6)]));
  const part = go(linked, [at(linked, 'V2', 5.5)], 'ripple');
  check('1 段だけ分割して消しても、全部の段が同じ所で切れる', ['V1', 'V3'].every((n) => show(part, n) === '0-4@0 4-5@5 5-7@7 7-11@10') && show(part, 'V2') === show(part, 'A1') && show(part, 'V2') === show(part, 'V1'), ['V1', 'V2', 'A1'].map((n) => show(part, n)).join(' | '));
  {
    // 見出しと字幕を一緒に選んで詰める（使う人の画面で、見出しのあった所に穴が残った形）
    const s0 = F.createSequence(); const pick = (k) => s0.tracks.filter((t) => t.kind === k); const head = F.createTrack('text', '見出し'); s0.tracks.push(head);
    const text = (id, track, start, duration, role) => ({ ...F.textClip(track, start, duration, { content: '', role }), id });
    const shot = (i, start, duration, sourceIn) => [{ ...F.baseClip('video', pick('video')[0].id), id: 'v' + i, mediaId: 'M', start, duration, sourceIn, linkId: 'k' + i, muted: true }, { ...F.baseClip('audio', pick('audio')[0].id), id: 'n' + i, mediaId: 'M', start, duration, sourceIn, linkId: 'k' + i }];
    const q = { ...s0, clips: [...shot(1, 0, 8.5, 0), ...shot(2, 8.5, 8.7, 20), ...shot(3, 17.2, 8, 60), text('h1', head.id, 0, 8.5, 'design'), text('h2', head.id, 8.5, 8.7, 'design'), text('h3', head.id, 17.2, 8, 'design'), text('c2', pick('text')[0].id, 16, 1.1, 'caption'), text('c3', pick('text')[0].id, 17.65, 0.85, 'caption')] };
    const good = (r) => show(r, '見出し') === '0-8.5 8.5-16.5' && show(r, 'V1') === '0-8.5@0 8.5-16.5@60' && show(r, 'A1') === show(r, 'V1') && show(r, 'T1') === '8.95-9.8';
    const r = go(q, ['h2', 'c2'], 'ripple'); check('見出しと字幕を選んで詰めると、穴を残さず全部の段が詰まる', good(r), ['見出し', 'V1', 'A1', 'T1'].map((n) => show(r, n)).join(' | '));
    check('見出しだけを選んでも同じ（中の字幕も一緒に消える）', good(go(q, ['h2'], 'ripple')));
    check('見出しと映像を一緒に選んでも同じ', good(go(q, ['h2', 'v2', 'c2'], 'ripple')));
    const far = go(q, ['h1', 'c3'], 'ripple'); check('離れた 2 つを選ぶと、両方の時間が詰まる', show(far, '見出し') === '0-8.7 8.7-15.85' && show(far, 'V1') === '0-8.7@20 8.7-9.15@60 9.15-15.85@61.3', [show(far, '見出し'), show(far, 'V1')].join(' | '));
  }
  // 差し込みと BGM
  const base = F.createSequence(); const [a1, a2] = base.tracks.filter((t) => t.kind === 'video'); const [s1, s2] = base.tracks.filter((t) => t.kind === 'audio');
  const mk = (id, track, kind, media, start, duration, more = {}) => ({ ...F.baseClip(kind, track.id), id, mediaId: media, start, duration, ...more });
  const mixed = { ...base, clips: [mk('m1', a1, 'video', 'M', 0, 5, { linkId: 'l1', muted: true }), mk('n1', s1, 'audio', 'M', 0, 5, { linkId: 'l1' }), mk('m2', a1, 'video', 'M', 5, 5, { linkId: 'l2', muted: true, sourceIn: 20 }), mk('n2', s1, 'audio', 'M', 5, 5, { linkId: 'l2', sourceIn: 20 }), mk('ov', a2, 'video', 'X', 1, 2), mk('bgm', s2, 'audio', 'B', 0, 30)] };
  const r1 = go(mixed, ['ov'], 'ripple'); check('本編の上の差し込みを消しても、本編は切れない', show(r1, a1.name) === '0-5@0 5-10@20' && !r1.clips.some((c) => c.id === 'ov'));
  const r2 = go(mixed, ['m2'], 'ripple'); check('BGM は動かさない', show(r2, s2.name) === '0-30@0' && show(r2, a1.name) === '0-5@0');
  const lock = { ...three, tracks: three.tracks.map((t) => (t.name === '見出し' ? { ...t, locked: true } : t)) };
  check('ロックした段は動かさない', show(go(lock, [at(lock, 'V2', 5)], 'ripple'), '見出し') === '0-12題');
  const marked = { ...three, markers: [{ id: 'a', time: 2, label: '' }, { id: 'b', time: 5, label: '' }, { id: 'c', time: 9, label: '' }] };
  check('印も一緒に詰まる（消した所の印は消える）', go(marked, [at(marked, 'V2', 5)], 'ripple').markers.map((m) => m.id + m.time).join() === 'a2,c5');
}

{
  // 音を混ぜる区間: 離れた場面のあいだは読まない
  const { sourceRuns } = await import('../src/model/audioRuns.ts');
  const r = sourceRuns([{ from: 3600, to: 3606 }, { from: 5, to: 11 }, { from: 12, to: 14 }, { from: 7, to: 9 }, { from: 3608, to: 3610 }]);
  check('近い所は続けて、離れた場面は分けて読む', JSON.stringify(r) === JSON.stringify({ runs: [{ from: 5, to: 14 }, { from: 3600, to: 3610 }], index: [1, 0, 0, 0, 1] }), JSON.stringify(r));
  check('使う所が無ければ、読まない', sourceRuns([]).runs.length === 0);

  // 確かめリストの音: 少しずつ渡しても、丸ごと渡したときと同じ
  const K = await import('../src/model/checks.ts');
  const sr = 48000; const n = sr * 9 + 1234;
  const make = (seed) => Float32Array.from({ length: n }, (_, i) => { const t = i / sr; if (t > 3.2 && t < 5.9) return 0; const v = 0.02 * Math.sin(i * 0.05 + seed); return (t > 7 && t < 7.001) || (t > 8.4 && t < 8.402) ? 1 : v; });
  const ch = [make(0), make(1)];
  const whole = K.audioChecks(ch, sr);
  for (const step of [617, 48000, 100000]) {
    const c = K.createAudioChecker(sr);
    for (let at = 0; at < n; at += step) { const len = Math.min(step, n - at); c.push(ch.map((x) => x.subarray(at, at + len)), len); }
    check(`確かめリストの音は、${step} 標本ずつ渡しても同じ`, JSON.stringify(c.finish()) === JSON.stringify(whole), JSON.stringify(whole.map((x) => [x.kind, x.time])));
  }
  check('無音・静かな頭・音割れが見つかっている', whole.map((x) => x.kind).join() === 'quietStart,silence,clipping,clipping', whole.map((x) => x.kind).join());
}

{
  // 動画と BGM を一緒に選んだとき
  const { placeAssets } = await import('../src/model/placeAssets.ts');
  const F = await import('../src/model/factory.ts');
  const V = (id, duration) => ({ id, kind: 'video', duration });
  const A = (id, duration) => ({ id, kind: 'audio', duration });
  const show = (s) => s.clips.map((c) => `${c.kind}:${c.mediaId}@${c.start}+${c.duration}${c.linkId ? 'つ' : ''}`).sort().join(' ');
  const one = placeAssets(F.createSequence(), [A('曲', 40), V('録画', 120)], () => true);
  check('BGM を一緒に選んでも、動画の頭が削れない', show(one) === ['audio:曲@0+40', 'audio:録画@0+120つ', 'video:録画@0+120つ'].sort().join(' '), show(one));
  check('BGM は、動画の音と別の段', one.clips.find((c) => c.mediaId === '曲').trackId !== one.clips.find((c) => c.kind === 'audio' && c.linkId).trackId);
  const two = placeAssets(F.createSequence(), [V('あ', 5), V('い', 7), A('曲1', 3), A('曲2', 4)], () => true);
  check('何本でも、種類ごとに頭から並ぶ', show(two) === ['audio:曲1@0+3', 'audio:曲2@3+4', 'audio:あ@0+5つ', 'audio:い@5+7つ', 'video:あ@0+5つ', 'video:い@5+7つ'].sort().join(' '), show(two));
  check('音だけを選んだときも並ぶ', show(placeAssets(F.createSequence(), [A('曲', 9)], () => true)) === 'audio:曲@0+9');
}

{
  // タイムラインに置くクリップ（見えている所のまわりだけ）
  const W = await import('../src/model/laneWindow.ts');
  const { previousAdjacent } = await import('../src/model/ops.ts');
  const C = (id, trackId, start, duration) => ({ id, trackId, start, duration });
  const clips = [C('c', 'a', 20, 10), C('a', 'a', 0, 10), C('x', 'b', 0, 99), C('b', 'a', 10.01, 9), C('長い', 'a', 40, 500)];
  const list = W.laneClips(clips, 'a');
  check('段のクリップが時刻の順に並ぶ', list.map((x) => x.clip.id).join() === 'a,b,c,長い');
  check('くっついているかの見方は、前と同じ', list.every((x) => x.joined === (previousAdjacent({ clips }, x.clip) !== null)), JSON.stringify(list.map((x) => x.joined)));
  const see = (left, width, pps, keep = () => false) => W.inWindow(list, pps, W.laneWindow(left, width), keep).map((x) => x.clip.id).join();
  check('見えている所と、左右 1 画面ぶんを置く', see(0, 100, 10) === 'a,b' && see(250, 100, 10) === 'b,c,長い', `${see(0, 100, 10)} / ${see(250, 100, 10)}`);
  check('長いクリップは、どこを見ていても置く', see(4000, 100, 10) === '長い');
  check('掴んでいるクリップは、外へ出ても残す', see(4000, 100, 10, (id) => id === 'a') === 'a,長い');
  // どこへ送っても、見えている所に抜けが無い（描き直しを待つ間も）
  let hole = null; const many = W.laneClips(Array.from({ length: 400 }, (_, i) => C('k' + i, 'a', i * 2.6, 2.6)), 'a'); let view = { left: 0, width: 900 };
  for (let left = 0; left < 60000; left += 37) { if (W.needsNewView(view, left, 900)) view = { left, width: 900 }; const on = new Set(W.inWindow(many, 60, W.laneWindow(view.left, view.width), () => false).map((x) => x.clip.id)); for (const { clip } of many) if (clip.start * 60 < left + 900 && (clip.start + clip.duration) * 60 > left && !on.has(clip.id)) hole ??= `${left} ${clip.id}`; }
  check('少しずつ送っても、見えている所に抜けが無い', hole === null, String(hole));
  check('少し送っただけでは、決め直さない', !W.needsNewView({ left: 0, width: 900 }, 200, 900) && W.needsNewView({ left: 0, width: 900 }, 320, 900));
}

{
  // 端まで持っていったら送る
  const { edgeSpeed, EDGE_PX } = await import('../src/model/edgeScroll.ts');
  check('真ん中では送らない', edgeSpeed(500, 1000) === 0 && edgeSpeed(EDGE_PX + 1, 1000) === 0);
  check('右の端で右へ、左の端で左へ', edgeSpeed(995, 1000) > 0 && edgeSpeed(5, 1000) < 0 && edgeSpeed(995, 1000) === -edgeSpeed(5, 1000));
  check('端に近いほど・外へ出るほど速く、上限がある', edgeSpeed(960, 1000) < edgeSpeed(999, 1000) && edgeSpeed(999, 1000) < edgeSpeed(1080, 1000) && edgeSpeed(5000, 1000) === 1500);
  check('狭い画面でも、真ん中は送らない', edgeSpeed(50, 100) === 0);
}

{
  // エフェクトタブのトランジション
  const T = await import('../src/model/transitions.ts');
  const c = (id, trackId, start, duration, kind = 'video') => ({ id, trackId, start, duration, kind, transitionIn: { type: 'none', duration: 0.5 } });
  const q = { tracks: [{ id: 'V1', kind: 'video' }, { id: 'V2', kind: 'video' }, { id: 'L', kind: 'video', locked: true }, { id: 'T', kind: 'text' }, { id: 'A', kind: 'audio' }], clips: [c('a', 'V1', 0, 5), c('b', 'V1', 5, 5), c('d', 'V1', 10, 0.3), c('far', 'V1', 20, 5), c('b2', 'V2', 5, 5), c('a2', 'V2', 0, 5), c('l1', 'L', 0, 5), c('l2', 'L', 5, 5), c('t1', 'T', 0, 5, 'text'), c('t2', 'T', 5, 5, 'text'), c('s1', 'A', 0, 5, 'audio'), c('s2', 'A', 5, 5, 'audio')] };
  const seams = T.seamsOf(q); const at = (sel, time) => T.targetSeams(seams, q.clips, sel, time).map((s) => s.clipId).join();
  check('継ぎ目は映像のくっついた所だけ（ロック・文字・音・隙間は含めない）', seams.map((s) => s.clipId).join() === 'b,d,b2', seams.map((s) => s.clipId).join());
  check('選んでいなければ再生位置に近い継ぎ目。同じ時刻の段は一緒に', at([], 4) === 'b,b2' && at([], 99) === 'd', `${at([], 4)} / ${at([], 99)}`);
  check('選んだ映像の頭。いくつでも。頭に無ければ終わり', at(['d'], 0) === 'd' && at(['b', 'd'], 0) === 'b,d' && at(['a'], 99) === 'b');
  check('継ぎ目の無い映像を選んでいたら、よそには付けない', at(['far'], 4) === '');
  check('文字や音だけを選んでいたら、再生位置で決める', at(['t2', 's2'], 4) === 'b,b2');
  check('ドラッグは、近い継ぎ目だけ・その段だけ', T.seamNear(seams, 'V1', 5.4, 1)?.clipId === 'b' && T.seamNear(seams, 'V2', 5.4, 1)?.clipId === 'b2' && T.seamNear(seams, 'V1', 7.5, 1) === null && T.seamNear(seams, 'L', 5, 1) === null);
  const r = T.setTransition(q, ['b', 'd'], { type: 'wipe' }).clips; const tr = (id) => r.find((x) => x.id === id).transitionIn;
  check('まとめて付く。短いクリップでは長さを収める', tr('b').type === 'wipe' && tr('b').duration === 0.5 && tr('d').duration === 0.3 && tr('b2').type === 'none');
}

{
  // 自分で作る動き（素材加工）
  const M = await import('../src/model/textMotion.ts'); const { textAnimation, settledTime } = await import('../src/engine/renderer.ts'); const { DEFAULT_TEXT: DT } = await import('../src/model/factory.ts'); const B = await import('../src/model/textBulk.ts');
  const poses = (m) => Array.from({ length: 101 }, (_, i) => M.motionPose(m, i / 100)); const puku = M.MOTION_STARTS.find((s) => s.key === 'puku').motion;
  check('どの土台も、はじめの姿から始まり、ちょうどふつうの姿で終わる', M.MOTION_STARTS.every(({ motion: m }) => { const p = poses(m); const z = p[100]; return Math.abs(p[0].x - m.x) < 1e-9 && Math.abs(p[0].rotate - m.rotate) < 1e-9 && z.scale === 1 && z.x === 0 && z.y === 0 && z.rotate === 0 && z.alpha === 1; }));
  check('途中で飛ばない（1% 進む間の変化が小さい）', M.MOTION_STARTS.every(({ motion: m }) => { const p = poses(m); return p.every((q, i) => i === 0 || (Math.abs(q.scale - p[i - 1].scale) < 0.12 && Math.abs(q.y - p[i - 1].y) < 30)); }));
  const top = Math.max(...poses(puku).map((p) => p.scale)); const low = Math.min(...poses(puku).slice(60).map((p) => p.scale)); check('ふくらみ 20% なら 120% まで。揺り戻しで 1 を少し下回る', Math.abs(top - 1.2) < 0.005 && low < 0.97 && low > 0.88, `${top} ${low}`);
  check('大きい所から縮む動きは、小さくなる側へ行き過ぎる', Math.min(...poses(M.MOTION_STARTS.find((s) => s.key === 'don').motion).map((p) => p.scale)) < 0.92);
  check('動いて出るだけの動きは、大きさが変わらない', poses(M.MOTION_STARTS.find((s) => s.key === 'up').motion).every((p) => p.scale === 1));
  const t = M.motionTimes({ ...puku, each: 0.1 }, 0.4, 1, 30); check('短いテロップでは 1 文字ずつの遅れを詰めて、消える前に出きる', t.enter <= 1 - t.leave + 1e-9 && t.each < 0.1, JSON.stringify(t));
  check('空白と改行は数えず、結合した絵文字は 1 文字', M.glyphCount('あ い\nう👨‍👩‍👧') === 4, String(M.glyphCount('あ い\nう👨‍👩‍👧')));
  const text = { ...DT, content: 'あいう', animation: 'custom', animationDuration: 0.3, motion: { ...puku, each: 0.1, out: 'reverse' } }; const a = textAnimation(text, 0.15, 3);
  check('1 文字ずつ: 先の文字ほど進んでいて、まだの文字は見えない', a.glyph && a.glyph(0).scale > a.glyph(1).scale && a.glyph(2).alpha === 0 && textAnimation(text, 0.6, 3).glyph === null);
  check('逆の動きで消える', textAnimation(text, 2.99, 3).alpha < 0.3 && textAnimation({ ...text, motion: { ...text.motion, out: 'cut' } }, 2.999, 3).alpha === 1);
  const cap = settledTime({ duration: 3, fadeIn: 0, fadeOut: 0 }, text); check('止まったコマは、全部の文字が出きった所で見せる', cap >= 0.5 && textAnimation(text, cap + 1e-6, 3).scale === 1, String(cap));
  const seq = { clips: [{ id: 'x', text }] }; check('別のスタイルを丸ごと当てると、前の動きは残らない', B.applyTextLook(seq, ['x'], { ...B.CLEAR_LOOK, ...DT }).clips[0].text.motion === undefined);
  check('「ポップ」を直し始めると、ポップに近い形から', M.motionOf({ ...DT, animation: 'pop' }).motion.scale === 0.6 && M.motionOf(text).motion.each === 0.1 && M.motionOf({ ...DT, animation: 'slideRight' }).motion.x === -220);
  // 映像エフェクトの組み合わせ
  const E = await import('../src/model/effectSet.ts'); const set = E.EFFECT_STARTS[0].effects; const once = E.addEffectSet([{ id: '1', type: 'zoom', intensity: 1 }, { id: '2', type: 'sepia', intensity: 0.5 }], set); const twice = E.addEffectSet(once, set);
  check('組み合わせは同じ種類を置き換え、ほかは残す。2 回押しても重ならない', once.map((e) => e.type).join() === 'sepia,zoom,shake' && twice.length === 3 && new Set(twice.map((e) => e.id)).size === 3, once.map((e) => e.type).join());
  const sq = E.applyEffectSet({ clips: [{ id: 'v', kind: 'video', effects: [] }, { id: 't', kind: 'text', effects: [] }, { id: 'n', kind: 'nest', effects: [] }] }, ['v', 't', 'n'], set).clips; check('映像にだけ付く', sq.map((c) => c.effects.length).join() === '2,0,2' && E.partsOf(sq[0].effects).every((e) => !('id' in e)));
}

{
  // キーフレーム
  const K = await import('../src/model/keyframes.ts'); const F = await import('../src/model/factory.ts'); const O = await import('../src/model/ops.ts'); const ED = await import('../src/model/editOps.ts'); const N = await import('../src/model/nest.ts'); const RD = await import('../src/model/rippleDelete.ts'); const T = await import('../src/model/tempo.ts'); const L = await import('../src/model/links.ts'); const FX = await import('../src/model/effects.ts'); const ES = await import('../src/model/effectSet.ts'); const M = await import('../src/model/textMotion.ts');
  const near = (a, b, e = 1e-6) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < e); const G = 1 / 60;
  const ks = [{ t: 1, v: [0], ease: 'linear' }, { t: 2, v: [10], ease: 'hold' }, { t: 3, v: [20] }];
  check('キーの前は最初の値・間は割合・後は最後の値', near([0, 1.5, 2.9, 3, 9].map((t) => K.sampleKeys(ks, t)[0]), [0, 5, 10, 20, 20]));
  check('どの進み方も、両端はキーの値そのもので、途中は行き過ぎない', Object.keys(K.EASE_LABELS).every((ease) => { const q = [{ t: 0, v: [0], ease }, { t: 1, v: [1] }]; const all = Array.from({ length: 101 }, (_, i) => K.sampleKeys(q, i / 100)[0]); return all[0] === 0 && all[100] === 1 && all.every((v, i) => v >= 0 && v <= 1 && (i === 0 || v >= all[i - 1] - 1e-9)); }));
  const seq0 = F.createSequence(); const tr = (k) => seq0.tracks.find((t) => t.kind === k).id; const text = { ...F.textClip(tr('text'), 2, 4, { content: 'あ' }), id: 'x', x: 0.1, y: 0.2, scale: 0.5 };
  const put = (c, prop, t, v) => K.setValue(c, prop, t, v, G);
  check('キーが無ければ、値はもとの値へ入る', put(text, 'position', 1, [0.3, 0.3]).x === 0.3 && !put(text, 'position', 1, [0.3, 0.3]).keys);
  let c = K.toggleAll(text, 0.5, G); check('◆ 1 回で、位置・大きさ・回転・不透明度に打つ。見た目は変わらない', Object.keys(c.keys).join() === 'position,scale,rotate,opacity' && near(K.valueAt(c, 'position', 3), [0.1, 0.2]) && near(K.valueAt(c, 'scale', 0), [0.5]));
  c = put(put(put(c, 'position', 2.5, [-0.3, 0.4]), 'scale', 2.5, [1]), 'rotate', 1.5, [90]); check('打ったあとに変えた値は、その時刻のキーになる', near(K.valueAt(c, 'position', 2.5), [-0.3, 0.4]) && near(K.valueAt(c, 'position', 1.5), [-0.1, 0.3]) && near(K.valueAt(c, 'scale', 2.5), [1]) && K.keyTimes(c.keys).join() === '0.5,1.5,2.5', K.keyTimes(c.keys).join());
  check('まとめて位置を変えると、動きごと移る', near(K.valueAt({ ...c, x: c.x + 0.05 }, 'position', 2.5), [-0.25, 0.4]));
  check('同じ所（半コマ以内）に打っても増えない', put(c, 'position', 2.505, [0, 0]).keys.position.length === 2);
  check('不透明度 0 のテロップも、途中から見せられる', (() => { let o = K.toggleAll({ ...text, opacity: 0 }, 0, G); o = put(o, 'opacity', 1, [1]); return near(K.valueAt(o, 'opacity', 0), [0]) && near(K.valueAt(o, 'opacity', 1), [1]); })());
  check('最後のキーを外すと、見えていた姿のまま止まる', (() => { let q = K.toggleKey(text, 'rotate', 1, G); q = put(q, 'rotate', 1, [30]); q = K.toggleKey(q, 'rotate', 1, G); return !q.keys && q.rotate === 30; })());
  check('全部外すと、その時刻の姿で止まる', (() => { const q = K.clearKeys(c, 2.5); return !q.keys && near([q.x, q.y, q.scale, q.rotate], [-0.3, 0.4, 1, 90]); })());
  check('キーの時刻を動かす・区間の進み方を変える', K.keyTimes(K.moveKeys(c, 2.5, 3.2, G).keys).join() === '0.5,1.5,3.2' && K.easeOf(K.setEase(c, 1, 'hold', G).keys, 1, G) === 'hold' && near(K.valueAt(K.setEase(c, 1, 'hold', G), 'position', 2.4), [0.1, 0.2]) && K.easeOf(c.keys, 3, G) === null);
  check('縦横比の固定を外すと水平比率が持て、固定に戻すと消える', K.lockRatio(text, false).ratio === 1 && K.lockRatio(put(K.toggleAll(K.lockRatio(text, false), 0, G), 'ratio', 1, [2]), true).ratio === undefined && !K.lockRatio(put(K.toggleAll(K.lockRatio(text, false), 0, G), 'ratio', 1, [2]), true).keys.ratio);
  // 切る・割る・抜く: 残った所の、タイムラインの同じ時刻の姿は変わらない
  const fx = { id: 'f', type: 'zoom', intensity: 0.5, keys: [{ t: 0.5, v: [0] }, { t: 3, v: [1] }] }; const video = { ...F.baseClip('video', tr('video')), id: 'v', mediaId: 'm', start: 2, duration: 4, sourceIn: 5, effects: [fx] }; const seq = { ...seq0, clips: [c, video] };
  const look = (k, time) => k.kind === 'text' ? [...K.valueAt(k, 'position', time - k.start), ...K.valueAt(k, 'rotate', time - k.start)] : [FX.effectIntensity(k.effects[0], time - k.start, k.duration)];
  const same = (after, from, to, shift = 0) => ['text', 'video'].every((kind) => { const was = kind === 'text' ? c : video; for (let t = from; t < to; t += 0.05) { const k = after.clips.find((q) => q.kind === kind && t + shift >= q.start && t + shift < q.start + q.duration); if (!k || !near(look(k, t + shift), look(was, t), 1e-6)) return false; } return true; });
  check('分割しても、同じ時刻の姿は変わらない（2 回割っても）', same(O.splitAt(O.splitAt(seq, 3.3), 4.1), 2.01, 5.99));
  const trim = (s, side, d) => ['x', 'v'].reduce((q, id) => O.trimClip(q, id, side, d), s); check('頭を縮める・伸ばすとき、キーは画面の同じ時刻に残る', same(trim(seq, 'left', 1.2), 3.21, 5.99) && same(trim(seq, 'left', -1), 2.01, 5.99)); check('縮めてから戻すと、元どおり', same(trim(trim(seq, 'left', 2.2), 'left', -2.2), 2.01, 5.99));
  check('頭を詰めて縮めても（リップルトリム）、残りの動きは同じ', same(['x', 'v'].reduce((q, id) => ED.rippleTrim(q, id, 'left', 1), seq), 3.01, 5.99, -1));
  check('上書きで真ん中を削っても、左右の動きは同じ', (() => { const q = { ...seq, clips: ['text', 'video'].flatMap((k) => O.carve(seq.clips.filter((z) => z.kind === k), tr(k), 3, 4, '')) }; return q.clips.length === 4 && same(q, 2.01, 2.99) && same(q, 4.01, 5.99); })());
  check('まとめて・頭を切って・解いても、動きは同じ', (() => { const n = N.nestClips(seq, ['x', 'v'], 'まとめ', 'n').sequence; const cut = O.trimClip(n, 'n', 'left', 1); return same(N.flattenNests(cut), 3.01, 5.99) && same(N.flattenNests(N.bakeNests(cut)), 3.01, 5.99); })());
  check('リップル削除で途中の時間が抜けても、後ろの動きは映像に付いていく', (() => { const q = { ...seq, clips: [c, { ...video, duration: 1 }, { ...video, id: 'w', start: 3, duration: 1, sourceIn: 6, effects: [] }, { ...K.headCut(video, 2), id: 'z', start: 4, duration: 2, sourceIn: 7 }] }; const r = RD.deleteClips(q, ['w'], 'ripple'); return r.clips.find((k) => k.id === 'x').duration === 3 && same(r, 4.6, 5.99, -1); })());
  check('間を詰めても（テンポ）、映像のエフェクトの続きは同じ', (() => { const r = T.removeRanges({ ...seq, clips: [video] }, 'v', [{ start: 3, end: 4 }]).sequence; const k = r.clips.find((q) => q.start > 2.5); return near([FX.effectIntensity(k.effects[0], 0.5, 2)], [FX.effectIntensity(fx, 2.5, 4)]); })());
  const sq = { ...seq0, clips: [video] }; check('音の側の頭を縮めても、つないだ映像のキーはずれない。中身をずらしただけなら動かない', (() => { const link = { ...sq, clips: [{ ...video, linkId: 'l', muted: true }, { ...F.baseClip('audio', tr('audio')), id: 'a', mediaId: 'm', start: 2, duration: 4, sourceIn: 5, linkId: 'l' }] }; const r = L.reconcileLinks(link, O.trimClip(link, 'a', 'left', 1)).clips.find((k) => k.id === 'v'); const s2 = L.reconcileLinks(link, ED.slipClip(link, 'a', 1, 99)).clips.find((k) => k.id === 'v'); return r.start === 3 && near([r.effects[0].keys[0].t], [-0.5]) && s2.sourceIn === 6 && s2.effects[0].keys[0].t === 0.5; })());
  check('速さを変えると、キーも同じ割合で縮む', near(K.stretchKeys(video, 0.5).effects[0].keys.map((k) => k.t), [0.25, 1.5]));
  check('キーの無いクリップは、何も作り直さない', K.headCut({ ...video, effects: [] }, 1).effects.length === 0 && (() => { const q = { ...video, effects: [] }; return K.headCut(q, 1) === q; })());
  check('見本の動きを写す。位置はそれぞれのまま', (() => { const q = K.copyKeys([c, { ...text, id: 'y', x: -0.2, y: 0 }, { ...video }], 'x', ['x', 'y', 'v']); return near(K.valueAt(q[1], 'position', 2.5), [-0.6, 0.2]) && !q[2].keys && q[1].keys !== c.keys; })());
  // エフェクト
  check('「頭だけ」などを、そのままの形でキーにできる', FX.EFFECT_SHAPES.concat([{ key: 'slow', timing: FX.SLOW_IN_TIMING }, { key: 'mid', timing: { start: 1, duration: 1.5, attack: 0.4, release: 0.5 } }]).every(({ key, timing }) => ['zoom', 'brightness'].every((type) => { const e = { id: 'e', type, intensity: 0.7, timing }; const q = { ...e, keys: FX.keysFromTiming(e, 4) }; for (let t = 0.005; t < 3.99; t += 0.01) { const edge = [timing.start, timing.start + timing.duration].some((z) => Math.abs(t - z) < 0.04); if (!edge && Math.abs(FX.effectIntensity(e, t, 4) - FX.effectIntensity(q, t, 4)) > 0.02) { console.log('  ずれ', key, type, t); return false; } } return true; })));
  check('組み合わせの保存に、キーも入る', ES.addEffectSet([], ES.partsOf([fx]))[0].keys.length === 2);
  // 動き作り
  check('つまみで決めた動きを、そのままキーにできる（大きさ 4%・位置 12px 以内）', M.MOTION_STARTS.every(({ key, motion }) => { const q = { ...motion, keys: M.motionKeys(motion) }; for (let t = 0; t <= 1; t += 0.02) { const a = M.motionPose(motion, t), b = M.motionPose(q, t); if (Math.abs(a.scale - b.scale) > 0.04 || Math.abs(a.x - b.x) > 12 || Math.abs(a.y - b.y) > 12) { console.log('  ずれ', key, t, a, b); return false; } } return true; }));
  const km = { ...M.DEFAULT_MOTION, keys: { rotate: [{ t: 0.5, v: [90] }] } }; check('キーの動きも、最後は必ずふつうの姿', M.motionPose(km, 1).rotate === 0 && M.motionPose(km, 0.2).rotate === 90 && Math.abs(M.motionPose(km, 0.999).rotate) < 1);
  check('キーの違う動きは、別の動き', M.sameMotion(M.tidyMotion(km), M.tidyMotion(km)) && !M.sameMotion(km, M.DEFAULT_MOTION) && M.tidyMotion({ ...km, keys: {} }).keys === undefined);
}

let failed = 0;
for (const r of results) {
  if (!r.ok) failed += 1;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${!r.ok && r.detail ? `  :: ${r.detail}` : ''}`);
}
console.log(`\n${results.length - failed} / ${results.length} 件が通りました。`);
process.exit(failed ? 1 : 0);
