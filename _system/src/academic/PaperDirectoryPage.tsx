import {useEffect, useRef, useState} from 'react';
import type {Project} from '../../shared/types';
import NewProjectModal from '../components/NewProjectModal';
import ProjectLibrary, {type CreateMode} from '../components/ProjectLibrary';
import ZipProjectImport from '../components/ZipProjectImport';
import {subscribeWorkspaceEvents} from '../workspaceEvents';
import {portableWorkspace} from '../workspaceScope';
import type {PaperTopic} from './researchContext';

type Props = {
  projects: Project[];
  topics?: PaperTopic[];
  fallback: React.ReactNode;
  activeTopicId?: string;
  onNavigate: (path: string) => void;
  onRefresh: () => void;
  onPatched: (updated: Project) => void;
  notify: (message: string, error?: boolean) => void;
};

/** Listing papers must not open a document, create an editor session or change the last read file. */
export default function PaperDirectoryPage({projects,topics,activeTopicId,onNavigate,onRefresh,onPatched,notify,fallback}: Props) {
  const [mode, setMode] = useState<CreateMode | 'zip'>();
  const mounted = useRef(false);
  const latest = useRef(projects);
  useEffect(() => { latest.current = projects; }, [projects]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    let pending: number | undefined;
    const refreshSoon = () => {
      if (pending !== undefined) return;
      pending = window.setTimeout(() => {
        pending = undefined;
        onRefresh();
      }, 200);
    };
    const unsubscribe = subscribeWorkspaceEvents({
      reconnect: refreshSoon,
      message: event => {
        if (event.type === 'project.changed' ||
          (event.type === 'file.changed' && event.path?.startsWith('manuscript/') &&
            latest.current.some(p => p.id === event.projectId && p.targets.some(t => t.main === event.path)))) {
          refreshSoon();
        }
      },
    });
    return () => { unsubscribe(); window.clearTimeout(pending); };
  }, [onRefresh]);

  // Download this module alongside the topic index, but never offer creation in an unknown scope.
  if (!topics) return fallback;
  const open = (id: string) => onNavigate(`/papers/${encodeURIComponent(id)}/writing`);
  const currentTopic = portableWorkspace ? topics.find(t => t.id === activeTopicId && !t.archived)?.id : undefined;
  const close = () => setMode(undefined);
  const created = (paper: Project) => {
    if (!mounted.current) return;
    close();
    open(paper.id);
  };
  return <>
    <ProjectLibrary projects={projects} paperTopics={topics} activeTopicId={activeTopicId} loading={false}
      onOpen={open} onCreate={setMode} onUpload={() => setMode('zip')} onRefresh={() => { if (mounted.current) onRefresh(); }}
      onPatched={updated => { if (mounted.current) onPatched(updated); }} notify={notify}/>
    {mode === 'zip' ? <ZipProjectImport currentTopic={currentTopic} onClose={close} onCreated={created}/> :
      mode && <NewProjectModal currentTopic={currentTopic} initialMode={mode} notify={notify} onClose={close} onCreated={created}/>}
  </>;
}
