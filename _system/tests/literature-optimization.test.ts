import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import {
  extractEntryArxivId,
  formatBibTeXEntry,
  generateCitekey,
  isPreprintBibEntry,
  normalizeBibTeX,
  parseBibTeXBlocks,
  protectBibTitleCase,
} from '../server/bibtex.ts';
import {
  assertSafeHttpsUrl,
  detectLiteratureInput,
  downloadPaperPdf,
  extractIdentifiersFromPdfText,
  lookupOpenAlexByDoi,
  parseBatchInputs,
  searchMultiSource,
} from '../server/workspace/literature.ts';
import { cleanFigureCaption, extractHeroFigure, extractPaperFigures } from '../server/workspace/hero-figure.ts';
import { extractAbstractAndZh } from '../server/workspace/paper-metadata.ts';
import { registerReadingCardRoutes, syncReadingCardMarkdown } from '../server/workspace/reading-cards.ts';
import { registerWorkspaceRoutes } from '../server/workspace/index.ts';
import { layoutStore } from '../server/workspace/document-layout.ts';
import { auditProjectBibliography, findPreprintUpgradesInFile, registerReferenceRoutes } from '../server/references.ts';
import { availableTools, executeAgentTool } from '../server/agents/tool-registry.ts';
import { defaultAgentDefinitions } from '../shared/agent-types.ts';
import type { DocumentLayout } from '../shared/bilingual.ts';
import type { ResearchTopic } from '../shared/workspace-types.ts';

const TINY_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('identifier detection, batch parsing, and PDF text identifier extraction', () => {
  assert.deepEqual(detectLiteratureInput('https://doi.org/10.1145/3589334.3645567'), {
    kind: 'doi',
    raw: 'https://doi.org/10.1145/3589334.3645567',
    value: '10.1145/3589334.3645567',
  });
  assert.deepEqual(detectLiteratureInput('https://arxiv.org/pdf/2401.12345v2.pdf'), {
    kind: 'arxiv',
    raw: 'https://arxiv.org/pdf/2401.12345v2.pdf',
    value: '2401.12345v2',
  });
  assert.equal(detectLiteratureInput('multi-agent reasoning').kind, 'query');

  const batch = parseBatchInputs('1. 2401.12345\n- 10.1145/3589334.3645567\n2401.12345\nhttps://arxiv.org/abs/2310.06825');
  assert.deepEqual(batch, ['2401.12345', '10.1145/3589334.3645567', 'https://arxiv.org/abs/2310.06825']);

  const extracted = extractIdentifiersFromPdfText(
    'Reliable Multi-Agent Systems\nStanford University, Google DeepMind\nDOI: 10.1145/3589334.3645567\narXiv:2405.01234v1\nAbstract: We study...',
  );
  assert.equal(extracted.doi, '10.1145/3589334.3645567');
  assert.equal(extracted.arxivId, '2405.01234v1');
  assert.ok(extracted.affiliations?.some(a => /Stanford University/i.test(a)));
});

