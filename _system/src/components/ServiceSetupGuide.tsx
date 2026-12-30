import {ArrowUpRight,BookOpen} from 'lucide-react';
import {serviceReviewDate,type ServiceSetup} from '../serviceSetup';

export function ServiceLinks({guide,compact=false}:{guide:ServiceSetup;compact?:boolean}){
 return <div className="service-setup-links">
  {guide.account&&<a href={guide.account} target="_blank" rel="noopener noreferrer">{guide.accountLabel||'注册 / 登录官方平台'} <ArrowUpRight size={13}/></a>}
  {guide.credentialsPage&&<a href={guide.credentialsPage} target="_blank" rel="noopener noreferrer">密钥管理 <ArrowUpRight size={13}/></a>}
  {guide.allowance&&<a aria-label={guide.label+' 官方额度说明'} href={guide.allowance.url} target="_blank" rel="noopener noreferrer">额度说明 <ArrowUpRight size={13}/></a>}
  {(!compact||!guide.account)&&guide.docs&&<a href={guide.docs} target="_blank" rel="noopener noreferrer">官方接入指引 <ArrowUpRight size={13}/></a>}
 </div>;
}

export default function ServiceSetupGuide({guide,presetMatches=true}:{guide:ServiceSetup;presetMatches?:boolean}){
 const offer=guide.allowance;
 return <div className="service-setup-guide">
  <div className="service-setup-guide-heading"><BookOpen size={15}/><strong>{guide.account?'注册与获取凭据':'接入说明'}</strong>{guide.badge&&<span>{guide.badge}</span>}</div>
  {offer&&<p className="service-allowance">
   {presetMatches?<><strong>{offer.quota}</strong> · {offer.conditions}</>:<>当前模型或地址与预设不同，请单独核对价格和权限。</>}
  </p>}
  <ol>{guide.steps.map(step=><li key={step}>{step}</li>)}</ol>
  <ServiceLinks guide={guide}/>
  {offer&&<small>官方规则核验于 {serviceReviewDate} · 个人剩余额度请在服务商控制台查看</small>}
 </div>;
}
