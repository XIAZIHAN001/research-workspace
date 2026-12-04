import { PROJECTS_STORAGE_KEY } from '../app/config';
import { readStoredRev, serializeProjects } from '../domain/migrate';
import { workspaceAccess } from './workspaceAccess';
import { projectsReducer, type ProjectsAction, type ProjectsState } from '../domain/projectsState';
import {
  defaultStore,
  loadProjects,
  loadProjectsWithReport,
  readItem,
  writeItem,
  type KeyValueStore,
  type LoadIssue,
} from './storage';

export interface ProjectsSnapshot {
  state: ProjectsState;
  /** False after a write failed. The in-memory state is still right, but would be lost on exit. */
  persisted: boolean;
  /** Why the stored payload is not in use, or null after a clean load. */
  issue: LoadIssue | null;
}

/**
 * External store for useSyncExternalStore. Persistence happens inside `dispatch`
 * (an event), not in a render effect, so there is no render-time side effect to guard.
 */
export interface ProjectsStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => ProjectsSnapshot;
  dispatch: (action: ProjectsAction) => void;
}

export function createProjectsStore(storage: KeyValueStore | null = defaultStore()): ProjectsStore {
  const loaded = loadProjectsWithReport(storage);
  // When the payload behind `issue` could not be copied aside, the live key holds the only
  // copy of it. The session keeps working in memory, but writing over that copy would
  // destroy data the user may still recover, so persistence is off until a reload clears
  // the condition (for example after freeing storage space).
  const writesBlocked = loaded.recoveryCopy === 'failed';

  /**
   * The persistence revision this session believes is on disk.
   *
   * Every write stores `rev` in the envelope and advances it. Before writing, the stored
   * revision is compared against this one: a mismatch means another tab (or a restore) changed
   * storage underneath us, and writing our whole snapshot back would silently erase their work
   * — the classic two-tab lost update. Instead the latest stored state is re-read and the same
   * action is applied on top of it — an event replay, not a merge guess — and that result is
   * what gets written. A payload without `rev` reads as 0, so data written by anything other
   * than this compare-and-write loop is always treated as "changed underneath us".
   */
  let lastRev = readStoredRev(readItem(PROJECTS_STORAGE_KEY, storage) ?? '');

  const listeners = new Set<() => void>();
  let snapshot: ProjectsSnapshot = {
    state: loaded.state,
    persisted: loaded.persisted,
    issue: loaded.issue,
  };

  /** Writes `state` at `rev + 1`; returns false when the write did not land. */
  const writeNext = (state: ProjectsState, rev: number): boolean =>
    writeItem(PROJECTS_STORAGE_KEY, serializeProjects(state, rev + 1), storage);

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    dispatch: (action) => {
      if (!workspaceAccess.canWrite()) {
        snapshot = { ...snapshot, persisted: false };
        for (const notify of listeners) notify();
        return;
      }
      const state = projectsReducer(snapshot.state, action);
      if (state === snapshot.state) return;

      let next = state;
      let persisted = false;
      if (writesBlocked) {
        // The live key holds an unrecoverable original; persistence stays off.
      } else {
        const storedRev = readStoredRev(readItem(PROJECTS_STORAGE_KEY, storage) ?? '');
        if (storedRev !== lastRev) {
          // Someone else wrote since we last did: replay this action on their data.
          const fresh = loadProjects(storage);
          const reapplied = projectsReducer(fresh, action);
          if (reapplied === fresh) {
            next = fresh;
            persisted = true;
            lastRev = storedRev;
          } else {
            persisted = writeNext(reapplied, storedRev);
            // A failed write leaves the stored revision untouched, so the next dispatch
            // compares against what is actually on disk rather than what we hoped to write.
            if (persisted) {
              next = reapplied;
              lastRev = storedRev + 1;
            }
          }
        } else {
          persisted = writeNext(state, storedRev);
          if (persisted) lastRev = storedRev + 1;
        }
      }

      snapshot = { state: next, persisted, issue: snapshot.issue };
      listeners.forEach((notify) => {
        notify();
      });
    },
  };
}
