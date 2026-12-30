import type {ConferenceEdition,ConferenceRound} from '../../shared/conference-types.ts';
import type {Project} from '../../shared/types.ts';
import {formatDeadlineLocal,validateDeadlineConfiguration} from '../../shared/deadline.ts';
export type WatchRank='A'|'B'|'C';
export interface WatchPin {id:string;label:string}
export interface WatchPreferences {ranks:WatchRank[];pinned:WatchPin[]}
export const WATCH_STORAGE_KEY='echopaper:conference-watch:v1';
export function normaliseWatchPreferences(value:unknown):WatchPreferences {
 const v=value&&typeof value==='object'?value as Record<string,unknown>:{};
 const ranks:WatchRank[]=Array.isArray(v.ranks)?(['A','B','C'] as WatchRank[]).filter(r=>v.ranks instanceof Array&&v.ranks.includes(r)):['A','B','C'];
 const pinned:WatchPin[]=[],seen=new Set<string>();
 if(Array.isArray(v.pinned))for(const p of v.pinned.slice(0,1000)){if(p&&typeof p.id==='string'&&p.id.length>0&&p.id.length<=200&&typeof p.label==='string'&&!seen.has(p.id)){seen.add(p.id);pinned.push({id:p.id,label:p.label.slice(0,220)});}}
 return{ranks,pinned};
}
export function safeConferenceUrl(value?:string):string|undefined {try{const url=new URL(value||'');if(['http:','https:'].includes(url.protocol)&&!url.username&&!url.password)return url.href;}catch{} }
export type AbstractStatus='open'|'closed'|'unknown';
function prerequisite(round:ConferenceRound,now:number):AbstractStatus {
 if(round.abstractDeadlineAt){const at=Date.parse(round.abstractDeadlineAt);return Number.isFinite(at)?at>now?'open':'closed':'unknown';}
 return round.rawAbstractDeadline?'unknown':'open';
}
export type SubmissionPaper=Pick<Project,'id'|'venue'|'deadlineSource'|'archived'|'trashed'|'deadlineAt'|'deadlineTimezone'> & Partial<Pick<Project,'stage'|'deadline'>>;
export interface WatchEntry {edition:ConferenceEdition;round:ConferenceRound;pinned:boolean;prerequisite:AbstractStatus;submissionPaperIds:string[]}
export function buildConferenceEntries(editions:ConferenceEdition[],preferences:WatchPreferences,now:number,query='',papers:SubmissionPaper[]=[]) {
 const pins=new Set(preferences.pinned.map(p=>p.id)),entries:WatchEntry[]=[],available=new Set<string>();
 const tokens=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
 for(const edition of editions){
  const rounds=edition.rounds.filter(r=>r.deadlineAt&&r.deadlineTimezone&&Number.isFinite(Date.parse(r.deadlineAt))&&Date.parse(r.deadlineAt)>now).sort((a,b)=>Date.parse(a.deadlineAt!)-Date.parse(b.deadlineAt!)||a.id.localeCompare(b.id));
  const linked=papers.filter(p=>!p.archived&&!p.trashed&&(p.deadlineSource?.conferenceId===edition.id||!p.deadlineSource?.conferenceId&&p.venue?.trim().toLowerCase()===`${edition.title} ${edition.year}`.toLowerCase()));
  const pinned=pins.has(edition.id)||linked.length>0;
  const round=rounds.find(r=>linked.some(p=>p.deadlineSource?.roundId===r.id))||rounds[0];if(!round)continue;available.add(edition.id);
  // A named search queries the source across grades; grade chips filter the feed.
  if(!pinned&&!tokens.length&&!preferences.ranks.includes(edition.ccf?.toUpperCase() as WatchRank))continue;
  const text=`${edition.title} ${edition.year} ${edition.description} ${edition.id}`.toLowerCase();if(!tokens.every(t=>text.includes(t)))continue;
  entries.push({edition,round,pinned,prerequisite:prerequisite(round,now),submissionPaperIds:linked.map(p=>p.id)});
 }
 entries.sort((a,b)=>Number(b.submissionPaperIds.length>0)-Number(a.submissionPaperIds.length>0)||Number(b.pinned)-Number(a.pinned)||Date.parse(a.round.deadlineAt!)-Date.parse(b.round.deadlineAt!)||a.edition.title.localeCompare(b.edition.title)||a.edition.id.localeCompare(b.edition.id));
 return{entries,hiddenPinned:preferences.pinned.filter(p=>!available.has(p.id))};
}

