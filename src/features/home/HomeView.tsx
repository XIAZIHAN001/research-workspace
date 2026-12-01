import { ArrowRight, BookOpen, FileUp, FolderOpen, Library, ListTodo, Plus } from 'lucide-react';
import { useMemo } from 'react';
import { authorCredit, paperStatus, type Paper } from '../../domain/papers';
import type { Project } from '../../domain/project';
import { isMacDesktop } from '../../services/desktop/platform';
import { formatRelativeDay } from '../../ui/format';

/** The workbench shows a short list, not the whole library. */
const RECENT_LIMIT = 4;
/** The queue is a nudge, not a backlog screen: the library is where the backlog lives. */
const QUEUE_LIMIT = 6;

interface HomeViewProps {
  selected: Project | null;
  /** Every project, newest activity first when the recent list is built. */
  projects: Project[];
  /** Every paper, so "continue reading" can be built from real reading positions. */
  papers: Paper[];
  now: number;
  onCreate: () => void;
  onOpenSelected: () => void;
  onOpenProject: (projectId: string) => void;
  onOpenReader: (paperId: string) => void;
  onImport: () => void;
  onLibrary: () => void;
}

/**
 * The workbench: where the reader left off, and the shortest path to the next thing.
 *
 * It is deliberately a two-column dashboard rather than a large centred greeting. Every row
 * here is a real project or a paper with a saved reading position; when there is nothing to
 * show, the panel says so and points at the action that would create it.
 */
