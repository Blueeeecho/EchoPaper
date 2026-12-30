import test from 'node:test';
import assert from 'node:assert/strict';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {TRANSLATION_SERVICES,translationServicePreset} from '../shared/translation-services';
import {DEFAULT_QUOTA,PARSE_ENGINES} from '../server/workspace/document-layout';
import {ocrSetups,recommendedTranslationPresets,serviceReviewDate,translationSetups} from '../src/serviceSetup';
import TranslationRecommendations from '../src/components/TranslationRecommendations';
import ServiceSetupGuide from '../src/components/ServiceSetupGuide';
import OcrSettings from '../src/components/OcrSettings';

const failOnAction=()=>assert.fail('Opening settings must not create or enable connections');
test('the five recommended translations have implemented adapters, scoped allowances and public links',()=>{
 assert.deepEqual(recommendedTranslationPresets,['zhipu-translate','siliconflow-translate','bilibili-translate','niutrans','volcengine-translate']);
 assert.deepEqual(TRANSLATION_SERVICES.filter(s=>s.credentials==='public').map(s=>s.kind),['bilibili-translate']);
 const html=renderToStaticMarkup(createElement(TranslationRecommendations,{existing:new Map(),open:failOnAction,add:failOnAction}));
 assert.equal(html.match(/<article>/g)?.length,5);
 assert.ok(html.includes(serviceReviewDate));
 for(const kind of recommendedTranslationPresets){
  const setup=translationSetups[kind],preset=translationServicePreset(kind)!;
  assert.ok(setup.allowance&&setup.allowance.quota===preset.quota);
  assert.ok(html.includes(setup.label)&&html.includes(preset.quota)&&html.includes(preset.url));
  if(preset.credentials!=='public')assert.ok(setup.account?.startsWith('https://')&&html.includes(setup.account));
  assert.ok(setup.docs?.startsWith('https://'));
 }
 assert.match(html,/免费 · 免密钥/);assert.match(html,/20 万字符 \/ 日/);assert.match(html,/200 万字符 \/ 月/);
 assert.ok(!html.includes('无限免费'));
 const different=renderToStaticMarkup(createElement(ServiceSetupGuide,{guide:translationSetups['siliconflow-translate'],presetMatches:false}));
 assert.ok(!different.includes('Hunyuan-MT-7B 免费'));assert.match(different,/单独核对价格/);
});

test('OCR settings recommend the actual Baidu parser and keep the selected AI Studio engine',()=>{
 const engines=PARSE_ENGINES.map(e=>e.id);
 assert.deepEqual(Object.keys(ocrSetups),engines);
 assert.ok(PARSE_ENGINES[0].path.includes('unlimited-ocr-parser'));
 const render=(initialEngine?:keyof typeof ocrSetups)=>renderToStaticMarkup(createElement(OcrSettings,{initialEngine,onDirty:failOnAction,onBusy:failOnAction}));
 const baidu=render(),paddle=render('aistudio-vl');
 assert.ok(baidu.includes(ocrSetups['unlimited-ocr'].account));
 assert.match(baidu,/实名认证的新用户/);assert.match(baidu,/未找到独立接入方式/);
 assert.ok(baidu.includes(DEFAULT_QUOTA['unlimited-ocr'].toLocaleString('en-US')+' 页 / 月'));
 assert.ok(paddle.includes(ocrSetups['aistudio-vl'].account));
 assert.match(paddle,/AI Studio Access Token/);assert.ok(!paddle.includes('百度智能云 OCR 密钥'));
});
