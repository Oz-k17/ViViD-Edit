/**
 * 素材加工。テロップの見た目・テロップの動き・映像エフェクトを作って、取っておくページ。
 */

import { useEffect, useState } from 'react';
import { LayoutToggle } from '../../components/LayoutToggle';
import { Brand, SiteNav } from '../../components/SiteNav';
import { Tabs } from '../../components/ui';
import { clearCraftSeed, craftTab, rememberCraftTab, type CraftTab } from '../../store/craft';
import { EffectEditor } from './EffectEditor';
import { MotionEditor } from './MotionEditor';
import { StyleEditor } from './StyleEditor';

export default function CraftPage() {
  const [tab, setTab] = useState<CraftTab>(craftTab);
  // 編集画面から渡された中身は、最初に開いた欄が読んだら捨てる（次に開いたときに出てこないように）。
  useEffect(() => clearCraftSeed(), []);

  return (
    <div className="page">
      <header className="topbar">
        <Brand />
        <SiteNav />
        <div className="topbar-actions">
          <LayoutToggle />
        </div>
      </header>
      <main className="page-body craft-page">
        <Tabs<CraftTab>
          value={tab}
          options={[
            { value: 'style', label: 'テロップの見た目' },
            { value: 'motion', label: 'テロップの動き' },
            { value: 'effect', label: '映像エフェクト' },
          ]}
          onChange={(next) => {
            clearCraftSeed();
            rememberCraftTab(next);
            setTab(next);
          }}
        />
        {tab === 'style' && <StyleEditor />}
        {tab === 'motion' && <MotionEditor />}
        {tab === 'effect' && <EffectEditor />}
      </main>
    </div>
  );
}