export function HomeView({
  selected,
  projects,
  papers,
  now,
  onCreate,
  onOpenSelected,
  onOpenProject,
  onOpenReader,
  onImport,
  onLibrary,
}: HomeViewProps) {
  const recentPapers = useMemo(
    () =>
      papers
        .filter((paper) => paper.reading !== undefined)
        .sort((one, other) => (other.reading?.updatedAt ?? 0) - (one.reading?.updatedAt ?? 0))
        .slice(0, RECENT_LIMIT),
    [papers],
  );
  const recentProjects = useMemo(
    () =>
      [...projects].sort((one, other) => other.updatedAt - one.updatedAt).slice(0, RECENT_LIMIT),
    [projects],
  );
  /** Unread papers that have a file and no reading position: the honest "next up" list. */
  const queue = useMemo(
    () =>
      papers
        .filter(
          (paper) =>
            paperStatus(paper) === 'unread' &&
            paper.reading === undefined &&
            paper.pdf !== undefined,
        )
        .sort((one, other) => other.createdAt - one.createdAt)
        .slice(0, QUEUE_LIMIT),
    [papers],
  );
  const counts = useMemo(() => {
    const result = { unread: 0, reading: 0, done: 0 };
    for (const paper of papers) result[paperStatus(paper)] += 1;
    return result;
  }, [papers]);

  return (
    <section
      className="home"
      aria-label="首页"
      /* macOS：页面自身的空白（顶带、左右边距、内容间空隙）也是拖动区；'true' 只让
         点中 section 本体（padding/空白）时拖动，卡片、按钮等子元素不受影响。 */
      data-tauri-drag-region={isMacDesktop() ? 'true' : undefined}
    >
      {/* macOS：头部整行是拖动区（deep = 子树内任意位置可拖，按钮等可点击元素自动豁免）。 */}
      <header className="home-head" data-tauri-drag-region={isMacDesktop() ? 'deep' : undefined}>
        <h1 className="home-title">工作台</h1>

        <div className="home-actions">
          <button type="button" className="btn btn-primary" onClick={onCreate}>
            <Plus size={15} aria-hidden="true" />
            新建项目
          </button>
          <button type="button" className="btn" onClick={onImport}>
            <FileUp size={15} aria-hidden="true" />
            导入论文
          </button>
          <button type="button" className="btn btn-quiet" onClick={onLibrary}>
            <Library size={14} aria-hidden="true" />
            论文库
          </button>
          {selected !== null && (
            <button
              type="button"
              className="btn btn-quiet"
              title={selected.name}
              onClick={onOpenSelected}
            >
              <span className="btn-label">打开《{selected.name}》</span>
            </button>
          )}
        </div>
      </header>

      <div className="home-grid">
        <section className="home-panel" aria-labelledby="continue-title">
          <div className="home-panel-head">
            <h2 id="continue-title" className="home-panel-title">
              继续阅读
            </h2>
            {recentPapers.length > 0 && (
              <span className="home-panel-count">{recentPapers.length} 篇</span>
            )}
          </div>
          {recentPapers.length === 0 ? (
            <div className="home-empty">
              <BookOpen size={20} aria-hidden="true" />
              <p>{papers.length === 0 ? '暂无论文' : '暂无阅读记录'}</p>
              <button
                type="button"
                className="btn btn-quiet"
                onClick={papers.length === 0 ? onImport : onLibrary}
              >
                {papers.length === 0 ? '导入论文' : '打开论文库'}
                <ArrowRight size={13} aria-hidden="true" />
              </button>
            </div>
          ) : (
            <ul className="home-list">
              {recentPapers.map((paper) => (
                <li key={paper.id}>
                  <button
                    type="button"
                    className="home-row"
                    title={paper.title}
                    onClick={() => {
                      onOpenReader(paper.id);
                    }}
                  >
                    <span className="home-row-main">
                      <span className="home-row-title">{paper.title}</span>
                      <span className="home-row-meta">
                        {paper.reading === undefined
                          ? ''
                          : `第 ${String(paper.reading.page)} 页 · ${formatRelativeDay(
                              paper.reading.updatedAt,
                              now,
                            )}`}
                      </span>
                    </span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="home-panel" aria-labelledby="recent-projects-title">
          <div className="home-panel-head">
            <h2 id="recent-projects-title" className="home-panel-title">
              最近项目
            </h2>
            {recentProjects.length > 0 && (
              <span className="home-panel-count">{projects.length} 个</span>
            )}
          </div>
          {recentProjects.length === 0 ? (
            <div className="home-empty">
              <FolderOpen size={20} aria-hidden="true" />
              <p>暂无项目</p>
              <button type="button" className="btn btn-quiet" onClick={onCreate}>
                新建项目
                <ArrowRight size={13} aria-hidden="true" />
              </button>
            </div>
          ) : (
            <ul className="home-list">
              {recentProjects.map((project) => (
                <li key={project.id}>
                  <button
                    type="button"
                    className="home-row"
                    title={project.name}
                    onClick={() => {
                      onOpenProject(project.id);
                    }}
                  >
                    <span className="home-row-main">
                      <span className="home-row-title">{project.name}</span>
                      <span className="home-row-meta">
                        {formatRelativeDay(project.updatedAt, now)}
                      </span>
                    </span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="home-panel home-queue-panel" aria-labelledby="reading-queue-title">
          <div className="home-panel-head">
            <h2 id="reading-queue-title" className="home-panel-title">
              阅读队列
            </h2>
            {papers.length > 0 && (
              <span className="home-panel-count">
                {counts.reading} 在读 · {counts.unread} 未读 · {counts.done} 读完
              </span>
            )}
          </div>
          {queue.length === 0 ? (
            <div className="home-empty home-queue-empty">
              <ListTodo size={20} aria-hidden="true" />
              <p>暂无待读论文</p>
            </div>
          ) : (
            <ul className="home-list home-queue-list">
              {queue.map((paper) => {
                const meta = [
                  authorCredit(paper),
                  paper.year === undefined ? '' : String(paper.year),
                ]
                  .filter((part) => part !== '')
                  .join(' · ');
                return (
                  <li key={paper.id}>
                    <button
                      type="button"
                      className="home-row"
                      title={paper.title}
                      onClick={() => {
                        onOpenReader(paper.id);
                      }}
                    >
                      <span className="home-row-main">
                        <span className="home-row-title">{paper.title}</span>
                        {meta !== '' && <span className="home-row-meta">{meta}</span>}
                      </span>
                      <ArrowRight size={14} aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </section>
  );
}
