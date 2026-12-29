import { useEffect, useRef, useState } from 'react';
import { LayoutToggle } from '../components/LayoutToggle';
import { Brand, SiteNav } from '../components/SiteNav';
import { Icon } from '../components/Icon';
import { toast } from '../components/Toast';
import { ClipMakerDialog } from '../components/editor/ClipMakerDialog';
import { useMediaAssets } from '../components/editor/MediaPanel';
import { formatTime } from '../engine/media';
import { createProject } from '../model/factory';
import { freeName, whenLabel, type ProjectMeta } from '../model/projectShelf';
import { navigate } from '../router';
import { useEditor } from '../store/editor';
import { useOpenProject } from '../store/openProject';
import { loadShelf, readFromShelf, saveToShelf, useShelf, newProjectIdentity } from '../store/projects';

/**
 * プロジェクト — 作品を選ぶ画面。作品がある人は、アプリを開くとここから始まる（store/projects.ts の startsAtShelf）。
 * 別の作品へ移るときは、いまの作品を控えてから移る。
 */
export default function ProjectsPage() {
  const { project, dispatch, openProject, replaceProject, deleteProject } = useEditor();
  const shelf = useShelf();
  const assets = useMediaAssets();
  const openFile = useOpenProject();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [making, setMaking] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  useEffect(() => {
    void loadShelf();
  }, []);

  const guard = async (work: () => Promise<boolean>, failure: string) => {
    if (busy) return;
    setBusy(true);
    try {
      if (await work()) navigate('/');
      else toast(failure);
    } catch {
      toast(failure);
    } finally {
      setBusy(false);
    }
  };
  const open = (id: string) => guard(() => openProject(id), '開けませんでした。もう一度押してみてください');
  const create = () =>
    guard(async () => {
      // いまの作品が空なら、それをそのまま使う（空の作品を増やさない）。
      if (project.sequence.clips.length === 0) return true;
      return replaceProject(createProject(freeName('ショート動画', shelf.list.map((m) => m.name))));
    }, 'いまの作品を控えられないので、新しく作れませんでした');

  const rename = async (item: ProjectMeta, name: string) => {
    setRenaming(null);
    const next = name.trim();
    if (!next || next === item.name) return;
    if (item.id === project.id) {
      dispatch({ type: 'project', patch: { name: next } });
      return;
    }
    const found = await readFromShelf(item.id).catch(() => null);
    if (!found || !(await saveToShelf({ ...found, name: next }))) toast('名前を変えられませんでした');
  };
  const duplicate = async (item: ProjectMeta) => {
    setMenu(null);
    const found = item.id === project.id ? project : await readFromShelf(item.id).catch(() => null);
    const name = freeName(`${item.name} のコピー`, shelf.list.map((m) => m.name));
    if (!found || !(await saveToShelf({ ...found, id: newProjectIdentity(), name }))) toast('複製できませんでした');
  };

  return (
    <div className="page">
      <header className="topbar">
        <Brand />
        <SiteNav />
        <div className="topbar-actions">
          <LayoutToggle />
        </div>
      </header>

      <main className="page-body projects-page">
        <div className="projects-start">
          <button type="button" className="primary big" disabled={busy} onClick={() => void create()}>
            <Icon name="plus" />
            新しく作る
          </button>
          <button type="button" className="big" disabled={busy} onClick={() => setMaking(true)}>
            <Icon name="scissors" />
            切り抜きを自動編集
          </button>
          <button type="button" className="big" disabled={busy} onClick={() => fileRef.current?.click()}>
            ファイルから開く
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              void openFile(file).then((result) => {
                toast(result.text);
                if (/開きました/.test(result.text)) navigate('/');
              });
            }}
          />
        </div>

        {shelf.broken && <p className="error-note">この端末では、作品をいくつも控えられません（プライベートウィンドウなど）。いまの作品だけを編集できます。</p>}
        {shelf.loaded && !shelf.broken && shelf.list.length === 0 && <p className="empty-hint">作った作品が、ここに並びます。</p>}

        <ul className="project-grid">
          {shelf.list.map((item) => {
            const cover = assets.find((a) => a.id === item.coverMedia)?.thumbnail;
            const current = item.id === project.id;
            return (
              <li key={item.id} className={current ? 'current' : ''}>
                <button type="button" className="project-open" disabled={busy} onClick={() => void open(item.id)} aria-label={`${item.name} を開く`}>
                  <span className="project-cover">
                    {cover ? <img src={cover} alt="" draggable={false} /> : <Icon name="film" size={26} />}
                    <span className="project-length">{formatTime(item.seconds)}</span>
                    {current && <span className="project-badge">編集中</span>}
                  </span>
                </button>
                {renaming === item.id ? (
                  <input
                    type="text"
                    className="project-rename"
                    autoFocus
                    defaultValue={item.name}
                    aria-label="名前"
                    onFocus={(e) => e.target.select()}
                    onBlur={(e) => void rename(item, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
                      if (e.key === 'Escape') setRenaming(null);
                    }}
                  />
                ) : (
                  <div className="project-line">
                    <strong title={item.name}>{item.name}</strong>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`${item.name} の操作`}
                      aria-expanded={menu === item.id}
                      onClick={() => {
                        setRemoving(null);
                        setMenu(menu === item.id ? null : item.id);
                      }}
                    >
                      <Icon name="more" size={16} />
                    </button>
                  </div>
                )}
                <span className="muted small">{whenLabel(item.updatedAt, Date.now())}</span>
                {menu === item.id && (
                  <div className="project-menu">
                    {removing === item.id ? (
                      <>
                        <span className="small">元に戻せません</span>
                        <button
                          type="button"
                          className="danger"
                          onClick={() => {
                            setMenu(null);
                            void deleteProject(item.id).catch(() => toast('消せませんでした'));
                          }}
                        >
                          消す
                        </button>
                        <button type="button" onClick={() => setRemoving(null)}>
                          やめる
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setMenu(null);
                            setRenaming(item.id);
                          }}
                        >
                          名前を変える
                        </button>
                        <button type="button" onClick={() => void duplicate(item)}>
                          複製
                        </button>
                        <button type="button" className="danger" onClick={() => setRemoving(item.id)}>
                          消す…
                        </button>
                      </>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </main>
      {making && <ClipMakerDialog onClose={() => setMaking(false)} />}
    </div>
  );
}
