import { requestHostTask } from '../hostHandoff';
import {pluginMode} from '../workbenchMode';
import { useState } from 'react';
import { AlertTriangle, Download, ExternalLink, ListPlus, Search } from 'lucide-react';
import type { BatchImportItemResult, LiteratureSearchPaper, LiteratureSearchResult, LiteratureSource } from '../../shared/literature-types';
import type { LiteratureImportResult, PdfImportResult, ResearchTopic, Resource } from '../../shared/workspace-types';
import { api, json } from '../api';

const SOURCES: Array<{ id: LiteratureSource; label: string }> = [
  { id: 'all', label: '综合（全源）' },
  { id: 'openalex', label: 'OpenAlex' },
  { id: 'arxiv', label: 'arXiv' },
  { id: 'crossref', label: 'Crossref' },
  { id: 'dblp', label: 'DBLP' },
];

export default function LiteratureSearchPane({
  topic,
  disabled,
  onImported,
  onError,
  onStatus,
  onOpen,
}: {
  topic?: ResearchTopic;
  disabled?: boolean;
  onImported: () => Promise<void>;
  onError: (message: string) => void;
  onOpen?: (resource:Resource)=>void;
  onStatus?: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [source, setSource] = useState<LiteratureSource>('all');
  const [batchMode, setBatchMode] = useState(false);
  const [batchText, setBatchText] = useState('');
  const [batchResults, setBatchResults] = useState<BatchImportItemResult[]>([]);
  const [results, setResults] = useState<LiteratureSearchPaper[]>([]);
  const [searchWarnings, setSearchWarnings] = useState<string[]>([]);
  const [localMessage, setLocalMessage] = useState('');
  const [saved,setSaved]=useState<Record<string,Resource>>({});
  const [failure,setFailure]=useState('');
  const [searched, setSearched] = useState(false);

  const report = (msg: string) => {
    setLocalMessage(msg);
    onStatus?.(msg);
  };

  function handOffSearch() {
    const question=query.trim();
    if(!question)return;
    const task=[
      '请为以下问题整理可在 EchoPaper 中使用的英文文献检索词。',
      ...(topic ? ['课题：'+topic.title+'（'+topic.id+'）'] : []),
      '检索来源：'+(SOURCES.find(item=>item.id===source)?.label??source),
      '研究问题：'+question,
      '按概念整理关键词和可用同义词。区分检索建议与已有证据。如果列举论文，仅引用可核验的来源。将建议回复到本会话。'
    ].join('\n');
    requestHostTask({kind:'search',text:task});
  }

  async function search(model: boolean) {
    if (!query.trim()) return;
    setBusy(true); setFailure('');report(''); setResults([]); setSearchWarnings([]); setSearched(false);
    try {
      let keywords = query.trim();
      if (model && !pluginMode) {
        report('模型正在整理检索词…');
        const res = await api<{ query: string }>('/api/workspace/literature/query', json('POST', { question: query }));
        keywords = res.query;
      }
      report(`检索词：${keywords}`);
      const res = await api<LiteratureSearchResult>(
        `/api/workspace/literature?q=${encodeURIComponent(keywords)}&source=${source}&limit=12`,
        { timeoutMs: 45000 },
      );
      setResults(res.papers);
      setSearchWarnings(res.warnings || []);
      setSearched(true);
    } catch (e: any) {
      setFailure(e.message);report('');
    } finally {
      setBusy(false);
    }
  }

  async function download(paper: LiteratureSearchPaper) {
    setBusy(true);
    try {
      const endpoint = topic ? `/api/workspace/topics/${topic.id}/download` : '/api/workspace/literature/download';
      const payload = topic ? { expectedRevision: topic.revision, paper } : { paper };
      const result = await api<LiteratureImportResult | PdfImportResult>(endpoint, json('POST', payload), { timeoutMs: 90000 });
      setSaved(old=>({...old,[paper.source+':'+paper.id]:result.resource}));
      const dupNote = result.duplicateHint ? `（提示：库中已有疑似同篇文献「${result.duplicateHint.title || result.duplicateHint.name}」）` : '';
      report(
        (result.alreadyLinked
          ? `本课题已收录 ${result.resource.name}`
          : result.reused
            ? `已关联已有文献 ${result.resource.name}，阅读与翻译共用缓存`
            : `已保存 ${result.resource.name}，并写入书目元数据`) + dupNote,
      );
      await onImported().catch((error: Error) => onError('文献已收录，列表刷新失败。' + error.message));
    } catch (error: any) {
      onError(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function runBatchImport() {
    if (!batchText.trim()) return;
    setBusy(true); setBatchResults([]); report('正在按 DOI / arXiv / 链接批量解析并下载开放获取 PDF…');
    try {
      const endpoint = topic ? `/api/workspace/topics/${topic.id}/batch-import` : '/api/workspace/literature/batch-import';
      const payload = topic ? { expectedRevision: topic.revision, text: batchText } : { text: batchText };
      const res = await api<{ results: BatchImportItemResult[]; conflicted?: boolean }>(endpoint, json('POST', payload), { timeoutMs: 240000 });
      setBatchResults(res.results);
      const ok = res.results.filter(r => ['imported', 'reused', 'already_linked'].includes(r.status)).length;
      const noPdf = res.results.filter(r => r.status === 'no_pdf').length;
      const failed = res.results.filter(r => r.status === 'failed').length;
      report(`批量导入完成：成功收录/关联 ${ok} 篇${noPdf ? `，${noPdf} 篇无 OA PDF（可点击来源链接手动下载后拖入）` : ''}${failed ? `，${failed} 篇失败` : ''}${res.conflicted ? '（检测到并发变更已提前停止）' : ''}`);
      await onImported().catch((error: Error) => onError('列表刷新失败。' + error.message));
    } catch (error: any) {
      onError(error.message);
    } finally {
      setBusy(false);
    }
  }

  return <div className="topic-literature-search-pane">
    <div className="topic-lit-source-bar">
      <div className="topic-lit-sources" role="group" aria-label="检索来源">
        {SOURCES.map(item => (
          <button
            key={item.id}
            type="button"
            className={`topic-lit-pill ${!batchMode && source === item.id ? 'is-active' : ''}`}
            aria-pressed={!batchMode&&source===item.id} disabled={busy}
            onClick={() => {
              setBatchMode(false);
              if(source!==item.id){setSource(item.id);setSearched(false);setResults([]);setSearchWarnings([]);setFailure('');report('');}
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      <button type="button" className={`topic-lit-pill ${batchMode ? 'is-active' : ''}`} disabled={busy} onClick={() => setBatchMode(v => !v)}>
        <ListPlus size={12} />DOI / 链接批量导入
      </button>
    </div>

    {!onStatus && localMessage && <p role="status" className="topic-literature-message">{localMessage}</p>}

    {batchMode ? (
      <form className="topic-literature-search" onSubmit={e => { e.preventDefault(); void runBatchImport(); }}>
        <textarea
          aria-label="批量 DOI、arXiv 或论文链接"
          rows={4}
          maxLength={15000}
          value={batchText}
          onChange={e => setBatchText(e.target.value)}
          placeholder={'每行一条 DOI、arXiv 编号或论文链接（单次最多 30 条），例如：\n2401.12345\n10.1145/3589334.3645567\nhttps://arxiv.org/abs/2310.06825'}
        />
        <div>
          <button className="academic-primary" disabled={busy || disabled || !batchText.trim()}>
            <Download size={14} />{busy ? '正在批量解析下载…' : `批量下载到${topic ? '本课题' : '资料库'}`}
          </button>
          <small>仅导入可获取的 OA PDF 并自动补全书目；付费墙论文会给出原链接供手动下载拖入</small>
        </div>
        {batchResults.length > 0 && (
          <ul className="topic-batch-results">
            {batchResults.map((item, i) => (
              <li key={i} className={`is-${item.status}`}>
                <strong>{item.title || item.input}</strong>
                <span>{item.status === 'imported' ? '已入库' : item.status === 'reused' ? '已关联库中文件' : item.status === 'already_linked' ? '本课题已收录' : item.status === 'no_pdf' ? '无 OA PDF' : '失败'}</span>
                {item.error && <small>{item.error}</small>}
                {item.url && item.status === 'no_pdf' && <a href={item.url} target="_blank" rel="noreferrer"><ExternalLink size={12} />打开来源</a>}
              </li>
            ))}
          </ul>
        )}
      </form>
    ) : (
      <form className="topic-literature-search" onSubmit={e => { e.preventDefault(); void search(false); }}>
        <textarea
          id={topic ? 'literature-query' : 'library-literature-query'}
          aria-label="检索问题、关键词、DOI 或 arXiv 链接"
          onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.nativeEvent.isComposing){event.preventDefault();if(query.trim()&&!busy&&!disabled)void search(false);}}}
          disabled={busy} rows={2}
          maxLength={3000}
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="输入研究问题、英文关键词，或直接粘贴 DOI / arXiv 编号 / 论文链接"
        />
        <div>
          <button className="academic-primary" disabled={busy || disabled || !query.trim()}><Search size={14} />在线检索</button>
          {pluginMode?<button type="button" className="academic-secondary" disabled={busy || disabled || !query.trim()} onClick={handOffSearch}>交给宿主整理检索词</button>:<button type="button" className="academic-secondary" disabled={busy || disabled || !query.trim()} onClick={() => void search(true)}>模型辅助检索</button>}
          <small>在线来源包括 OpenAlex、arXiv、Crossref 和 DBLP。{!pluginMode&&'模型辅助检索会调用已配置的模型。'}</small>
        </div>
      </form>
    )}

    {!batchMode&&failure&&<p role="alert" className="topic-lit-warn">{failure}</p>}
    {!batchMode&&searchWarnings.length > 0 && <p className="topic-lit-warn">{searchWarnings.join('；')}</p>}
    {!batchMode && searched && !searchWarnings.length && !results.length && <p className="topic-rail-empty">没有找到匹配文章，请换一组关键词或切换来源。</p>}
    {!batchMode && (
      <div className="topic-literature-results">
        {results.map(p => (
          <article key={`${p.source}:${p.id}`}>
            <div className="topic-lit-result-head">
              {p.url ? <a href={p.url} target="_blank" rel="noreferrer"><strong>{p.title}</strong></a> : <strong>{p.title}</strong>}
              <div className="topic-lit-badges">
                {p.venue && <span className={`reference-venue${p.venueStatus === 'preprint' ? ' is-preprint' : ''}`}>{p.venue}{p.year ? ` ${p.year}` : ''}</span>}
                {typeof p.citationCount === 'number' && <span className="topic-lit-chip">被引 {p.citationCount}</span>}
                {p.retracted && <span className="topic-lit-chip is-danger"><AlertTriangle size={11} />已撤稿</span>}
                <span className="topic-lit-chip">{p.source}</span>
              </div>
            </div>
            <small>
              {p.authors.slice(0, 6).join(', ')}{p.authors.length > 6 ? ' 等' : ''}
              {p.affiliations?.[0] ? ` · ${p.affiliations[0]}` : ''}
              {p.published ? ` · ${p.published.slice(0, 10)}` : ''}
              {p.arxivId ? ` · arXiv:${p.arxivId}` : ''}
              {p.doi ? ` · DOI:${p.doi}` : ''}
            </small>
            {p.summary && <details className="ep-result-abstract"><summary>摘要</summary><p>{p.summary}</p></details>}
            <div className="topic-lit-result-actions">
              {saved[p.source+':'+p.id] ? <button className="academic-secondary" disabled={!onOpen} onClick={()=>onOpen?.(saved[p.source+':'+p.id])}>{onOpen?'已收录 · 阅读全文':'已收录'}</button> : p.pdfUrl || p.arxivId ? (
                <button className="academic-secondary" disabled={busy || disabled} onClick={() => void download(p)}>
                  <Download size={14} />存入{topic ? '参考文献' : '资料库'}
                </button>
              ) : p.url ? (
                <a className="academic-secondary topic-lit-link-btn" href={p.url} target="_blank" rel="noreferrer">
                  <ExternalLink size={13} />打开来源手动下载 PDF
                </a>
              ) : <small>未提供下载链接</small>}
              {p.url && (p.pdfUrl || p.arxivId) && <a className="topic-lit-ext" href={p.url} target="_blank" rel="noreferrer">查看原文页</a>}
            </div>
          </article>
        ))}
      </div>
    )}
  </div>;
}