test('BibTeX citekey pinning, acronym protection, deduplication, and preprint detection', () => {
  const existing = new Set(['smith2025agent']);
  assert.equal(generateCitekey({ authors: ['Alice Smith'], year: '2025', title: 'Agent Collaboration' }, existing), 'smith2025agenta');
  // Pinned citekey must never change even when existingKeys contains it.
  assert.equal(generateCitekey({ citekey: 'my_pinned_key', authors: ['Alice Smith'], year: '2025', title: 'Agent Collaboration' }, new Set(['my_pinned_key'])), 'my_pinned_key');

  assert.equal(protectBibTitleCase('Scaling LLM & RAG for NLP'), 'Scaling {LLM} \\& {RAG} for {NLP}');

  const bib = formatBibTeXEntry({
    title: 'Scaling LLM Agents',
    authors: ['Alice Smith', 'Bob Lee'],
    venue: 'NeurIPS',
    venueStatus: 'published',
    year: '2025',
    doi: '10.1000/test.1',
  }, 'smith2025scaling');
  assert.match(bib, /^@inproceedings\{smith2025scaling,/);
  assert.match(bib, /title = \{Scaling \{LLM\} Agents\}/);
  assert.match(bib, /booktitle = \{NeurIPS\}/);

  const messy = `
@article{smith2025,
  title = {Scaling LLM Agents},
  author = {Alice Smith},
  journal = {arXiv preprint arXiv:2501.00001},
  year = {2025},
  doi = {10.1000/dup}
}
@article{smith2025_dup,
  title = {Scaling LLM Agents},
  author = {Alice Smith},
  journal = {arXiv preprint arXiv:2501.00001},
  year = {2025},
  doi = {10.1000/dup}
}
`;
  const blocks = parseBibTeXBlocks(messy);
  assert.equal(blocks.entries.length, 2);
  assert.equal(isPreprintBibEntry(blocks.entries[0]), true);

  const tidied = normalizeBibTeX(messy);
  assert.equal(tidied.entriesCount, 1);
  assert.equal(tidied.removedDuplicates.length, 1);
  assert.equal(tidied.removedDuplicates[0].reason, 'doi');
  assert.equal(tidied.removedDuplicates[0].keptKey, 'smith2025');
});

test('multi-source search merges OpenAlex, arXiv, and DBLP records without API keys', async () => {
  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('api.openalex.org')) {
      return new Response(JSON.stringify({
        results: [{
          id: 'https://openalex.org/W123',
          title: 'Debate or Vote: Reliable Multi-Agent Consensus',
          doi: 'https://doi.org/10.1145/1234.5678',
          publication_year: 2025,
          cited_by_count: 42,
          authorships: [{ author: { display_name: 'Jane Doe' }, institutions: [{ display_name: 'MIT' }] }],
          primary_location: { source: { display_name: 'WWW' }, landing_page_url: 'https://doi.org/10.1145/1234.5678' },
          best_oa_location: { pdf_url: 'https://arxiv.org/pdf/2501.00001' },
          abstract_inverted_index: { Multi: [0], agent: [1], consensus: [2] },
          type: 'proceedings-article',
        }],
      }), { status: 200 });
    }
    if (url.includes('export.arxiv.org')) {
      return new Response(
        '<feed><entry><id>https://arxiv.org/abs/2501.00001</id><title>Debate or Vote: Reliable Multi-Agent Consensus</title><summary>Detailed arXiv abstract text.</summary><author><name>Jane Doe</name></author><published>2025-01-10T00:00:00Z</published></entry></feed>',
        { status: 200 },
      );
    }
    if (url.includes('dblp.org')) {
      return new Response(JSON.stringify({ result: { hits: { hit: [] } } }), { status: 200 });
    }
    return new Response('Not found', { status: 404 });
  }) as typeof fetch;

  const result = await searchMultiSource('multi-agent consensus', { source: 'all', upstream: mockFetch });
  assert.equal(result.papers.length, 1);
  assert.equal(result.papers[0].venue, 'WWW');
  assert.equal(result.papers[0].citationCount, 42);
  assert.equal(result.papers[0].affiliations?.[0], 'MIT');
  assert.equal(result.papers[0].arxivId, '2501.00001');
  assert.equal(result.papers[0].summary, 'Detailed arXiv abstract text.');

  // Paywalled paper without OA PDF refuses cleanly without creating PDF-less stubs.
  await assert.rejects(
    downloadPaperPdf({ url: 'https://ieeexplore.ieee.org/document/99999' }, { upstream: mockFetch }),
    /开放获取/,
  );

  // OpenAlex institutional repository names must not pollute venue labels.
  const repoFetch = (async () => new Response(JSON.stringify({
    results: [{
      id: 'https://openalex.org/W999',
      title: 'AgentCollabBench: Diagnosing When Good Agents Make Bad Collaborators',
      publication_year: 2026,
      authorships: [{ author: { display_name: 'Alice Chen' } }],
      primary_location: {
        source: { display_name: 'Digital Repository at the University of Maryland (University of Maryland, College Park)' },
        landing_page_url: 'https://arxiv.org/abs/2601.12345',
      },
      best_oa_location: { pdf_url: 'https://arxiv.org/pdf/2601.12345' },
      type: 'preprint',
    }],
  }), { status: 200 })) as typeof fetch;
  const repoRes = await searchMultiSource('AgentCollabBench', { source: 'openalex', upstream: repoFetch });
  assert.equal(repoRes.papers.length, 1);
  assert.equal(repoRes.papers[0].venue, 'arXiv');
});

