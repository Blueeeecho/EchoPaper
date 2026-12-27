import {FlaskConical, Lightbulb, PenLine} from 'lucide-react';
import {RESEARCH_STAGES, visibleResearchStage, type ResearchStage} from '../../shared/workspace-types';

const icons = {ideation: Lightbulb, experiments: FlaskConical, writing: PenLine};

export default function ResearchStageLabel({stage}: {stage?: ResearchStage}) {
  const key = stage && visibleResearchStage(stage);
  const Icon = key && icons[key];
  return <span className="research-stage-label" data-stage={key}>
    {Icon && <Icon size={14} aria-hidden="true"/>}
    {key ? RESEARCH_STAGES[key] : '未标注阶段'}
  </span>;
}
