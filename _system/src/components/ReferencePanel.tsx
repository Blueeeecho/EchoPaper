import { useEffect, useMemo, useState } from 'react';
import { ArrowUpCircle, BookOpen, FilePlus, FolderDown, LoaderCircle, Search, ShieldCheck, Sparkles, X } from 'lucide-react';
import type { BibAuditItem, BibAuditReport, PreprintUpgradeCandidate } from '../../shared/literature-types';
import type { ReferenceIndex } from '../../shared/reference-types';
import type { FileDocument } from '../../shared/types';
import type { ResearchTopic, Resource, ResourcePage } from '../../shared/workspace-types';
import { paperTitle } from '../../shared/resource-order';
import { api, json, queryPath } from '../api';
import { useDialogFocus } from '../academic/useDialogFocus';
import '../writing-tools.css';

const AUDIT_LABELS: Record<BibAuditItem['status'], string> = {
  verified_doi: 'DOI 已核验',
  verified_published: '正式发表已核验',
  verified_preprint: '预印本已核验',
  preprint_upgradable: '可升顶会正式版',
  metadata_mismatch: '元数据有差异',
  retracted: '已撤稿警告',
  unverified: '未核实',
  local_only: '本地校验',
};

export default function ReferencePanel({ projectId, onClose, onNavigate, onInsert, onChanged }: {
  projectId: string;
  onClose: () => void;
  onNavigate: (path: string, line: number) => void;
  onInsert: (value: string) => void;
  onChanged: () => void;
}) {
  const [index, setIndex] = useState<ReferenceIndex>();
  const dialog = useDialogFocus<HTMLElement>(onClose, true, '.reference-toolbar input');
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<'references' | 'labels'>('references');
  const [drawer, setDrawer] = useState<'none' | 'import' | 'library' | 'upgrade'>('none');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [bib, setBib] = useState('');
  const [path, setPath] = useState('manuscript/references.bib');
  const [busy, setBusy] = useState(false);

  // Library import state
  const [libResources, setLibResources] = useState<Resource[]>([]);
  const [libSelected, setLibSelected] = useState<Set<string>>(new Set());
  const [libTopicLabel, setLibTopicLabel] = useState('');

  // Preprint upgrade state
  const [upgradePreview, setUpgradePreview] = useState<{ path: string; hash: string; candidates: PreprintUpgradeCandidate[] }>();

  // Citation audit state
  const [auditReport, setAuditReport] = useState<BibAuditReport>();

  const base = `/api/projects/${encodeURIComponent(projectId)}`;

  useEffect(() => {
    let active = true;
    api<ReferenceIndex>(`${base}/references`).then(v => {
      if (active) {
        setIndex(v);
        if (v.entries[0]) setPath(v.entries[0].file);
      }
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [base]);

  const auditByKey = useMemo(() => {
    const map = new Map<string, BibAuditItem>();
    for (const item of auditReport?.entries || []) map.set(item.key, item);
    return map;
  }, [auditReport]);

  const entries = useMemo(() =>
    index?.entries.filter(r => `${r.key} ${r.title} ${r.author} ${r.year}`.toLowerCase().includes(query.toLowerCase())) || [],
    [index, query],
  );

  async function saveImport() {
    setBusy(true); setError(''); setNotice('');
    try {
      if (!path.endsWith('.bib') || !path.startsWith('manuscript/')) throw Error('请选择 manuscript/ 中的 .bib 文件。');
      let current: FileDocument | undefined;
      try { current = await api<FileDocument>(`${base}/file?path=${queryPath(path)}`); } catch (e: any) { if (e.status !== 404) throw e; }
      await api(`${base}/references/validate`, json('POST', { content: bib }));
      await api(`${base}/file`, json('PUT', { path, content: `${current?.content || ''}\n${bib.trim()}\n`, expectedHash: current?.hash ?? null }));
      setIndex(await api<ReferenceIndex>(`${base}/references`));
      setBib(''); setDrawer('none'); setNotice('BibTeX 条目已导入。'); onChanged();
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function openLibraryDrawer() {
    if (drawer === 'library') { setDrawer('none'); return; }
    setDrawer('library'); setBusy(true); setError(''); setNotice('');
    try {
      const { topics } = await api<{ topics: ResearchTopic[] }>('/api/workspace/topics');
      const linked = topics.filter(t => !t.archived && t.paperIds.includes(projectId));
      if (linked.length) {
        setLibTopicLabel(`已关联课题：${linked.map(t => t.title).join('、')}`);
        const pages = await Promise.all(linked.map(t => api<ResourcePage>(`/api/workspace/resources?topicId=${encodeURIComponent(t.id)}&group=paper&deduplicate=true&limit=200`)));
        const seen = new Set<string>();
        const merged: Resource[] = [];
        for (const p of pages) for (const r of p.resources) if (!seen.has(r.id)) { seen.add(r.id); merged.push(r); }
        setLibResources(merged);
      } else {
        setLibTopicLabel('当前论文尚未关联课题，显示工作区全部 PDF 文献');
        const page = await api<ResourcePage>('/api/workspace/resources?group=paper&deduplicate=true&limit=200');
        setLibResources(page.resources);
      }
      setLibSelected(new Set());
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function importSelectedFromLibrary() {
    if (!libSelected.size) return;
    setBusy(true); setError(''); setNotice('');
    try {
      let currentHash: string | null = null;
      try { currentHash = (await api<FileDocument>(`${base}/file?path=${queryPath(path)}`)).hash; } catch (e: any) { if (e.status !== 404) throw e; }
      const res = await api<{ imported: Array<{ key: string }>; skipped: Array<{ reason: string }>; index: ReferenceIndex }>(
        `${base}/references/import-resources`,
        json('POST', { resourceIds: [...libSelected], bibPath: path, expectedHash: currentHash }),
      );
      setIndex(res.index);
      setNotice(`已从文献库写入 ${res.imported.length} 条 BibTeX（跳过 ${res.skipped.length} 条已存在条目）。`);
      setDrawer('none'); onChanged();
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function previewUpgradePreprints() {
    setBusy(true); setError(''); setNotice(''); setDrawer('upgrade');
    try {
      const res = await api<{ path: string; hash: string; candidates: PreprintUpgradeCandidate[] }>(
        `${base}/references/upgrade-preprints`,
        json('POST', { bibPath: path, apply: false }),
        { timeoutMs: 120000 },
      );
      setUpgradePreview(res);
      if (!res.candidates.length) setNotice('未检测到可升级为正式发表版本的 arXiv 预印本条目。');
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function applyUpgradePreprints() {
    if (!upgradePreview?.candidates.length) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const res = await api<{ candidates: PreprintUpgradeCandidate[]; index: ReferenceIndex }>(
        `${base}/references/upgrade-preprints`,
        json('POST', { bibPath: upgradePreview.path, apply: true, expectedHash: upgradePreview.hash }),
        { timeoutMs: 120000 },
      );
      setIndex(res.index);
      setUpgradePreview(undefined);
      setDrawer('none');
      setNotice(`已将 ${res.candidates.length} 条预印本升级为正式发表版本，所有原始 \\cite{} 引用键已完整保留。`);
      onChanged();
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function runAudit() {
    setBusy(true); setError(''); setNotice('');
    try {
      const report = await api<BibAuditReport>(
        `${base}/references/audit`,
        json('POST', { online: true }),
        { timeoutMs: 180000 },
      );
      setAuditReport(report);
      setNotice(`审计完成：已核验 ${report.summary.verified}/${report.summary.total}，可升顶会 ${report.summary.preprintUpgradable}，未核实 ${report.summary.unverified}${report.summary.retracted ? `，撤稿警告 ${report.summary.retracted}` : ''}${report.summary.missingCitations ? `，正文缺失引用 ${report.summary.missingCitations}` : ''}。`);
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function runTidy() {
    setBusy(true); setError(''); setNotice('');
    try {
      const preview = await api<{ path: string; hash: string; changed: boolean; unsafeReason?: string; warnings?: string[]; removedDuplicates: Array<{ key: string; keptKey: string }> }>(
        `${base}/references/tidy`,
        json('POST', { bibPath: path, apply: false }),
      );
      if (preview.unsafeReason) { setError(preview.unsafeReason); return; }
      if (!preview.changed) { setNotice(`${preview.path} 已是规范排序与格式，无需修改。`); return; }
      if (preview.removedDuplicates.length > 0) {
        const list = preview.removedDuplicates.map(d => `${d.key}（保留 ${d.keptKey}）`).join('、');
        if (!window.confirm(`规范整理将移除 ${preview.removedDuplicates.length} 条未被引用的重复条目：${list}。确认写入 ${preview.path}？`)) return;
      }
      const applied = await api<{ removedDuplicates: Array<{ key: string }>; warnings?: string[]; index: ReferenceIndex }>(
        `${base}/references/tidy`,
        json('POST', { bibPath: preview.path, apply: true, expectedHash: preview.hash }),
      );
      setIndex(applied.index);
      const warnSuffix = applied.warnings?.length ? `（提示：${applied.warnings.join('；')}）` : '';
      setNotice(`已规范化整理 ${preview.path}（移除未引用重复条目 ${applied.removedDuplicates.length} 条）。${warnSuffix}`);
      onChanged();
    } catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }

  return <div className="modal-backdrop">
    <section ref={dialog} tabIndex={-1} className="writing-dialog reference-dialog" role="dialog" aria-modal="true" aria-label="文献与交叉引用">
      <header>
        <div>
          <h2>文献与交叉引用</h2>
          <p>索引 BibTeX 与标签；支持从课题文献库直导、arXiv 一键升顶会、规范整理与引用防幻觉审计。</p>
        </div>
        <button className="icon-button" onClick={onClose} aria-label="关闭文献辅助"><X size={18} /></button>
      </header>
      <div className="reference-toolbar">
        <button className={`button ${tab === 'references' ? 'primary' : ''}`} onClick={() => setTab('references')}><BookOpen size={14} />文献 {index?.entries.length || 0}</button>
        <button className={`button ${tab === 'labels' ? 'primary' : ''}`} onClick={() => setTab('labels')}>图表与章节标签 {index?.labels.length || 0}</button>
        <button className="button" disabled={busy} onClick={() => setDrawer(d => d === 'import' ? 'none' : 'import')}><FilePlus size={14} />导入 BibTeX</button>
        <button className="button" disabled={busy} onClick={() => void openLibraryDrawer()}><FolderDown size={14} />从课题库导入</button>
        <button className="button" disabled={busy} onClick={() => void previewUpgradePreprints()}><ArrowUpCircle size={14} />预印本升顶会</button>
        <button className="button" disabled={busy} onClick={() => void runAudit()}>{busy ? <LoaderCircle size={14} className="spin" /> : <ShieldCheck size={14} />}引用审计</button>
        <button className="button" disabled={busy} onClick={() => void runTidy()}><Sparkles size={14} />规范整理</button>
        <label><Search size={14} /><input aria-label="搜索引用" placeholder="引用键、标题、作者…" value={query} onChange={e => setQuery(e.target.value)} /></label>
      </div>
      {error && <p className="tools-error" role="alert">{error}</p>}
      {notice && <p className="tools-notice" role="status">{notice}</p>}
      {index?.warnings.map((w, i) => <p className="tools-warning" key={i}>{w}</p>)}
      {auditReport?.missingCitations.length ? (
        <p className="tools-warning">正文存在未在 .bib 中定义的引用键：{auditReport.missingCitations.slice(0, 10).map(c => `${c.key} (${c.file}:${c.line})`).join('、')}</p>
      ) : null}

      {drawer === 'import' && <section className="reference-import">
        <label>写入文件<input aria-label="BibTeX 写入路径" disabled={busy} value={path} onChange={e => setPath(e.target.value)} /></label>
        <textarea aria-label="待导入 BibTeX" disabled={busy} value={bib} onChange={e => setBib(e.target.value)} placeholder="粘贴 BibTeX；新增条目会追加，重复引用键将阻止写入。" />
        <button className="button primary" disabled={busy || !bib.trim()} onClick={saveImport}>{busy ? '正在导入' : '确认追加条目'}</button>
      </section>}

      {drawer === 'library' && <section className="reference-import reference-drawer-box">
        <div className="reference-drawer-head">
          <strong>{libTopicLabel}</strong>
          <label>写入目标<input aria-label="目标 BibTeX 路径" disabled={busy} value={path} onChange={e => setPath(e.target.value)} /></label>
        </div>
        {!libResources.length ? <p className="reference-drawer-empty">暂无可导入的 PDF 文献。</p> : (
          <ul className="reference-pick-list">
            {libResources.map(r => (
              <li key={r.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={libSelected.has(r.id)}
                    onChange={e => setLibSelected(prev => {
                      const next = new Set(prev);
                      if (e.target.checked) next.add(r.id); else next.delete(r.id);
                      return next;
                    })}
                  />
                  <span>
                    <strong>{paperTitle(r)}</strong>
                    <small>{r.bib?.citekey ? `@${r.bib.citekey} · ` : ''}{[r.bib?.venue || r.venue, r.bib?.year || r.year].filter(Boolean).join(' ') || '待补全出处'}</small>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <div className="reference-drawer-actions">
          <button className="button primary" disabled={busy || !libSelected.size} onClick={() => void importSelectedFromLibrary()}>写入 {libSelected.size} 篇到 {path}</button>
          <button className="button" onClick={() => setDrawer('none')}>取消</button>
        </div>
      </section>}

      {drawer === 'upgrade' && upgradePreview && <section className="reference-import reference-drawer-box">
        <div className="reference-drawer-head">
          <strong>预印本升顶会预览（共找到 {upgradePreview.candidates.length} 条可升级，保留全部原引用键）</strong>
        </div>
        {upgradePreview.candidates.length > 0 && (
          <ul className="reference-pick-list">
            {upgradePreview.candidates.map(c => (
              <li key={c.key}>
                <strong><code>{c.key}</code> · {c.title}</strong>
                <small>{c.fromVenue} → <b>{c.toVenue} {c.toYear}</b>{c.toDoi ? ` · DOI:${c.toDoi}` : ''}</small>
              </li>
            ))}
          </ul>
        )}
        <div className="reference-drawer-actions">
          {upgradePreview.candidates.length > 0 && <button className="button primary" disabled={busy} onClick={() => void applyUpgradePreprints()}>确认升级 {upgradePreview.candidates.length} 条</button>}
          <button className="button" onClick={() => setDrawer('none')}>关闭</button>
        </div>
      </section>}

      <div className="reference-list">
        {tab === 'references' ? entries.map((r, i) => {
          const audit = auditByKey.get(r.key);
          return <article key={`${r.file}-${r.key}-${i}`}>
            <strong>{r.title || r.key}</strong>
            <p>{r.author || '作者字段为空'} · {r.year || '年份为空'}</p>
            <code>{r.key}</code>
            {r.doi && <small> DOI: {r.doi}</small>}
            {audit && <span className={`ref-audit-badge is-${audit.status}`}>{AUDIT_LABELS[audit.status]}{audit.citedCount === 0 ? ' · 未引用' : ` · 正文引用 ${audit.citedCount} 次`}</span>}
            {audit?.issues.length ? <p className="ref-audit-issues">{audit.issues.join('；')}</p> : null}
            <div>
              <button className="button small" onClick={() => onInsert(`\\cite{${r.key}}`)}>插入引用</button>
              <button className="button small" onClick={() => onNavigate(r.file, r.line)}>查看条目</button>
            </div>
          </article>;
        }) : index?.labels.filter(l => `${l.key} ${l.context}`.toLowerCase().includes(query.toLowerCase())).map((l, i) => (
          <article key={`${l.file}-${i}`}>
            <strong>{l.key}</strong>
            <p>{l.context}</p>
            <small>{l.file}:{l.line}</small>
            <div>
              <button className="button small" onClick={() => onInsert(`\\ref{${l.key}}`)}>插入交叉引用</button>
              <button className="button small" onClick={() => onNavigate(l.file, l.line)}>跳到定义</button>
            </div>
          </article>
        ))}
      </div>
    </section>
  </div>;
}
