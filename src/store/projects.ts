/**
 * プロジェクトの棚の読み書き（IndexedDB）。
 *
 * いま編集している作品は、これまでどおり localStorage にも控える（開いた瞬間に戻れるように。projectSave.ts）。
 * 棚はその写しで、別の作品へ移っても残るようにするためのもの。中身（data）と一覧の情報（meta）を分けてあるので、
 * 一覧を出すだけなら、重い中身は読まない。
 */

import { useSyncExternalStore } from 'react';
import { uid } from '../model/factory';
import { metaOf, sortShelf, type ProjectMeta } from '../model/projectShelf';
import type { Project } from '../model/types';
import { scopedDbName, scopedKey } from './profile';

const DB_NAME = scopedDbName('vivid-projects');
/** 棚に作品があるという印。起動のとき、待たずに選ぶ画面を出すかを決めるため。 */
const MARK_KEY = scopedKey('vivid.shelf');

let cache: ProjectMeta[] = [];
let loaded = false;
let broken = false;
const listeners = new Set<() => void>();

function publish(list: ProjectMeta[]): void {
  cache = sortShelf(list);
  loaded = true;
  try {
    if (cache.length > 0) localStorage.setItem(MARK_KEY, String(cache.length));
    else localStorage.removeItem(MARK_KEY);
  } catch {
    /* 印が無くても、一覧は開ける */
  }
  snapshot = { list: cache, loaded, broken };
  for (const fn of listeners) fn();
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('meta', { keyPath: 'id' });
      req.result.createObjectStore('data');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (meta: IDBObjectStore, data: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openDb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(['meta', 'data'], mode);
      const req = fn(tx.objectStore('meta'), tx.objectStore('data'));
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// 書く順を守る（古い控えが、あとから新しいものを上書きしないように）。
let queue: Promise<unknown> = Promise.resolve();
function inOrder<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

export function loadShelf(): Promise<void> {
  return inOrder(async () => {
    try {
      const list = await run<ProjectMeta[]>('readonly', (meta) => meta.getAll() as IDBRequest<ProjectMeta[]>);
      broken = false;
      publish(list ?? []);
    } catch {
      broken = true;
      publish(cache);
    }
  });
}

/** 控える。空の作品は、まだ棚に無ければ置かない（開いただけの作品が並ばないように）。控えられたら true。 */
export function saveToShelf(project: Project & { id: string }): Promise<boolean> {
  return inOrder(async () => {
    try {
      const previous = await run<ProjectMeta | undefined>('readonly', (meta) => meta.get(project.id) as IDBRequest<ProjectMeta | undefined>);
      if (!previous && project.sequence.clips.length === 0) return true;
      const meta = metaOf(project, Date.now(), previous);
      await run('readwrite', (metas, data) => {
        metas.put(meta);
        data.put(JSON.stringify(project), project.id);
      });
      publish([meta, ...cache.filter((m) => m.id !== meta.id)]);
      return true;
    } catch {
      return false;
    }
  });
}

export function readFromShelf(id: string): Promise<(Project & { id: string }) | null> {
  return inOrder(async () => {
    const text = await run<string>('readonly', (_meta, data) => data.get(id) as IDBRequest<string>);
    if (!text) return null;
    const project = JSON.parse(text) as Project;
    return project?.sequence?.tracks?.length ? { ...project, id } : null;
  });
}

export function removeFromShelf(id: string): Promise<void> {
  return inOrder(async () => {
    await run('readwrite', (meta, data) => {
      meta.delete(id);
      data.delete(id);
    });
    publish(cache.filter((m) => m.id !== id));
  });
}

export function newProjectIdentity(): string {
  return uid('pj');
}

interface Shelf {
  list: ProjectMeta[];
  /** 1 度でも読み終えたか。 */
  loaded: boolean;
  /** この端末では棚を使えない（プライベートウィンドウなど）。 */
  broken: boolean;
}
let snapshot: Shelf = { list: cache, loaded, broken };

export function useShelf(): Shelf {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => snapshot,
    () => snapshot,
  );
}

/** この窓で、もう編集に入ったか（読み込み直しで選ぶ画面へ戻されないように）。 */
const ENTERED_KEY = 'vivid.entered';
export function markEntered(): void {
  try {
    sessionStorage.setItem(ENTERED_KEY, '1');
  } catch {
    /* 覚えられなければ、読み込み直したときに選ぶ画面が出るだけ */
  }
}

/**
 * 起動したときに、作品を選ぶ画面から始めるか。
 * 作品がまだ無い人は、選ぶものが無いので編集画面から。途中で読み込み直したとき（iPad のメモリ不足など）も、編集画面へ戻る。
 */
export function startsAtShelf(): boolean {
  try {
    const path = window.location.hash.replace(/^#/, '');
    if (path !== '' && path !== '/') return false;
    if ((window as unknown as { __vividRecovered?: boolean }).__vividRecovered || sessionStorage.getItem(ENTERED_KEY)) return false;
    if (localStorage.getItem(MARK_KEY)) return true;
    // 棚ができる前から使っている人: いまの作品に何か置いてあれば、それが棚の 1 本目になる。
    const key = scopedKey('vivid.project');
    const text = localStorage.getItem(key);
    if (!text) return localStorage.getItem(`${key}.spare`) !== null;
    return ((JSON.parse(text) as Project).sequence?.clips?.length ?? 0) > 0;
  } catch {
    return false;
  }
}