test('hero figure heuristic prefers System overview figure over ablation plots and cleans captions', () => {
  assert.equal(cleanFigureCaption('Figure 1: System overview with $x$ x and h_{t} h_t.'), 'Figure 1: System overview with $x$ and h_{t}.');

  const layout: DocumentLayout = {
    version: 1,
    resourceId: 'res-1',
    sourceHash: 'a'.repeat(64),
    parsedAt: new Date().toISOString(),
    pageCount: 4,
    costPages: 4,
    pages: [
      {
        page_num: 1,
        meta: { page_width: 1000, page_height: 1400 },
        layouts: [
          { layout_id: 'fig-ablation', type: 'image', position: [100, 200, 400, 300] },
          { layout_id: 'cap-ablation', type: 'image_caption', position: [100, 510, 400, 40], text: 'Figure 3: Ablation sensitivity study on hyperparameters.' },
        ],
        images: [{ layout_id: 'fig-ablation', data_url: TINY_PNG_DATA_URL }],
      },
      {
        page_num: 2,
        meta: { page_width: 1000, page_height: 1400 },
        layouts: [
          { layout_id: 'fig-hero', type: 'image', position: [80, 120, 840, 360] },
          { layout_id: 'cap-hero', type: 'image_caption', position: [80, 490, 840, 50], text: 'Figure 1: System architecture and overall pipeline of our framework.' },
        ],
        images: [{ layout_id: 'fig-hero', data_url: TINY_PNG_DATA_URL }],
      },
    ],
  };

  const hero = extractHeroFigure(layout);
  assert.ok(hero);
  assert.equal(hero.meta.layoutId, 'fig-hero');
  assert.equal(hero.meta.page, 2);
  assert.equal(hero.meta.hasImage, true);
  assert.match(hero.meta.caption, /System architecture/);

  // Prefers a later-page architecture image (page 6) over a page-1 accuracy bar chart and lists all figures.
  const multiLayout: DocumentLayout = {
    version: 1,
    resourceId: 'res-2',
    sourceHash: 'def',
    engine: 'paddleocr',
    parsedAt: new Date().toISOString(),
    pageCount: 6,
    costPages: 6,
    pages: [
      {
        page_num: 1,
        meta: { page_width: 1000, page_height: 1400 },
        layouts: [
          { layout_id: 'p1-chart', type: 'chart', position: [80, 120, 800, 420] },
          { layout_id: 'p1-cap', type: 'image_caption', position: [80, 550, 800, 50], text: 'Figure 1 | Top1 accuracy of open-source models on MATH benchmark.' },
        ],
        images: [{ layout_id: 'p1-chart', data_url: TINY_PNG_DATA_URL }],
      },
      {
        page_num: 6,
        meta: { page_width: 1000, page_height: 1400 },
        layouts: [
          { layout_id: 'p6-arch', type: 'image', position: [60, 140, 880, 460] },
          { layout_id: 'p6-cap', type: 'image_caption', position: [60, 610, 880, 50], text: 'Figure 2: Overall framework of our multi-agent routing pipeline.' },
        ],
        images: [{ layout_id: 'p6-arch', data_url: TINY_PNG_DATA_URL }],
      },
    ],
  };
  const allFigs = extractPaperFigures(multiLayout);
  assert.equal(allFigs.length, 2);
  assert.equal(allFigs[0].meta.layoutId, 'p6-arch');
  assert.equal(allFigs[0].meta.page, 6);

  // Extracts Chinese abstract from cached bilingual translations while skipping stray author emails.
  const abs = extractAbstractAndZh({
    analysis: {
      blocks: [
        { page: 0, type: 'title', role: 'heading', text: 'Abstract' },
        { page: 0, type: 'text', role: 'paragraph', text: 'Alex Example\nExample University\nalex@example.org', translationKey: 'k0' },
        { page: 0, type: 'text', role: 'paragraph', text: 'Multi-agent debate improves LLM reasoning reliability across diverse benchmarks by coordinating diverse agents.', translationKey: 'k1' },
        { page: 0, type: 'title', role: 'heading', text: '1 Introduction' },
      ],
    },
    translations: {
      k0: '示例作者 示例大学',
      k1: '多智能体辩论通过协调多个模型在多样化基准上提升了大语言模型的推理可靠性。',
    },
  });
  assert.match(abs.abstract || '', /^Multi-agent debate improves/);
  assert.match(abs.abstractZh || '', /多智能体辩论/);
});

