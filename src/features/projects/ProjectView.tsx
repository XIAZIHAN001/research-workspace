import { FileUp, Library, Pencil, SquareArrowOutUpRight, Unlink } from 'lucide-react';
import type { Annotation } from '../../domain/annotation';
import type { Paper } from '../../domain/papers';
import type { Project } from '../../domain/project';
import { isMacDesktop } from '../../services/desktop/platform';
import { KnowledgeView } from '../knowledge/KnowledgeView';
import type { KnowledgeApi } from '../knowledge/useKnowledgeApi';
import { PaperRow } from '../papers/PaperRow';

interface ProjectViewProps {
  project: Project;
  /** The knowledge-base registry, for resolving the papers this project references. */
  papers: Record<string, Paper>;
  /** Every annotation in the workspace; the knowledge view filters them to this project. */
  annotations: readonly Annotation[];
  knowledge: KnowledgeApi;
  /** Every project, so a concept can be seen and shared across them. */
  projects: readonly Project[];
  /** Which half of the page is showing. Kept above the reader so a return lands where you were. */
  zone: 'papers' | 'knowledge';
  onZoneChange: (zone: 'papers' | 'knowledge') => void;
  knowledgeMode: 'list' | 'graph';
  knowledgeSelectedId: string | null;
  onKnowledgeMode: (mode: 'list' | 'graph') => void;
  onKnowledgeSelect: (id: string | null) => void;
  onOpenProject: (projectId: string) => void;
  /** `focus` takes the reader straight to a quotation — used by a concept's evidence. */
  onOpenReader: (paperId: string, focus?: { page: number; quote: string }) => void;
  /** Attach or replace the PDF of a paper. */
  onImportFile: (paperId: string) => void;
  onEditPaper: (paperId: string) => void;
  onUnlinkPaper: (paperId: string) => void;
  /** Import a new paper (with a PDF) into this project. */
  onImportNew: () => void;
  /** Pick an existing paper from the library and add it here. */
  onLinkFromLibrary: () => void;
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' });

/** A title longer than this is set smaller, so a full paper title does not fill the page. */
const LONG_TITLE = 40;

/**
 * A project page: the paper the project is built around, the papers linked to it, and the
 * way into the reader. Reading is the point of the page; everything else is in service of it.
 */
export function ProjectView({
  project,
  papers,
  annotations,
  knowledge,
  projects,
  zone,
  onZoneChange,
  knowledgeMode,
  knowledgeSelectedId,
  onKnowledgeMode,
  onKnowledgeSelect,
  onOpenProject,
  onOpenReader,
  onImportFile,
  onEditPaper,
  onUnlinkPaper,
  onImportNew,
  onLinkFromLibrary,
}: ProjectViewProps) {
  const corePaper = papers[project.corePaperId] ?? null;
  const related = project.relatedPaperIds
    .map((paperId) => papers[paperId])
    .filter((paper): paper is Paper => paper !== undefined);

  return (
    <article
      className="project"
      aria-labelledby="project-title"
      /* macOS：页面空白带也是拖动区（'true' 只作用于 article 本体的 padding/空隙）。 */
      data-tauri-drag-region={isMacDesktop() ? 'true' : undefined}
    >
      {/* macOS：标题即拖动区。 */}
      <h1
        id="project-title"
        className="project-title"
        data-long={Array.from(project.name).length > LONG_TITLE}
        data-tauri-drag-region={isMacDesktop() ? 'deep' : undefined}
      >
        {project.name}
      </h1>

      <div className="project-modes" role="group" aria-label="项目内容">
        <button
          type="button"
          className="chip"
          aria-pressed={zone === 'papers'}
          onClick={() => {
            onZoneChange('papers');
          }}
        >
          文献
        </button>
        <button
          type="button"
          className="chip"
          aria-pressed={zone === 'knowledge'}
          onClick={() => {
            onZoneChange('knowledge');
          }}
        >
          知识
        </button>
      </div>

      {zone === 'knowledge' ? (
        <KnowledgeView
          project={project}
          papers={papers}
          annotations={annotations}
          projects={projects}
          api={knowledge}
          mode={knowledgeMode}
          selectedId={knowledgeSelectedId}
          onModeChange={onKnowledgeMode}
          onSelect={onKnowledgeSelect}
          onOpenProject={onOpenProject}
          onOpenReader={onOpenReader}
        />
      ) : (
        <>
          <section className="project-section" aria-labelledby="core-paper-heading">
            <div className="section-head">
              <h2 id="core-paper-heading" className="section-title">
                核心论文
              </h2>
              <button type="button" className="btn btn-quiet" onClick={onLinkFromLibrary}>
                <Library size={14} aria-hidden="true" />
                从论文库关联
              </button>
            </div>
            {corePaper === null ? (
              <p className="project-note">这篇论文的记录已经不在了，可以重新导入一份 PDF。</p>
            ) : (
              <PaperRow paper={corePaper}>
                {corePaper.pdf !== undefined && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      onOpenReader(corePaper.id);
                    }}
                  >
                    <SquareArrowOutUpRight size={14} aria-hidden="true" />
                    阅读
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-quiet"
                  onClick={() => {
                    onImportFile(corePaper.id);
                  }}
                >
                  <FileUp size={14} aria-hidden="true" />
                  {corePaper.pdf === undefined ? '导入 PDF' : '替换 PDF'}
                </button>
                <button
                  type="button"
                  className="btn btn-quiet"
                  onClick={() => {
                    onEditPaper(corePaper.id);
                  }}
                >
                  <Pencil size={14} aria-hidden="true" />
                  编辑
                </button>
              </PaperRow>
            )}
          </section>

          <section className="project-section" aria-labelledby="related-heading">
            <div className="section-head">
              <h2 id="related-heading" className="section-title">
                关联论文
              </h2>
              <span className="section-count">{related.length} 篇</span>
              <button type="button" className="btn btn-quiet" onClick={onImportNew}>
                <FileUp size={14} aria-hidden="true" />
                导入新论文
              </button>
            </div>
            {related.length === 0 ? (
              <p className="project-note">暂无关联论文</p>
            ) : (
              <ul className="paper-list">
                {related.map((paper) => (
                  <li key={paper.id}>
                    <PaperRow paper={paper}>
                      {paper.pdf !== undefined && (
                        <button
                          type="button"
                          className="btn btn-quiet"
                          onClick={() => {
                            onOpenReader(paper.id);
                          }}
                        >
                          <SquareArrowOutUpRight size={14} aria-hidden="true" />
                          阅读
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-quiet"
                        onClick={() => {
                          onImportFile(paper.id);
                        }}
                      >
                        <FileUp size={14} aria-hidden="true" />
                        {paper.pdf === undefined ? '导入 PDF' : '替换 PDF'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-quiet"
                        onClick={() => {
                          onUnlinkPaper(paper.id);
                        }}
                      >
                        <Unlink size={14} aria-hidden="true" />
                        移出项目
                      </button>
                    </PaperRow>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <dl className="facts">
            <div>
              <dt>创建于</dt>
              <dd>{dateFormat.format(project.createdAt)}</dd>
            </div>
          </dl>
        </>
      )}
    </article>
  );
}
