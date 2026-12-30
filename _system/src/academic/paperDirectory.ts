import {projectDisplayTitle, type Project} from '../../shared/types';
import type {PaperTopic} from './researchContext';

export type PaperListScope = 'current' | 'archived' | 'trash';
export const paperUpdated = (paper: Project) => paper.lastEditedAt || paper.updatedAt;

/** Build every list and its counts from the same set of topic associations. */
export function paperDirectory(projects: readonly Project[], topics: readonly PaperTopic[] | undefined, topicId?: string) {
  const byPaper = new Map<string, PaperTopic[]>();
  const live = topics?.filter(topic => !topic.archived);
  for (const topic of live ?? []) {
    for (const id of new Set(topic.paperIds)) {
      const linked = byPaper.get(id);
      if (linked) linked.push(topic);
      else byPaper.set(id, [topic]);
    }
  }
  const topic = live?.find(item => item.id === topicId);
  // An empty or unavailable topic must never turn into an unfiltered list.
  const included = topicId ? new Set(topic?.paperIds) : undefined;
  const groups: Record<PaperListScope, Project[]> = {current: [], archived: [], trash: []};
  for (const project of projects) {
    if (included && !included.has(project.id)) continue;
    const scope = project.trashed ? 'trash' : project.archived ? 'archived' : 'current';
    groups[scope].push(project);
  }
  return {groups, byPaper, topic};
}

export function paperRows(papers: readonly Project[], byPaper: ReadonlyMap<string, PaperTopic[]>, stage: string, query: string, sort: string) {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return papers.filter(project => {
    if (stage !== 'all' && stage !== project.stage) return false;
    if (!words.length) return true;
    const text = [
      project.title, project.manuscriptTitle, project.id, project.venue,
      ...project.targets.map(target => target.main),
      ...(byPaper.get(project.id) ?? []).map(topic => topic.title),
    ].join(' ').toLocaleLowerCase();
    return words.every(word => text.includes(word));
  }).sort((a,b) => sort === 'name'
    ? projectDisplayTitle(a).localeCompare(projectDisplayTitle(b), 'zh-CN')
    : paperUpdated(b).localeCompare(paperUpdated(a)));
}
