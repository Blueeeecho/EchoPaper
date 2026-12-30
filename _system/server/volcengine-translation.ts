import {createHash,createHmac} from 'node:crypto';
import {HttpError} from './security';
import {translationServicePreset} from '../shared/translation-services';

const origin=translationServicePreset('volcengine-translate')!.baseUrl;
const host=new URL(origin).host;
const query='Action=TranslateText&Version=2020-06-01';
const sha256=(text:string)=>createHash('sha256').update(text,'utf8').digest('hex');
const hmac=(key:string|Buffer,text:string)=>createHmac('sha256',key).update(text,'utf8').digest();

// Both values travel together through the existing credential store. Neither is provider metadata.
export function volcengineCredential(value:string){
 const match=/^([A-Za-z0-9_-]+):([!-~]+)$/.exec(value);
 if(!match||match[2].includes(':'))throw new HttpError(400,'请分别填写火山引擎的 Access Key ID 和 Secret Access Key。');
 return {id:match[1],secret:match[2]};
}

/** Volcengine OpenAPI V4. Sign the same UTF-8 bytes that fetch sends. */
export function volcengineRequest(key:string,text:string,from:'auto'|'zh-CN'|'en',to:'zh-CN'|'en',now=new Date()){
 const {id,secret}=volcengineCredential(key);
 const body=JSON.stringify({
  ...(from==='auto'?{}:{SourceLanguage:from==='zh-CN'?'zh':'en'}),
  TargetLanguage:to==='zh-CN'?'zh':'en',TextList:[text],
 });
 const stamp=now.toISOString().replace(/[:-]|\.\d{3}/g,''),date=stamp.slice(0,8);
 const scope=date+'/cn-north-1/translate/request';
 const signed='host;x-date';
 const canonical=['POST','/',query,'host:'+host+'\nx-date:'+stamp+'\n',signed,sha256(body)].join('\n');
 const stringToSign=['HMAC-SHA256',stamp,scope,sha256(canonical)].join('\n');
 const signingKey=hmac(hmac(hmac(hmac(secret,date),'cn-north-1'),'translate'),'request');
 const signature=hmac(signingKey,stringToSign).toString('hex');
 const authorization=`HMAC-SHA256 Credential=${id}/${scope}, SignedHeaders=${signed}, Signature=${signature}`;
 return {url:origin+'/?'+query,headers:{'Content-Type':'application/json','X-Date':stamp,Authorization:authorization},body};
}
