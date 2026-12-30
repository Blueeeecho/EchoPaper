import {lstat, readFile} from 'node:fs/promises';
import {hash} from '../storage.ts';

// Resolve trusted installation files only. Never use a paper, a client path, or the launch directory.
const bundled = new URL(import.meta.url).pathname.endsWith('.mjs');
const installed = new URL(bundled ? '../skills/' : '../../plugin/skills/', import.meta.url);
const guides = [
  {skill:'ccfa-writing', directory:bundled ? new URL('ccfa-writing/', installed)
    : new URL('../../../shared/skills/ccfa-writing/', import.meta.url), section:'## 整篇论文的交付规则'},
  {skill:'echopaper', directory:new URL('echopaper/', installed), section:'## Full papers'},
];

/** Keep the host's manuscript guidance identical to the installed skill, including MCP-only clients. */
export async function installedWritingGuide() {
  for (const {skill, directory, section} of guides) {
    const entry = new URL('SKILL.md', directory);
    const folder = await lstat(directory).catch(() => undefined);
    if (!folder?.isDirectory()) continue;
    const file = await lstat(entry).catch(() => undefined);
    if (!file?.isFile() || file.size > 128 * 1024) continue;
    const body = await readFile(entry, 'utf8').catch(() => '');
    const lines = body.replace(/\r\n/g,'\n').split('\n');
    const header = lines.indexOf(section);
    if (header < 0) continue;
    const end = lines.findIndex((s,i) => i > header && s.startsWith('## '));
    const rules = lines.slice(header+1, end < 0 ? undefined : end).join('\n').trim();
    if (rules && rules.length <= 4096) return {skill, rules, revision:hash(rules)};
  }
  return undefined;
}
