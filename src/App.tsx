import { Routes } from './router';
import { UpdateBanner } from './components/UpdateBanner';
import { SaveStatusBanner } from './components/SaveStatusBanner';
import EditorPage from './pages/EditorPage';
import MediaLibraryPage from './pages/MediaLibraryPage';
import ProjectsPage from './pages/ProjectsPage';
import SettingsPage from './pages/SettingsPage';
import TemplatesPage from './pages/TemplatesPage';
import OutputsPage from './pages/OutputsPage';
import CraftPage from './pages/craft/CraftPage';
import { AppProvider } from './store/app';
import { EditorProvider } from './store/editor';
import { ToastHost } from './components/Toast';
import { ProjectDrop } from './components/ProjectDrop';

export default function App() {
  return (
    <AppProvider>
      <EditorProvider>
        <UpdateBanner />
        <SaveStatusBanner />
        {/* 静的ホスティングでも深いリンクが壊れないよう、ハッシュで切り替える（router.tsx） */}
        <Routes
          routes={{
            '/': () => <EditorPage />,
            '/projects': () => <ProjectsPage />,
            '/media-library': () => <MediaLibraryPage />,
            '/templates': () => <TemplatesPage />,
            '/craft': () => <CraftPage />,
            // 前の名前（しおりやお知らせから来た人のため）
            '/text-styles': () => <CraftPage />,
            '/outputs': () => <OutputsPage />,
            '/settings': () => <SettingsPage />,
          }}
          fallback={() => <EditorPage />}
        />
        <ProjectDrop />
        <ToastHost />
      </EditorProvider>
    </AppProvider>
  );
}
