import { PanelLeftOpen } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { CSSProperties } from 'react';
import { CreateProjectDialog } from '../features/projects/CreateProjectDialog';
import { ProjectView } from '../features/projects/ProjectView';
import { Sidebar } from '../features/projects/Sidebar';
import { useProjects } from '../features/projects/useProjects';
import { HomeView } from '../features/home/HomeView';
import { useAvatar } from '../features/home/useAvatar';
import { useTheme } from '../features/theme/useTheme';
import { nativeThemeFor } from '../features/theme/theme';
import { useAppearancePrefs } from '../features/theme/useAppearancePrefs';
import { EditPaperDialog } from '../features/papers/EditPaperDialog';
import { ImportPaperDialog } from '../features/library/ImportPaperDialog';
import { BibTeXImportDialog } from '../features/library/BibTeXImportDialog';
import { LibraryView } from '../features/library/LibraryView';
import { NotesView } from '../features/notes/NotesView';
import { ReviewView } from '../features/review/ReviewView';
import {
  commitImport,
  describeEditFailure,
  type ImportCommit,
} from '../features/library/importPaperFlow';
import { probePdf, readPdfMetadata } from '../features/reader/pdfjs';
import type { ProbePdf } from '../features/library/importPdf';
import { ReaderBoundary } from '../features/reader/ReaderBoundary';
import { ReaderView } from '../features/reader/ReaderView';
import { usePaperMode } from '../features/reader/usePaperMode';
import { BackupDialog } from '../features/backup/BackupDialog';
import { SettingsDialog } from '../features/settings/SettingsDialog';
import type { SettingsSection } from '../features/settings/SettingsView';
import { useProfileName } from '../features/settings/useProfileName';
import { GlobalSearchDialog } from '../features/search/GlobalSearchDialog';
import { useKnowledgeApi } from '../features/knowledge/useKnowledgeApi';
import { createKnowledgeStore, type KnowledgeStore } from '../services/knowledgeStore';
import { createReviewStore, type ReviewStore } from '../services/reviewStore';
import { createAnnotation } from '../domain/annotation';
import { createGlossaryEntry, type GlossaryEdit } from '../domain/glossary';
import { cleanBookmarkLabel, createBookmark } from '../domain/bookmark';
import { bibtexKey, toBibtex } from '../domain/citation';
import { buildPaperReport, reportFileName } from '../domain/paperReport';
import { downloadTextFile } from '../services/download';
import type { AiClient } from '../features/reader/useAiReading';
import type { PaperEdit } from '../domain/papers';
import { normalizeTitle } from '../domain/normalize';
import { makeId } from '../services/ids';
import { askAi } from '../services/ai/client';
import { isDue } from '../domain/review';
import type { Project } from '../domain/project';
import type { ProjectsState } from '../domain/projectsState';
import { MAX_NAME_LENGTH } from '../domain/normalize';
import type { ProjectsStore } from '../services/projectsStore';
import { createPdfBlobStore, type PdfBlobStore } from '../services/pdfStore';
import type { LoadIssue } from '../services/storage';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useNow } from '../ui/useNow';
import { PROJECTS_BACKUP_KEY, PROJECTS_CORRUPT_KEY } from './config';
import { useSidebar } from './useSidebar';
import { useLayoutPreset } from './useLayoutPreset';
import { shortcutBlocked, togglesSidebar, readerZoomShortcut } from './shortcuts';
import { stepUiFont } from '../features/theme/appearancePrefs';
import { WindowBar } from './WindowBar';
import { isDesktopApp } from '../services/desktop/aiService';
import { isMacOS, isWindows } from '../services/desktop/platform';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';

interface AppProps {
  store: ProjectsStore;
  /** PDF storage; injected in tests, IndexedDB in the app. */
  blobs?: PdfBlobStore;
  /** Parses a PDF to validate it; injected in tests, pdf.js in the app. */
  probe?: ProbePdf;
  /** The assistant's transport; injected in tests, the local service in the app. */
  ai?: AiClient;
  /** The knowledge graph's storage; created on first use when not supplied. */
  knowledgeStore?: KnowledgeStore;
  /** The review schedule's storage; created on first use when not supplied. */
  reviewStore?: ReviewStore;
  /** Set when start-up had to finish or roll back a restore that was interrupted. */
  restoreNotice?: 'completed' | 'clean' | 'rolled-back' | 'blocked';
}

type View = 'home' | 'project' | 'library' | 'notes' | 'review' | 'reader';

/** Which file the import dialog is collecting, and where the paper should end up. */
interface ImportRequest {
  mode: 'new' | 'attach';
  /** The paper being given a file, in `attach` mode. */
  paperId: string | null;
  /** The project to add to, when the import started from one. */
  projectId: string | null;
}

/** How long the reader waits after the last page change before it saves the position. */
const READING_SAVE_DELAY = 800;

/**
 * Plain-language notice for a payload that could not be loaded. It names the key the
 * original was copied to, because without it the user has no way to find the data again —
 * but it never shows the payload itself or any internal detail.
 */
