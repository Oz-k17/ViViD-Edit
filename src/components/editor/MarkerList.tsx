import { formatTime } from '../../engine/media';
import { player } from '../../engine/player';
import { markersOf, removeMarker, renameMarker } from '../../model/markers';
import { useEditor } from '../../store/editor';
import { Icon } from '../Icon';
import { InspectorSection } from './InspectorSection';

/**
 * 印（マーカー）の一覧。何も選んでいないときのインスペクタに、印があるときだけ出す。
 * 長い作品では目盛りの上の旗が画面の外に散らばるので、ここから順に飛んで、名前を直す・片付ける。
 */
export function MarkerList() {
  const { sequence, apply } = useEditor();
  const markers = markersOf(sequence);
  if (markers.length === 0) return null;
  const checks = markers.filter((m) => m.kind === 'check').length;
  return (
    <InspectorSection
      id="seq.markers"
      title="印"
      defaultOpen
      summary={`${markers.length} 個${checks > 0 ? ` ・ 確かめて ${checks}` : ''}`}
      help="時刻を押すと、そこへ飛びます。赤は「確かめて」の印で、見たら「確かめた」で片付けます。どれも「戻す」で戻せます。"
    >
      <ul className="marker-list">
        {markers.map((m) => (
          <li key={m.id}>
            <button type="button" className="marker-jump" onClick={() => player.seek(m.time)} aria-label={`${formatTime(m.time)} へ飛ぶ`}>
              <span className={`marker-dot kind-${m.kind ?? 'note'}`} aria-hidden="true" />
              {formatTime(m.time)}
            </button>
            <input
              type="text"
              value={m.label}
              aria-label={`${formatTime(m.time)} の印の名前`}
              onChange={(e) => {
                const label = e.target.value;
                apply((seq) => renameMarker(seq, m.id, label), `marker:${m.id}`);
              }}
            />
            {m.kind === 'check' ? (
              <button type="button" className="marker-done" onClick={() => apply((seq) => removeMarker(seq, m.id))}>
                確かめた
              </button>
            ) : (
              <button type="button" className="ghost marker-remove" aria-label={`${formatTime(m.time)} の印を消す`} onClick={() => apply((seq) => removeMarker(seq, m.id))}>
                <Icon name="xmark" size={13} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </InspectorSection>
  );
}