test('dual-zone reading card sync preserves user persist blocks verbatim', () => {
  const res = {
    id: 'res-1', rootId: 'root-1', path: 'paper.pdf', name: 'paper.pdf', kind: 'file' as const,
    size: 100, modifiedAt: new Date().toISOString(), tags: ['多智能体'], missing: false, revision: 1,
    title: 'Multi-Agent Systems',
    bib: { citekey: 'doe2025multi', venue: 'arXiv', year: '2025', authors: ['Jane Doe'], affiliations: ['MIT'] },
  };
  const initial = syncReadingCardMarkdown(undefined, res, { template: 'quick' });
  const edited = initial.replace('- **研究问题**：', '- **研究问题**：如何避免多智能体辩论退化？');
  const upgradedRes = { ...res, bib: { ...res.bib, venue: 'NeurIPS', venueStatus: 'published' as const, citationCount: 99 } };
  const resynced = syncReadingCardMarkdown(edited, upgradedRes, { template: 'quick' });

  assert.match(resynced, /NeurIPS 2025/);
  assert.match(resynced, /被引 \| 99/);
  assert.match(resynced, /如何避免多智能体辩论退化？/);
});

test('end-to-end: card routes, hero-figure endpoint, library->references.bib bridge, audit, preprint upgrade, and agent tools', async t => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'echopaper-lit-e2e-'));
  await fs.mkdir(path.join(root, 'papers'));
  const app = Fastify();
  await app.register(multipart);
  app.setErrorHandler((error, _req, reply) => reply.code((error as any).statusCode || 500).send({ error: (error as Error).message }));
  const workspace = await registerWorkspaceRoutes(app, root, { watch: false });
  registerReadingCardRoutes(app, root, workspace);
  await registerReferenceRoutes(app, root, workspace);
  t.after(async () => { await workspace.close(); await app.close(); await fs.rm(root, { recursive: true, force: true }); });

  // 1. Create a minimal paper project and a linked topic.
  const project = { id: 'DemoPaper' };
  const paperRoot = path.join(root, 'papers', project.id);
  await fs.mkdir(path.join(paperRoot, 'manuscript'), { recursive: true });
  await fs.writeFile(path.join(paperRoot, 'project.json'), JSON.stringify({
    schemaVersion: 1, id: project.id, title: 'Demo Paper',
    targets: [{ id: 'main', label: 'Main', main: 'manuscript/main.tex' }],
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }));
  await fs.writeFile(path.join(paperRoot, 'manuscript', 'main.tex'), '\\documentclass{article}\n\\begin{document}\nHello.\n\\end{document}\n');
  const topic: ResearchTopic = (await app.inject({
    method: 'POST', url: '/api/workspace/topics',
    payload: { title: 'Agent Consensus', paperIds: [project.id] },
  })).json();

  // 2. Upload a PDF and patch structured bib metadata.
  const pdfBytes = Buffer.from('%PDF-1.4\nfixture content');
  const uploaded = (await app.inject({
    method: 'POST',
    url: `/api/workspace/topics/${topic.id}/upload?expectedRevision=${topic.revision}`,
    headers: { 'content-type': 'multipart/form-data; boundary=b1' },
    payload: Buffer.concat([
      Buffer.from('--b1\r\nContent-Disposition: form-data; name="file"; filename="agent.pdf"\r\nContent-Type: application/pdf\r\n\r\n'),
      pdfBytes,
      Buffer.from('\r\n--b1--\r\n'),
    ]),
  })).json();
  const resId = uploaded.resource.id;
  const patched = (await app.inject({
    method: 'PATCH', url: `/api/workspace/resources/${resId}`,
    payload: {
      expectedRevision: uploaded.resource.revision,
      title: 'Debate or Vote: Reliable Multi-Agent Consensus',
      bib: {
        citekey: 'doe2025debate',
        authors: ['Jane Doe'],
        affiliations: ['MIT'],
        venue: 'arXiv',
        venueStatus: 'preprint',
        year: '2025',
        arxivId: '2501.00001',
      },
    },
  })).json();
  assert.equal(patched.bib.citekey, 'doe2025debate');

  // 3. Seed OCR layout with hero figure -> verify GET /hero-figure and GET/PUT/POST /card.
  const store = layoutStore(root);
  const caption = 'Figure 1: System overview of Debate. ' + 'Details. '.repeat(90) + 'Last sentence.';
  await store.writeLayout({
    version: 1, resourceId: resId, sourceHash: uploaded.resource.hash, parsedAt: new Date().toISOString(), pageCount: 1, costPages: 1,
    pages: [{
      page_num: 1,
      meta: { page_width: 1000, page_height: 1400 },
      layouts: [
        { layout_id: 'fig1', type: 'image', position: [100, 100, 700, 300] },
        { layout_id: 'cap1', type: 'image_caption', position: [100, 410, 700, 40], text: caption },
      ],
      images: [{ layout_id: 'fig1', data_url: TINY_PNG_DATA_URL }],
    }],
  });
  const heroResp = await app.inject(`/api/workspace/resources/${resId}/hero-figure`);
  assert.equal(heroResp.statusCode, 200);
  assert.equal(heroResp.headers['content-type'], 'image/png');
  const gallery = (await app.inject(`/api/workspace/resources/${resId}/hero-figure?list=1`)).json();
  assert.equal(gallery.figures[0].caption, caption);
  assert.equal(gallery.figures[0].layoutId, 'fig1');
  assert.equal(gallery.figures[0].page, 1);

  const cardGet = (await app.inject(`/api/workspace/resources/${resId}/card`)).json();
  assert.equal(cardGet.exists, false);
  assert.match(cardGet.markdown, /hero-figure/);
  assert.equal(cardGet.heroFigure.caption, caption.slice(0,600));
  const customized = cardGet.markdown.replace('- **核心思路**：', '- **核心思路**：多轮共识投票优于自由辩论');
  const cardPut = await app.inject({
    method: 'PUT', url: `/api/workspace/resources/${resId}/card`,
    payload: { markdown: customized, expectedHash: null },
  });
  assert.equal(cardPut.statusCode, 200);
  // Stale hash conflicts with 409.
  const cardConflict = await app.inject({
    method: 'PUT', url: `/api/workspace/resources/${resId}/card`,
    payload: { markdown: customized, expectedHash: null },
  });
  assert.equal(cardConflict.statusCode, 409);
  const cardSync = (await app.inject({
    method: 'POST', url: `/api/workspace/resources/${resId}/card/sync`,
    payload: { expectedHash: cardPut.json().hash, template: 'deep' },
  })).json();
  assert.match(cardSync.markdown, /多轮共识投票优于自由辩论/);

  // 4. Bridge workspace PDF -> paper manuscript/references.bib (requires explicit expectedHash).
  const missingHash = await app.inject({
    method: 'POST', url: `/api/projects/${project.id}/references/import-resources`,
    payload: { resourceIds: [resId] },
  });
  assert.equal(missingHash.statusCode, 400);
  const importedBib = await app.inject({
    method: 'POST', url: `/api/projects/${project.id}/references/import-resources`,
    payload: { resourceIds: [resId], expectedHash: null },
  });
  assert.equal(importedBib.statusCode, 200, importedBib.body);
  assert.equal(importedBib.json().imported.length, 1);
  assert.equal(importedBib.json().imported[0].key, 'doe2025debate');
  // Stale expectedHash returns 409.
  const staleBibImport = await app.inject({
    method: 'POST', url: `/api/projects/${project.id}/references/import-resources`,
    payload: { resourceIds: [resId], expectedHash: null },
  });
  assert.equal(staleBibImport.statusCode, 409);
  // Resource should now be marked cited.
  const updatedRes = (await app.inject(`/api/workspace/resources/${resId}`)).json();
  assert.equal(updatedRes.bib.readingStatus, 'cited');

  // 5. Offline audit detects undefined \cite{ghost2025} and preprint status.
  const mainTex = path.join(paperRoot, 'manuscript', 'main.tex');
  await fs.appendFile(mainTex, '\n\\cite{doe2025debate,ghost2025}\n');
  const audit = await auditProjectBibliography(paperRoot, { online: false });
  assert.equal(audit.summary.total, 1);
  assert.equal(audit.summary.missingCitations, 1);
  assert.equal(audit.missingCitations[0].key, 'ghost2025');

  // 6. Preprint upgrade preserves original citekey `doe2025debate` while upgrading venue to NeurIPS.
  const mockUpgradeFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('dblp.org')) {
      return new Response(JSON.stringify({
        result: {
          hits: {
            hit: [{
              info: {
                title: 'Debate or Vote: Reliable Multi-Agent Consensus.',
                authors: { author: [{ text: 'Jane Doe' }] },
                venue: 'NeurIPS',
                year: '2025',
                type: 'Conference and Workshop Papers',
                doi: '10.5555/neurips.2025.001',
                ee: 'https://doi.org/10.5555/neurips.2025.001',
              },
            }],
          },
        },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ results: [], message: { items: [] } }), { status: 200 });
  }) as typeof fetch;

  const upgrade = await findPreprintUpgradesInFile(paperRoot, 'manuscript/references.bib', { upstream: mockUpgradeFetch });
  assert.equal(upgrade.candidates.length, 1);
  assert.equal(upgrade.candidates[0].key, 'doe2025debate');
  assert.equal(upgrade.candidates[0].toVenue, 'NeurIPS');
  assert.match(upgrade.nextContent, /@inproceedings\{doe2025debate,/);
  assert.match(upgrade.nextContent, /booktitle = \{NeurIPS\}/);

  // 7. Paper Writing Agent read-only topic-library bridge tools.
  const coordinator = defaultAgentDefinitions().find(r => r.id === 'coordinator')!;
  const mockRun: any = {
    id: 'run-1', projectId: project.id, targetId: 'main', input: '检查相关工作',
    scope: { readOnly: true }, buildIds: [],
  };
  const tools = availableTools({ role: coordinator, isCoordinator: true, run: mockRun }).map(t => t.function.name);
  assert.ok(tools.includes('query_topic_library'));
  assert.ok(tools.includes('read_paper_evidence'));
  assert.ok(tools.includes('fetch_verified_bib'));

  const ctx: any = {
    run: mockRun, role: coordinator, agentId: 'coordinator', isCoordinator: true,
    snapshot: { capturedAt: new Date().toISOString(), entries: [], files: {} },
    readSet: {}, signal: new AbortController().signal, builds: {} as any,
    workspaceBridge: { workspaceRoot: root, getWorkspace: () => workspace },
    propose: async () => { throw new Error('unused'); },
    apply: async () => { throw new Error('unused'); },
    compile: async () => { throw new Error('unused'); },
    delegate: async () => { throw new Error('unused'); },
  };
  const libQuery = await executeAgentTool(ctx, 'query_topic_library', { query: 'Consensus' }) as any;
  assert.equal(libQuery.papers.length, 1);
  assert.equal(libQuery.papers[0].citekey, 'doe2025debate');
  assert.match(libQuery.papers[0].cardNotesPreview, /多轮共识投票/);

  const evidence = await executeAgentTool(ctx, 'read_paper_evidence', { resourceId: resId }) as any;
  assert.match(evidence.cardNotes['quick-read'], /多轮共识投票/);

  const bibFetch = await executeAgentTool(ctx, 'fetch_verified_bib', { resourceId: resId }) as any;
  assert.equal(bibFetch.citekey, 'doe2025debate');
  assert.match(bibFetch.bibtex, /@article\{doe2025debate,/);
});