function loadIssueNotice(issue: LoadIssue): string {
  if (issue.readFailed === true) {
    return '无法读取本机项目存储，已暂停保存，以免覆盖尚未读取的数据。未创建恢复副本。请检查存储权限后重新载入，不要清理浏览器数据。';
  }
  const reason: Record<LoadIssue['kind'], string> = {
    unreadable: '本地保存的项目数据已损坏，无法读取。',
    invalid: '本地保存的项目数据格式不正确，无法读取。',
    'unsupported-version': '本地保存的项目数据由更新版本的应用写入，当前版本读不了。',
    'migration-failed': '本地保存的项目数据升级失败，已停止使用它。',
  };
  const kept =
    issue.recoveryCopy !== 'saved'
      ? '未能建立安全恢复副本，已暂停保存。原始数据没有被覆盖或删除。'
      : issue.kind === 'unsupported-version' || issue.kind === 'migration-failed'
        ? `原始数据已完整备份在本机（${PROJECTS_BACKUP_KEY}），没有被覆盖或删除。`
        : `原始数据仍保留在本机（隔离副本 ${PROJECTS_CORRUPT_KEY}），没有被删除。`;
  return `${reason[issue.kind]}${kept}在确认数据恢复之前，请不要清理浏览器数据。`;
}

export function App({
  store,
  blobs,
  probe,
  ai,
  knowledgeStore,
  reviewStore,
  restoreNotice,
}: AppProps) {
  const {
    projects,
    papers,
    annotations,
    bookmarks,
    glossary,
    selected,
    persisted,
    issue,
    actions,
  } = useProjects(store);
  const theme = useTheme();
  const appearance = useAppearancePrefs();
  const layout = useLayoutPreset();
  const sidebar = useSidebar();
  const toggleSidebar = sidebar.toggle;
  const desktop = isDesktopApp();
  const macos = desktop && isMacOS();
  const windows = desktop && isWindows();
  const platform = macos ? 'macos' : windows ? 'windows' : undefined;
  // The paper preference is owned here so the reader's toolbar and Settings › 阅读偏好 are
  // one state, not two that can drift apart while both are mounted.
  const paperMode = usePaperMode(theme.resolved);
  const avatar = useAvatar();
  const now = useNow();
  // One blob store per app instance: the reader keys its loading effect on this identity.
  const blobStore = useMemo(() => blobs ?? createPdfBlobStore(), [blobs]);
  const knowledge = useMemo(() => knowledgeStore ?? createKnowledgeStore(), [knowledgeStore]);
  const review = useMemo(() => reviewStore ?? createReviewStore(), [reviewStore]);
  // Subscribed at the top so a dispatch anywhere re-renders the project view, the reader and
  // the sidebar from the same snapshot.
  useSyncExternalStore(knowledge.subscribe, knowledge.getSnapshot);
  const reviewSnapshot = useSyncExternalStore(review.subscribe, review.getSnapshot);
  const knowledgeApi = useKnowledgeApi(knowledge, makeId);

  const [view, setView] = useState<View>('home');
  const [creating, setCreating] = useState(false);
  const [managing, setManaging] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Project | null>(null);
  const [readingPaperId, setReadingPaperId] = useState<string | null>(null);
  /** Where to land in the reader, set when opening a paper from a concept's evidence. */
  const [readingFocus, setReadingFocus] = useState<{ page: number; quote: string } | null>(null);
  const [importRequest, setImportRequest] = useState<ImportRequest | null>(null);
  const [bibtexOpen, setBibtexOpen] = useState(false);
  const [editingPaperId, setEditingPaperId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [projectZone, setProjectZone] = useState<'papers' | 'knowledge'>('papers');
  const [knowledgeMode, setKnowledgeMode] = useState<'list' | 'graph'>('list');
  const [knowledgeSelectedId, setKnowledgeSelectedId] = useState<string | null>(null);
  const [backupOpen, setBackupOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('appearance');
  const profile = useProfileName();

  const paperList = useMemo(
    () =>
      Object.values(papers).sort((one, other) =>
        one.title.localeCompare(other.title, 'zh-Hans-CN'),
      ),
    [papers],
  );
  /**
   * Repairs titles that the old 80-character rule cut short.
   *
   * Before 0.12.1 a paper's title was normalized with the project-name limit, so a long title was
   * already stored truncated. The rule is fixed for new imports; existing records still hold the
   * cut string, while the PDF's own metadata has the whole title. A record is replaced only when
   * its title is exactly the old limit, is a prefix of the PDF's title, and the PDF's title is
   * longer — the strongest evidence both name the same paper. Best effort: an unreadable file
   * leaves the record untouched.
   */
  const titleRepairs = useRef(new Set<string>());
  useLayoutEffect(() => {
    if (platform === undefined) return;
    const root = document.documentElement;
    root.dataset.platform = platform;
    return () => {
      delete root.dataset.platform;
      delete root.dataset.acrylic;
    };
  }, [platform]);

  // 只有原生 Acrylic 成功启用后，窗口顶栏才允许透出系统材质。
  useEffect(() => {
    if (!windows) return;
    let disposed = false;
    const syncSurface = (enabled: boolean) => {
      if (disposed) return;
      const root = document.documentElement;
      if (enabled) root.dataset.acrylic = 'true';
      else delete root.dataset.acrylic;
    };
    void invoke<boolean>('set_windows_acrylic_theme', {
      theme: theme.resolved,
      followsSystem: theme.pref === 'system',
    }).then(syncSurface, () => {
      syncSurface(false);
    });
    return () => {
      disposed = true;
    };
  }, [windows, theme.resolved, theme.pref]);

  // macOS 适配：让原生窗口外观跟随应用主题（连续深浅档位只映射到 light / dark）。
  // 红黄绿、系统菜单与原生文件选择器因此不会在浅色界面里保持深色。
  //
  // 「跟随系统」写入 null（释放覆盖）而不是 resolved——见 theme.ts 的 nativeThemeFor：
  // WebView 的 prefers-color-scheme 反映窗口外观，覆盖过之后跟随系统就读不到真实系统了。
  useEffect(() => {
    if (!macos) return;
    void getCurrentWindow()
      .setTheme(nativeThemeFor(theme.pref, theme.resolved))
      .catch(() => {
        /* 窗口外观设置失败不影响页面主题。 */
      });
  }, [desktop, macos, theme.pref, theme.resolved]);

  // macOS 适配：全屏时不再需要红绿灯安全区，侧栏顶部恢复普通行高。
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    if (!macos) return;
    const appWindow = getCurrentWindow();
    let mounted = true;
    const sync = (): void => {
      void appWindow.isFullscreen().then((value) => {
        if (mounted) setFullscreen(value);
      });
    };
    sync();
    const pending = appWindow.onResized(sync);
    return () => {
      mounted = false;
      void pending.then((unlisten) => {
        unlisten();
      });
    };
  }, [macos]);

  // macOS 适配：全屏时页面标题栏收起，侧栏开关由系统菜单栏的“显示/隐藏侧栏”触发。
  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen('rw:toggle-sidebar', () => {
      toggleSidebar();
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [desktop, toggleSidebar]);

  useEffect(() => {
    for (const paper of Object.values(papers)) {
      const pdf = paper.pdf;
      if (pdf === undefined || titleRepairs.current.has(paper.id)) continue;
      if (Array.from(paper.title).length !== MAX_NAME_LENGTH) continue;
      titleRepairs.current.add(paper.id);
      const stored = paper.title;
      void (async () => {
        try {
          const bytes = await blobStore.get(pdf.sha256);
          if (bytes === null) return;
          const meta = await readPdfMetadata(bytes);
          const title = meta.title?.replace(/\s+/g, ' ').trim();
          if (title === undefined || title === '') return;
          if (Array.from(title).length <= Array.from(stored).length) return;
          if (!title.toLowerCase().startsWith(stored.toLowerCase())) return;
          actions.updatePaper(paper.id, { title });
        } catch {
          // A stored file that cannot be read is not a reason to rewrite the record.
        }
      })();
    }
  }, [actions, blobStore, papers]);

  /** Which papers have notes, for the library's "有笔记" filter. */
  const annotatedPaperIds = useMemo(
    () => new Set(annotations.map((annotation) => annotation.paperId)),
    [annotations],
  );
  /** The workspace in the shape the backup service reads — the same state the stores persist. */
  const projectsState = useMemo<ProjectsState>(
    () => ({
      projects,
      papers,
      annotations,
      bookmarks,
      glossary,
      selectedId: selected?.id ?? null,
    }),
    [projects, papers, annotations, bookmarks, glossary, selected?.id],
  );
  const readingPaper = readingPaperId === null ? null : (papers[readingPaperId] ?? null);
  // Notes follow the paper, so every project that opens it sees the same ones.
  const paperAnnotations = useMemo(
    () =>
      readingPaper === null
        ? []
        : annotations.filter((annotation) => annotation.paperId === readingPaper.id),
    [annotations, readingPaper],
  );
  // Glossary terms follow the paper the same way notes and bookmarks do.
  const paperGlossary = useMemo(
    () =>
      readingPaper === null ? [] : glossary.filter((entry) => entry.paperId === readingPaper.id),
    [glossary, readingPaper],
  );
  // Bookmarks follow the paper too, and are shown only in the reader for that paper.
  const paperBookmarks = useMemo(
    () =>
      readingPaper === null
        ? []
        : bookmarks.filter((bookmark) => bookmark.paperId === readingPaper.id),
    [bookmarks, readingPaper],
  );
  const editingPaper = editingPaperId === null ? null : (papers[editingPaperId] ?? null);
  /** Everything the global search can match, rebuilt only when one of its sources changes. */
  const searchSource = useMemo(
    () => ({
      papers: paperList,
      annotations,
      concepts: knowledgeApi.state.concepts,
      evidence: knowledgeApi.state.evidence,
    }),
    [paperList, annotations, knowledgeApi.state.concepts, knowledgeApi.state.evidence],
  );

  /*
   * The review badge counts what a reader opening the page right now would face: cards whose
   * time has come, plus confirmed concepts that have never been reviewed. Suggested concepts
   * wait for confirmation, not for review.
   */
  const confirmedIds = useMemo(
    () =>
      new Set(
        knowledgeApi.state.concepts
          .filter((concept) => concept.status === 'confirmed')
          .map((concept) => concept.id),
      ),
    [knowledgeApi.state.concepts],
  );
  const reviewDue = useMemo(() => {
    let count = 0;
    for (const conceptId of confirmedIds) {
      // Own property only: `cards.constructor` would be an inherited function, not a card.
      const card = Object.hasOwn(reviewSnapshot.state.cards, conceptId)
        ? reviewSnapshot.state.cards[conceptId]
        : undefined;
      if (card === undefined || isDue(card, now)) count += 1;
    }
    return count;
  }, [confirmedIds, reviewSnapshot, now]);

  useEffect(() => {
    if (notice === null) return;
    const timer = window.setTimeout(() => {
      setNotice(null);
    }, 3000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [notice]);

  // Ctrl/Cmd+K opens the workspace search. Any open dialog owns the keyboard already, so the
  // shortcut declines rather than stacking a second modal on top of it.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
      if (document.querySelector('dialog[open]') !== null) return;
      event.preventDefault();
      setSearchOpen(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // Cmd/Ctrl + \ (or B) folds the sidebar from anywhere. A field or an open dialog keeps its
  // own keys: toggling the layout while someone is naming a project would be a surprise.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!togglesSidebar(event) || shortcutBlocked(event.target)) return;
      event.preventDefault();
      toggleSidebar();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [toggleSidebar]);

  // 阅读器之外，原生的 Cmd/Ctrl + = / - / 0 步进「界面字号」（Safari「放大文字」的语义）；
  // 阅读器内同样的键由 useReaderZoomKeys 接管去缩放论文，这里不监听、不重复触发。
  useEffect(() => {
    if (view === 'reader') return;
    const onKeyDown = (event: KeyboardEvent): void => {
      const action = readerZoomShortcut(event);
      if (action === null || shortcutBlocked(event.target)) return;
      event.preventDefault();
      appearance.setUiFont(stepUiFont(appearance.uiFont, action));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [view, appearance.uiFont, appearance.setUiFont, appearance]);

  // Reading position: kept in a ref until the page has been still for a moment, so a fast
  // scroll does not write the workspace on every page it passes.
  const savedPosition = useRef<{ paperId: string; page: number } | null>(null);
  const positionTimer = useRef<number | null>(null);

  const flushReadingPosition = useCallback(
    (paperId: string) => {
      if (positionTimer.current !== null) {
        window.clearTimeout(positionTimer.current);
        positionTimer.current = null;
      }
      const pending = savedPosition.current;
      savedPosition.current = null;
      if (pending !== null && pending.paperId === paperId) {
        actions.updatePaper(paperId, { reading: { page: pending.page, updatedAt: Date.now() } });
      }
    },
    [actions],
  );

  const handleReadingPosition = useCallback(
    (page: number) => {
      if (readingPaperId === null) return;
      const paperId = readingPaperId;
      savedPosition.current = { paperId, page };
      if (positionTimer.current !== null) window.clearTimeout(positionTimer.current);
      positionTimer.current = window.setTimeout(() => {
        flushReadingPosition(paperId);
      }, READING_SAVE_DELAY);
    },
    [flushReadingPosition, readingPaperId],
  );

  const closeReader = useCallback(() => {
    if (readingPaperId !== null) flushReadingPosition(readingPaperId);
    // The focus is a one-shot instruction for the open that asked for it; leaving it set would
    // make the next ordinary open jump to a quotation nobody asked for.
    setReadingFocus(null);
    setView(selected === null ? 'home' : 'project');
  }, [flushReadingPosition, readingPaperId, selected]);

  const showProject = (view === 'project' || view === 'reader') && selected !== null;
  const closeOverlay = () => {
    if (sidebar.narrow) sidebar.setOpen(false);
  };

  const selectProject = (id: string) => {
    if (id !== selected?.id) {
      setProjectZone('papers');
      setKnowledgeSelectedId(null);
    }
    actions.select(id);
    setView('project');
    closeOverlay();
  };

  /** Follow a concept into another project that shares it, without losing the concept. */
  const openProjectKnowledge = (projectId: string) => {
    actions.select(projectId);
    setProjectZone('knowledge');
    setView('project');
    closeOverlay();
  };

  const openReader = (paperId: string, focus?: { page: number; quote: string }) => {
    setReadingPaperId(paperId);
    setReadingFocus(focus ?? null);
    setView('reader');
    closeOverlay();
  };

  /**
   * Leaves the paper and opens one concept where it belongs in the knowledge view.
   *
   * The reading position is saved first, so following a prerequisite does not cost the reader
   * the place they were reading.
   */
  const openConceptFromReader = (conceptId: string, projectId: string) => {
    if (readingPaperId !== null) flushReadingPosition(readingPaperId);
    actions.select(projectId);
    setProjectZone('knowledge');
    setKnowledgeSelectedId(conceptId);
    setReadingFocus(null);
    setReadingPaperId(null);
    setView('project');
    closeOverlay();
  };

  const confirmDelete = () => {
    if (pendingDelete === null) return;
    // Removing another project must not pull the user away from the page they are reading.
    const removingOpenProject = pendingDelete.id === selected?.id;
    const projectId = pendingDelete.id;
    actions.remove(projectId);
    // The knowledge graph is shared between projects: removing one unlinks it from the concepts
    // it names and deletes nothing. Another project's knowledge survives untouched.
    knowledge.dispatch({ type: 'project/detach', projectId, at: Date.now() });
    setPendingDelete(null);
    if (removingOpenProject) {
      setReadingPaperId(null);
      setView('home');
    }
  };

  const handleCommitted = (commit: ImportCommit) => {
    if (commit.status === 'refused') {
      setNotice(commit.message);
      return;
    }
    if (commit.status === 'created') {
      setNotice('论文已导入。');
    } else if (commit.status === 'recognised') {
      setNotice(
        `这个 DOI/arXiv ID 对应已有论文《${papers[commit.paperId]?.title ?? ''}》，文件已补充给它。`,
      );
    } else {
      setNotice('文件已保存。');
    }
    openReader(commit.paperId);
  };

  const savePaperEdit = (paperId: string, edit: PaperEdit): string | null => {
    const result = actions.updatePaper(paperId, edit);
    return result.ok ? null : describeEditFailure(result.failure);
  };

  const shell = (
    <div
      className="app"
      data-sidebar={sidebar.open ? 'open' : 'closed'}
      data-narrow={sidebar.narrow}
      data-fullscreen={fullscreen ? 'true' : 'false'}
      style={
        sidebar.narrow
          ? undefined
          : ({ '--sidebar-w': `${String(sidebar.width)}px` } as CSSProperties)
      }
    >
      <Sidebar
        open={sidebar.open}
        projects={projects}
        selectedId={selected?.id ?? null}
        homeActive={view === 'home'}
        libraryActive={view === 'library'}
        notesActive={view === 'notes'}
        notesCount={annotations.length}
        reviewActive={view === 'review'}
        reviewDue={reviewDue}
        now={now}
        managing={managing}
        renamingId={renamingId}
        onHome={() => {
          setView('home');
          closeOverlay();
        }}
        onLibrary={() => {
          setView('library');
          closeOverlay();
        }}
        onNotes={() => {
          setView('notes');
          closeOverlay();
        }}
        onReview={() => {
          setView('review');
          closeOverlay();
        }}
        onSearch={() => {
          setSearchOpen(true);
        }}
        onCollapse={() => {
          sidebar.setOpen(false);
        }}
        onCreate={() => {
          setCreating(true);
        }}
        onSelect={selectProject}
        onToggleManage={() => {
          setManaging((value) => !value);
        }}
        onStartRename={setRenamingId}
        onCommitRename={(id, name) => {
          actions.rename(id, name);
          setRenamingId(null);
        }}
        onCancelRename={() => {
          setRenamingId(null);
        }}
        onRequestDelete={setPendingDelete}
        onBackup={() => {
          setBackupOpen(true);
        }}
        onSettings={() => {
          setSettingsSection('appearance');
          setSettingsOpen(true);
          closeOverlay();
        }}
        width={sidebar.width}
        narrow={sidebar.narrow}
        onResizeStart={sidebar.startResize}
        onNudgeWidth={sidebar.nudgeWidth}
        onResetWidth={sidebar.resetWidth}
      />

      {sidebar.narrow && sidebar.open && (
        <button
          type="button"
          className="scrim"
          aria-label="关闭侧栏"
          tabIndex={-1}
          onClick={() => {
            sidebar.setOpen(false);
          }}
        />
      )}

      <main className="main">
        {macos && !sidebar.open && view !== 'reader' && (
          <div
            className="main-drag-strip"
            data-fullscreen={fullscreen ? 'true' : 'false'}
            data-tauri-drag-region={fullscreen ? undefined : 'true'}
          >
            <button
              type="button"
              className="main-drag-strip__expand"
              aria-label="展开侧栏"
              aria-controls="sidebar"
              aria-expanded="false"
              title="展开侧栏"
              onClick={() => {
                sidebar.setOpen(true);
              }}
            >
              <PanelLeftOpen size={14} aria-hidden="true" />
            </button>
          </div>
        )}

        {!sidebar.open && !desktop && (
          <button
            type="button"
            className="icon-btn reopen glass"
            aria-label="展开侧栏"
            aria-controls="sidebar"
            aria-expanded="false"
            title="展开侧栏"
            onClick={() => {
              sidebar.setOpen(true);
            }}
          >
            <PanelLeftOpen size={16} aria-hidden="true" />
          </button>
        )}

        {issue !== null && (
          <p className="banner" role="status">
            {loadIssueNotice(issue)}
          </p>
        )}

        {!persisted && (
          <p className="banner" role="status">
            浏览器没有保存最近的改动，关闭窗口后可能丢失。
          </p>
        )}

        {!reviewSnapshot.persisted && (
          <p className="banner" role="status">
            复习进度没有保存到本机，关闭窗口后可能丢失。
          </p>
        )}

        {notice !== null && (
          <p className="banner banner-notice" role="status">
            {notice}
          </p>
        )}

        {(restoreNotice === 'rolled-back' || restoreNotice === 'blocked') && (
          <p className="banner banner-warning" role="status">
            {restoreNotice === 'rolled-back'
              ? '上一次恢复在写入过程中中断，启动时已把数据还原到恢复前的状态。'
              : '上一次恢复中断，且自动还原没有完全成功。恢复日志仍保留着，请先导出备份再继续操作。'}
          </p>
        )}

        {view === 'reader' && readingPaper !== null ? (
          <ReaderBoundary onClose={closeReader}>
            <ReaderView
              key={readingPaper.id}
              paper={readingPaper}
              blobs={blobStore}
              aiClient={ai}
              theme={theme.resolved}
              layoutPreset={layout.preset}
              paperMode={paperMode}
              focus={readingFocus}
              macos={macos}
              sidebarOpen={sidebar.open}
              onOpenSidebar={() => {
                sidebar.setOpen(true);
              }}
              onClose={closeReader}
              onReadingPosition={handleReadingPosition}
              onReplaceFile={() => {
                setImportRequest({
                  mode: 'attach',
                  paperId: readingPaper.id,
                  projectId: selected?.id ?? null,
                });
              }}
              annotations={paperAnnotations}
              bookmarks={paperBookmarks}
              glossary={paperGlossary}
              onAddTerm={(draft) => {
                const created =
                  readingPaper === null
                    ? null
                    : createGlossaryEntry(
                        { paperId: readingPaper.id, ...draft },
                        makeId,
                        Date.now(),
                      );
                if (created === null) return;
                actions.addGlossary(created);
                setNotice(`已把「${created.term}」记入这篇论文的术语表。`);
              }}
              onEditTerm={(id, edit: GlossaryEdit) => {
                actions.updateGlossary(id, edit);
              }}
              onRemoveTerm={(id) => {
                actions.removeGlossary(id);
              }}
              onSaveSummary={(summary) => {
                actions.updatePaper(readingPaper.id, { summary });
              }}
              onClearSummary={() => {
                actions.updatePaper(readingPaper.id, { summary: null });
              }}
              onSaveKnowledgeBrief={(brief) => {
                actions.updatePaper(readingPaper.id, { knowledgeBrief: brief });
                setNotice('已生成全文知识背景，AI 提问将携带全文脉络。');
              }}
              onSaveCitedWorks={(brief) => {
                actions.updatePaper(readingPaper.id, { citedWorks: brief });
                setNotice('已生成核心引用精要，AI 提问将自动携带这份背景。');
              }}
              onClearCitedWorks={() => {
                actions.updatePaper(readingPaper.id, { citedWorks: null });
              }}
              onSaveReproduction={(plan) => {
                actions.updatePaper(readingPaper.id, { reproduction: plan });
              }}
              onClearReproduction={() => {
                actions.updatePaper(readingPaper.id, { reproduction: null });
              }}
              onAddCitedWork={
                selected === null
                  ? undefined
                  : (item) => {
                      const projectId = selected.id;
                      // 先查重：标识符（DOI/arXiv）优先；都没有时按标题匹配，
                      // 避免同一篇被引文献重复入库。
                      const known = paperList.find(
                        (paper) =>
                          (item.doi !== undefined && paper.doi === item.doi) ||
                          (item.arxivId !== undefined && paper.arxivId === item.arxivId) ||
                          (item.doi === undefined &&
                            item.arxivId === undefined &&
                            normalizeTitle(paper.title) === normalizeTitle(item.title)),
                      );
                      if (known !== undefined) {
                        const project = projects.find((candidate) => candidate.id === projectId);
                        const alreadyThere =
                          project !== undefined &&
                          (project.corePaperId === known.id ||
                            project.relatedPaperIds.includes(known.id));
                        actions.linkPaper(projectId, known.id);
                        setNotice(
                          alreadyThere
                            ? `《${known.title}》已经在《${project?.name ?? ''}》里了。`
                            : `已把《${known.title}》加入《${project?.name ?? ''}》。`,
                        );
                        return;
                      }
                      const outcome = actions.referencePaper(projectId, {
                        title: item.title,
                        ...(item.authors === undefined ? {} : { authors: item.authors }),
                        ...(item.year === undefined ? {} : { year: item.year }),
                        ...(item.doi === undefined ? {} : { doi: item.doi }),
                        ...(item.arxivId === undefined ? {} : { arxivId: item.arxivId }),
                      });
                      if (outcome.status === 'linked') {
                        setNotice(
                          `已把《${outcome.paper.title}》作为关联论文加入《${selected.name}》。`,
                        );
                      } else if (outcome.status === 'conflict') {
                        setNotice('这个标识符指向多篇已有论文，请到项目页手动确认要关联哪一篇。');
                      } else {
                        setNotice('这条文献缺少可用信息，无法加入项目。');
                      }
                    }
              }
              onAddBookmark={(page, label) => {
                const created = createBookmark(
                  { paperId: readingPaper.id, page, label },
                  makeId,
                  Date.now(),
                );
                if (created === null) return;
                actions.addBookmark(created);
              }}
              onRenameBookmark={(id, label) => {
                actions.renameBookmark(id, cleanBookmarkLabel(label));
              }}
              onDeleteBookmark={(bookmark) => {
                actions.removeBookmark(bookmark.id);
              }}
              onCreateAnnotation={(anchor, draft) => {
                const created = createAnnotation(
                  {
                    paperId: readingPaper.id,
                    pdfSha256: readingPaper.pdf?.sha256 ?? '',
                    page: anchor.page,
                    quote: anchor.quote,
                    prefix: anchor.prefix,
                    suffix: anchor.suffix,
                    rects: anchor.rects,
                    kind: draft.kind,
                    note: draft.note,
                  },
                  makeId,
                  Date.now(),
                );
                // Nothing usable was selected; the reader has already said why.
                if (created === null) return;
                actions.addAnnotation(created);
              }}
              onEditAnnotation={actions.updateAnnotation}
              onDeleteAnnotation={(annotation) => {
                actions.removeAnnotation(annotation.id);
              }}
              knowledge={knowledgeApi}
              projects={projects}
              projectId={selected?.id ?? null}
              onOpenConceptInProject={openConceptFromReader}
              canSaveConcept={selected !== null}
              onSaveConcept={(suggestion) => {
                if (selected === null) return;
                const projectId = selected.id;
                const conceptId = knowledgeApi.createConcept({
                  name: suggestion.title,
                  summary: suggestion.quick,
                  projectIds: [projectId],
                  origin: 'ai',
                  status: 'suggested',
                });
                const anchor = suggestion.anchor;
                if (anchor === null) return;
                knowledgeApi.addEvidence({
                  conceptId,
                  paperId: readingPaper.id,
                  pdfSha256: readingPaper.pdf?.sha256 ?? '',
                  page: suggestion.page,
                  quote: anchor.quote,
                  prefix: anchor.prefix,
                  suffix: anchor.suffix,
                  rects: anchor.rects,
                  source: 'difficulty',
                  suggestionId: suggestion.id,
                  note: suggestion.why,
                });
                setNotice(
                  `已经把「${suggestion.title}」记为概念（待确认），可以在项目页的「知识」里查看。`,
                );
              }}
              onSaveAiNote={(anchor, draft) => {
                // An explanation the reader chose to keep becomes an ordinary annotation with
                // the same anchor — same file, same page, same boxes — but marked as coming
                // from the assistant, so it can never be mistaken for something they wrote.
                const created = createAnnotation(
                  {
                    paperId: readingPaper.id,
                    pdfSha256: readingPaper.pdf?.sha256 ?? '',
                    page: anchor.page,
                    quote: anchor.quote,
                    prefix: anchor.prefix,
                    suffix: anchor.suffix,
                    rects: anchor.rects,
                    kind: 'insight',
                    note: draft.note,
                    origin: 'assistant',
                    sourceLabel: draft.sourceLabel,
                  },
                  makeId,
                  Date.now(),
                );
                if (created === null) return;
                actions.addAnnotation(created);
                setNotice('已保存为笔记，并标记为 AI 辅助。');
              }}
            />
          </ReaderBoundary>
        ) : view === 'library' ? (
          <LibraryView
            papers={paperList}
            projects={projects}
            annotatedPaperIds={annotatedPaperIds}
            preferredProjectId={selected?.id ?? null}
            onOpenReader={openReader}
            onEditPaper={setEditingPaperId}
            onImportFile={(paperId) => {
              setImportRequest({ mode: 'attach', paperId, projectId: null });
            }}
            onImportNew={() => {
              setImportRequest({ mode: 'new', paperId: null, projectId: selected?.id ?? null });
            }}
            onLinkToProject={(paperId, projectId) => {
              const project = projects.find((candidate) => candidate.id === projectId);
              const title = papers[paperId]?.title ?? '';
              // Linking a paper a project already has changes nothing, and saying "added" would
              // be a small lie the reader would notice the next time they looked at the project.
              const alreadyThere =
                project !== undefined &&
                (project.corePaperId === paperId || project.relatedPaperIds.includes(paperId));
              actions.linkPaper(projectId, paperId);
              setNotice(
                alreadyThere
                  ? `《${title}》已经在《${project?.name ?? ''}》里了。`
                  : `已经把《${title}》加入《${project?.name ?? ''}》。`,
              );
            }}
            onCopyBibtex={(paper) => {
              const taken = paperList
                .filter((other) => other.id !== paper.id)
                .map((other) => bibtexKey(other));
              const entry = toBibtex(paper, taken);
              const clipboard = navigator.clipboard as Clipboard | undefined;
              if (clipboard === undefined) {
                setNotice('这个窗口不支持剪贴板，暂时无法复制 BibTeX。');
                return;
              }
              void clipboard.writeText(entry).then(
                () => {
                  setNotice(`已复制《${paper.title}》的 BibTeX。`);
                },
                () => {
                  setNotice('没有取得剪贴板权限，暂时无法复制 BibTeX。');
                },
              );
            }}
            onImportBibtex={() => {
              setBibtexOpen(true);
            }}
            onExportReport={(paper) => {
              const report = buildPaperReport({
                paper,
                annotations,
                knowledge: knowledgeApi.state,
                projects,
                glossary,
              });
              downloadTextFile(reportFileName(paper), report, 'text/markdown;charset=utf-8');
              setNotice(`已导出《${paper.title}》的阅读报告。`);
            }}
            onExportBibtex={() => {
              // Keys are allocated in list order with the earlier ones marked taken, so two
              // papers that would collide never produce the same key in one file.
              const taken: string[] = [];
              const body = paperList
                .map((paper) => {
                  const key = bibtexKey(paper, taken);
                  taken.push(key);
                  return toBibtex(paper, taken.slice(0, -1));
                })
                .join('');
              downloadTextFile('论文库.bib', body, 'application/x-bibtex;charset=utf-8');
              setNotice(`已导出 ${String(paperList.length)} 篇论文的 BibTeX。`);
            }}
          />
        ) : view === 'notes' ? (
          <NotesView
            annotations={annotations}
            papers={papers}
            onOpenPaper={openReader}
            onResolveQuestion={(id, resolvedAt) => {
              actions.updateAnnotation(id, { resolvedAt });
            }}
            ai={ai ?? { ask: askAi }}
          />
        ) : view === 'review' ? (
          <ReviewView
            concepts={knowledgeApi.state.concepts.filter(
              (concept) => concept.status === 'confirmed',
            )}
            evidence={knowledgeApi.state.evidence}
            papers={papers}
            cards={reviewSnapshot.state.cards}
            now={now}
            onGrade={(conceptId, grade) => {
              review.dispatch({ type: 'grade', conceptId, grade, at: Date.now() });
            }}
          />
        ) : showProject ? (
          <ProjectView
            project={selected}
            papers={papers}
            annotations={annotations}
            knowledge={knowledgeApi}
            projects={projects}
            zone={projectZone}
            onZoneChange={setProjectZone}
            knowledgeMode={knowledgeMode}
            knowledgeSelectedId={knowledgeSelectedId}
            onKnowledgeMode={setKnowledgeMode}
            onKnowledgeSelect={setKnowledgeSelectedId}
            onOpenProject={openProjectKnowledge}
            onOpenReader={openReader}
            onImportFile={(paperId) => {
              setImportRequest({ mode: 'attach', paperId, projectId: selected.id });
            }}
            onEditPaper={setEditingPaperId}
            onUnlinkPaper={(paperId) => {
              actions.unlinkPaper(selected.id, paperId);
            }}
            onImportNew={() => {
              setImportRequest({ mode: 'new', paperId: null, projectId: selected.id });
            }}
            onLinkFromLibrary={() => {
              setView('library');
            }}
          />
        ) : (
          <HomeView
            selected={selected}
            projects={projects}
            papers={paperList}
            now={now}
            onCreate={() => {
              setCreating(true);
            }}
            onOpenSelected={() => {
              setView('project');
            }}
            onOpenProject={selectProject}
            onOpenReader={openReader}
            onImport={() => {
              setImportRequest({ mode: 'new', paperId: null, projectId: selected?.id ?? null });
            }}
            onLibrary={() => {
              setView('library');
            }}
          />
        )}
      </main>

      <CreateProjectDialog
        open={creating}
        onClose={() => {
          setCreating(false);
        }}
        onCreate={(title) => {
          const created = actions.create(title);
          if (created === null) return false;
          setProjectZone('papers');
          setKnowledgeSelectedId(null);
          setView('project');
          closeOverlay();
          return true;
        }}
      />

      <ImportPaperDialog
        open={importRequest !== null}
        onClose={() => {
          setImportRequest(null);
        }}
        mode={importRequest?.mode ?? 'new'}
        targetPaper={
          importRequest?.paperId === null || importRequest?.paperId === undefined
            ? null
            : (papers[importRequest.paperId] ?? null)
        }
        projects={projects}
        initialProjectId={importRequest?.projectId ?? null}
        papers={papers}
        blobs={blobStore}
        probe={probe ?? probePdf}
        onCommit={(intent, fields, pdf) =>
          commitImport(
            {
              papers,
              updatePaper: actions.updatePaper,
              referencePaper: actions.referencePaper,
              addPaper: actions.addPaper,
              linkPaper: actions.linkPaper,
            },
            intent,
            fields,
            pdf,
          )
        }
        onCommitted={handleCommitted}
      />

      <EditPaperDialog
        open={editingPaper !== null}
        paper={editingPaper}
        onClose={() => {
          setEditingPaperId(null);
        }}
        onSave={(edit) => (editingPaper === null ? null : savePaperEdit(editingPaper.id, edit))}
      />

      <BibTeXImportDialog
        open={bibtexOpen}
        papers={papers}
        onClose={() => {
          setBibtexOpen(false);
        }}
        onImport={(inputs) => {
          // One dispatch for the whole bibliography: each entry is created, matched to an
          // existing paper, or refused without re-serializing the workspace per row.
          const outcomes = actions.addPapers(inputs);
          const added = outcomes.filter((outcome) => outcome.status === 'added').length;
          const conflicts = outcomes.filter((outcome) => outcome.status === 'conflict').length;
          const invalid = outcomes.filter((outcome) => outcome.status === 'invalid').length;
          setNotice(
            `BibTeX 导入完成：${String(added)} 篇已就位` +
              (conflicts > 0 ? `，${String(conflicts)} 篇因标识符冲突未导入` : '') +
              (invalid > 0 ? `，${String(invalid)} 篇缺少可用标题` : '') +
              '。',
          );
        }}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除项目"
        confirmLabel="删除"
        danger
        onConfirm={confirmDelete}
        onClose={() => {
          setPendingDelete(null);
        }}
      >
        <p>确定删除《{pendingDelete?.name}》吗？项目记录会从本机移除，此操作无法撤销。</p>
      </ConfirmDialog>

      {backupOpen && (
        <BackupDialog
          open
          onClose={() => {
            setBackupOpen(false);
          }}
          projects={projectsState}
          knowledge={knowledgeApi.state}
          blobs={blobStore}
          onReload={() => {
            window.location.reload();
          }}
        />
      )}

      <GlobalSearchDialog
        open={searchOpen}
        source={searchSource}
        onClose={() => {
          setSearchOpen(false);
        }}
        onOpenPaper={(paperId, focus) => {
          setSearchOpen(false);
          openReader(paperId, focus);
        }}
        onOpenConcept={(conceptId, projectId) => {
          setSearchOpen(false);
          openConceptFromReader(conceptId, projectId);
        }}
      />

      <SettingsDialog
        open={settingsOpen}
        section={settingsSection}
        onSection={setSettingsSection}
        onClose={() => {
          setSettingsOpen(false);
        }}
        pref={theme.pref}
        level={theme.level}
        onChangePref={theme.setPref}
        onChangeLevel={theme.setLevel}
        density={appearance.density}
        uiFont={appearance.uiFont}
        scrollEdge={appearance.scrollEdge}
        onChangeDensity={appearance.setDensity}
        onChangeUiFont={appearance.setUiFont}
        onChangeScrollEdge={appearance.setScrollEdge}
        paperMode={paperMode}
        layoutPreset={layout.preset}
        onChangeLayoutPreset={(preset) => {
          layout.setPreset(preset);
          // The preset names the startup layout; choosing one arranges the live one too.
          // Below the narrow breakpoint the sidebar is a drawer, and opening it behind the
          // Settings dialog would leave the reader greeting an overlay on close.
          if (!sidebar.narrow) sidebar.setOpen(preset !== 'focus');
        }}
        sidebarWidth={sidebar.width}
        onSidebarWidth={sidebar.setWidth}
        avatar={avatar}
        profileName={profile.name}
        onProfileName={profile.save}
        stats={{
          papers: paperList.length,
          notes: annotations.length,
          concepts: knowledgeApi.state.concepts.length,
        }}
      />
    </div>
  );

  // The desktop build hides the native title bar (see `decorations(false)` in Rust), so the
  // window controls live in the page instead. In a browser there is no window to control and
  // the strip would be a decoration with nothing behind it, so it is not rendered at all.
  if (!desktop) return shell;

  // macOS 不再渲染独立窗口条：红黄绿落在侧栏顶部，侧栏收起时由主内容的拖动带顶替。
  return (
    <div className="desktop-frame">
      {!macos && (
        <WindowBar
          sidebarOpen={sidebar.open}
          onOpenSidebar={() => {
            sidebar.setOpen(true);
          }}
        />
      )}
      {shell}
    </div>
  );
}
