import type {Resource} from '../../shared/workspace-types';

const shortNames = new Map([
 ['international conference on machine learning','ICML'],
 ['international conference on learning representations','ICLR'],
 ['neural information processing systems','NeurIPS'],
 ['advances in neural information processing systems','NeurIPS'],
 ['conference on neural information processing systems','NeurIPS'],
 ['conference on empirical methods in natural language processing (emnlp)','EMNLP'],
 ['conference on empirical methods in natural language processing','EMNLP'],
 ['findings of the association for computational linguistics: acl (findings of acl)','ACL Findings'],
]);

/** Presentation only. Keep the original venue in the catalog and on hover. */
export function publication(resource:Resource){
 const venue=(resource.bib?.venue||resource.venue||'').trim();
 const year=String(resource.bib?.year||resource.year||'').trim();
 const suffix=year&&venue.endsWith(' '+year);
 const name=suffix?venue.slice(0,-year.length).trim():venue===year?'':venue;
 const version=!name&&!year?resource.name.match(/\d{4}\.\d{4,5}v\d+/)?.[0]:undefined;
 const label=shortNames.get(name.toLowerCase())||name||(version?'arXiv '+version:'');
 const full=[name||label,year].filter(Boolean).join(' ');
 const preprint=resource.bib?.venueStatus==='preprint'||/^(?:arXiv|Preprint)\b/i.test(label);
 return {label,year,full,preprint};
}

export function PublicationBadge({value}:{value:ReturnType<typeof publication>}){
 if(!value.full)return null;
 return <span className={'ep-publication'+(value.preprint?' is-preprint':'')} title={value.full}>
  {value.label&&<span className="ep-publication-name">{value.label}</span>}
  {value.label&&value.year?' ':null}{value.year}
 </span>;
}