test('Ponytail security & safety regressions: SSRF, cache poisoning, ACM/IEEE DOIs, tidy macros/cited keys, persist guard, and topic isolation', async t => {
  // 1. SSRF URL guard blocks IPv6 loopback, 127.0.0.0/8, IPv4-mapped IPv6, ULA, link-local, CGNAT, and HTTP.
  for (const bad of [
    'https://[::1]/paper.pdf',
    'https://127.0.0.2/paper.pdf',
    'https://[::ffff:127.0.0.1]/paper.pdf',
    'https://[fc00::1]/paper.pdf',
    'https://[fe80::1]/paper.pdf',
    'https://100.64.0.1/paper.pdf',
    'https://169.254.169.254/latest/meta-data',
    'http://arxiv.org/pdf/2401.12345.pdf',
  ]) {
    await assert.rejects(assertSafeHttpsUrl(bad), /内网|本机|HTTPS/);
  }
  await assert.doesNotReject(assertSafeHttpsUrl('https://arxiv.org/pdf/2401.12345.pdf'));

  // 2. Transient HTTP 503 never poisons lookup cache; subsequent retry succeeds.
  let attempts = 0;
  const flakyFetch = (async () => {
    attempts++;
    if (attempts === 1) return new Response('Service Unavailable', { status: 503 });
    return new Response(JSON.stringify({ id: 'https://openalex.org/W9', title: 'Recovered Paper', publication_year: 2025 }), { status: 200 });
  }) as typeof fetch;
  await assert.rejects(lookupOpenAlexByDoi('10.1000/flaky', { upstream: flakyFetch }), /HTTP 503/);
  const recovered = await lookupOpenAlexByDoi('10.1000/flaky', { upstream: flakyFetch });
  assert.equal(recovered?.title, 'Recovered Paper');

  // 3. ACM & IEEE DOIs never produce bogus arXiv IDs.
  assert.equal(extractEntryArxivId({ fields: { doi: '10.1145/3589334.3645567' } }), '');
  assert.equal(extractEntryArxivId({ fields: { doi: '10.1109/TPAMI.2023.3291234' } }), '');
  assert.equal(extractEntryArxivId({ fields: { doi: '10.48550/arXiv.2401.12345' } }), '2401.12345');

  // 4. normalizeBibTeX preserves actively cited duplicate citekeys and flags @string macros.
  const withCitedDupAndMacro = `
@string{neurips = "NeurIPS"}
@inproceedings{first2025, title={Same Paper}, author={A}, booktitle={NeurIPS}, year={2025}, doi={10.1000/same}}
@inproceedings{citedAlias2025, title={Same Paper}, author={A}, booktitle={NeurIPS}, year={2025}, doi={10.1000/same}}
`;
  const tidied = normalizeBibTeX(withCitedDupAndMacro, new Set(['citedAlias2025']));
  assert.equal(tidied.hasMacros, true);
  assert.equal(tidied.entriesCount, 2);
  assert.equal(tidied.removedDuplicates.length, 0);
  assert.ok(tidied.warnings.some(w => w.includes('citedAlias2025')));

  // 5. syncReadingCardMarkdown refuses to overwrite user notes if all persist markers were removed.
  assert.throws(
    () => syncReadingCardMarkdown('# My hand-written notes without markers', {
      id: 'r1', rootId: 'rt1', path: 'p.pdf', name: 'p.pdf', kind: 'file', size: 1,
      modifiedAt: new Date().toISOString(), tags: [], missing: false, revision: 1,
    }, {}),
    /persist 分区标记/,
  );

  // 6. formatter role does not inherit the 3 library tools (preserving lean schema token budget).
  const formatter = defaultAgentDefinitions().find(r => r.id === 'formatter')!;
  const formatterTools = availableTools({
    role: formatter, isCoordinator: false,
    run: { id: 'r', projectId: 'p', targetId: 'm', input: 'check', scope: { readOnly: true }, buildIds: [] } as any,
  }).map(tool => tool.function.name);
  assert.ok(!formatterTools.includes('query_topic_library'));

  // 7. fetch_verified_bib rejects resources outside the paper's linked topics (403).
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'echopaper-scope-'));
  await fs.mkdir(path.join(root, 'papers'));
  const app = Fastify();
  await app.register(multipart);
  const workspace = await registerWorkspaceRoutes(app, root, { watch: false });
  t.after(async () => { await workspace.close(); await app.close(); await fs.rm(root, { recursive: true, force: true }); });
  const otherTopic: ResearchTopic = (await app.inject({ method: 'POST', url: '/api/workspace/topics', payload: { title: 'Unlinked Topic' } })).json();
  const up = (await app.inject({
    method: 'POST', url: `/api/workspace/topics/${otherTopic.id}/upload?expectedRevision=${otherTopic.revision}`,
    headers: { 'content-type': 'multipart/form-data; boundary=b2' },
    payload: Buffer.concat([Buffer.from('--b2\r\nContent-Disposition: form-data; name="file"; filename="secret.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.4\nsecret\r\n--b2--\r\n')]),
  })).json();
  const coordinator = defaultAgentDefinitions().find(r => r.id === 'coordinator')!;
  const ctx: any = {
    run: { id: 'run-2', projectId: 'PaperA', targetId: 'main', input: 'check', scope: { readOnly: true }, buildIds: [] },
    role: coordinator, agentId: 'coordinator', isCoordinator: true,
    snapshot: { capturedAt: new Date().toISOString(), entries: [], files: {} },
    readSet: {}, signal: new AbortController().signal, builds: {} as any,
    workspaceBridge: { workspaceRoot: root, getWorkspace: () => workspace },
    propose: async () => { throw new Error('unused'); },
    apply: async () => { throw new Error('unused'); },
    compile: async () => { throw new Error('unused'); },
    delegate: async () => { throw new Error('unused'); },
  };
  await assert.rejects(executeAgentTool(ctx, 'fetch_verified_bib', { resourceId: up.resource.id }), /不属于当前论文关联的研究课题/);
});
