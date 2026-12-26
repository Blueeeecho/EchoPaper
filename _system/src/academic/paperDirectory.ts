import type {Project} from '../../shared/types';
import type {PaperTopic} from './researchContext';

export type PaperListScope = 'all' | 'archived' | 'trash';

/** Membership is independent of publication stage, archive status and trash. */
export function paperDirectory(papers: readonly Project[], topics: readonly PaperTopic[] | undefined, topicId?: string) {
  const byPaper = new Map<string, PaperTopic[]>();
  const active = topics?.filter(topic => !topic.archived);
  for (const topic of active ?? []) {
    for (const id of new Set(topic.paperIds)) {
      const linked = byPaper.get(id);
      if (linked) linked.push(topic);
      else byPaper.set(id, [topic]);
    }
  }
  const topic = active?.find(item => item.id === topicId);
  // No links or a missing topic should produce an empty scoped directory.
  const included = topicId ? new Set(topic?.paperIds) : undefined;
  const groups: Record<PaperListScope, Project[]> = {all: [], archived: [], trash: []};
  for (const paper of papers) {
    if (included && !included.has(paper.id)) continue;
    groups[paper.trashed ? 'trash' : paper.archived ? 'archived' : 'all'].push(paper);
  }
  return {groups, byPaper, topic};
}

export function paperRows(papers: readonly Project[], byPaper: ReadonlyMap<string, PaperTopic[]>, stage: string, query: string, sort: string) {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const updated = (p: Project) => p.lastEditedAt || p.updatedAt;
  return papers.filter(p => {
    if (stage !== 'all' && stage !== p.stage) return false;
    if (!words.length) return true;
    const text = [
      p.title, p.id, p.venue, ...p.targets.map(target => target.main),
      ...(byPaper.get(p.id) ?? []).map(t => t.title),
    ].join(' ').toLocaleLowerCase();
    return words.every(word => text.includes(word));
  }).sort((a,b) => sort === 'name' ? a.title.localeCompare(b.title, 'zh-CN') : updated(b).localeCompare(updated(a)));
}
