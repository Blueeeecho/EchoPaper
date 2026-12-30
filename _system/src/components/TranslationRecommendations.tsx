import {ArrowRight,Plus} from 'lucide-react';
import type {PublicRegistry,TranslationServiceKind} from '../../shared/model-providers';
import {recommendedTranslationPresets,serviceReviewDate,translationSetups} from '../serviceSetup';
import {ServiceLinks} from './ServiceSetupGuide';

interface Props {
 existing:ReadonlyMap<string,PublicRegistry['providers'][number]>;
 open:(id:string)=>void;
 add:(kind:TranslationServiceKind)=>void;
}

export default function TranslationRecommendations({existing,open,add}:Props){
 return <>
  <div className="settings-section-heading">
   <h3>推荐翻译服务</h3>
   <p>国内服务 · 按预设模型或接口列出免费条件 · {serviceReviewDate} 核验</p>
  </div>
  <div className="translation-recommendations">
   {recommendedTranslationPresets.map(kind=>{
    const guide=translationSetups[kind],connection=existing.get(kind);
    return <article key={kind}>
     <div>
      <h4>{guide.label}</h4>
      <strong>{guide.allowance?.quota}</strong>
      <p>{guide.allowance?.conditions}</p>
      <ServiceLinks guide={guide} compact/>
     </div>
     <button className="button" type="button" aria-label={(connection?'打开现有连接：':'配置：')+guide.label}
      onClick={()=>connection?open(connection.id):add(kind)}>
      {connection?<>{connection.configured?'查看连接':'继续配置'}<ArrowRight size={14}/></>:<><Plus size={14}/>快速配置</>}
     </button>
    </article>;
   })}
  </div>
  <p className="service-catalog-note">申请链接在新标签页打开。保存连接后，点击「加入翻译来源」才会启用新来源。</p>
 </>;
}