// Reuse overview pins and card data. Editing a conference feed must not silently
// move a paper to a later round or replace a manually corrected deadline.
export function buildWritingEntries(editions:ConferenceEdition[],preferences:WatchPreferences,now:number,papers:SubmissionPaper[]) {
 const active=papers.filter(p=>!p.archived&&!p.trashed&&(!p.stage||p.stage==='writing'));
 const byVenue=(p:SubmissionPaper)=>editions.find(c=>p.deadlineSource?.conferenceId
   ? c.id===p.deadlineSource.conferenceId
   : `${c.title} ${c.year}`.toLowerCase()===p.venue.trim().toLowerCase());
 const groups=new Map<string,WatchEntry>();
 for(const p of active){
  const edition=byVenue(p);
  const saved=p.deadlineSource;
  const selection=edition?.rounds.find(r=>r.id===saved?.roundId);
  const selectedTime=!!(p.deadlineAt||p.deadlineTimezone||p.deadline);
  // Never infer the intended round from its position in a multi-round feed.
  const candidate=selection||(!saved&&edition?.rounds.length===1?edition.rounds[0]:undefined);
  let at:string,zone:string;
  try {
   const value=validateDeadlineConfiguration(selectedTime?p.deadlineAt:candidate?.deadlineAt,
     selectedTime?p.deadlineTimezone:candidate?.deadlineTimezone);
   at=value.deadlineAt;zone=value.deadlineTimezone;
  } catch { continue; }
  if(Date.parse(at)<=now)continue;
  const venue=p.venue.trim(),year=edition?.year||saved?.year||Number(venue.match(/\b(20\d{2})$/)?.[1]);
  if(!year||(!edition&&!venue))continue;
  const id=edition?.id||saved?.conferenceId||venue.toLowerCase();
  const match=selection||edition?.rounds.find(r=>Date.parse(r.deadlineAt||'')===Date.parse(at));
  const key=JSON.stringify([id,match?.id||saved?.roundId,at]);
  const group=groups.get(key);
  if(group){group.submissionPaperIds.push(p.id);continue;}
  const round:ConferenceRound=match&&Date.parse(match.deadlineAt||'')===Date.parse(at)?match:{
   id:saved?.roundId||id,label:match?.label||'项目设置',deadlineAt:at,deadlineTimezone:zone,
   sourceTimezone:zone,rawDeadline:formatDeadlineLocal(at,zone).replace('T',' '),
   notes:['按论文项目保存的正文截止时间倒计时。',...(saved?.notes?[saved.notes]:[])],
  };
  const card:ConferenceEdition=edition||{id,year,title:venue.replace(/\s*20\d{2}$/,''),
    description:venue,officialUrl:saved?.officialUrl,rounds:[round]};
  groups.set(key,{edition:card,round,pinned:true,prerequisite:match?prerequisite(match,now):'unknown',submissionPaperIds:[p.id]});
 }
 const targets=[...groups.values()].sort((a,b)=>Date.parse(a.round.deadlineAt!)-Date.parse(b.round.deadlineAt!));
 const pinned=buildConferenceEntries(editions,{...preferences,ranks:[]},now).entries;
 return [...targets,...pinned.filter(pin=>!targets.some(t=>t.edition.id===pin.edition.id))];
}
