import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveAgentCommand } from './agents.mjs';
import { validModel } from '../public/js/lib/chat-models.mjs';

const run = promisify(execFile);
const cache = new Map();
const commands = new Map([
  ['codex', ['debug', 'models', '--bundled']],
  ['opencode', ['models', '--pure']],
  ['openclaw', ['models', 'list', '--plain']],
]);

// Suggestions only, not a claim of account access. Never expose raw CLI output.
export function catalogIds(agent, text) {
  const ids = agent === 'codex'
    ? JSON.parse(text).models.filter(m => m.visibility === 'list').map(m => m.slug)
    : text.split(/\r?\n/).map(line => line.trim()).filter(line => line.includes('/'));
  return [...new Set(ids.filter(id => id && validModel(id)))].slice(0, 500);
}

export async function agentModels(agent) {
  if (agent === 'claude') return ['sonnet', 'opus', 'haiku'];
  if (!commands.has(agent)) return [];
  const hit = cache.get(agent);
  if (hit && hit.until > Date.now()) return hit.result;
  const result = (async () => {
    const command = resolveAgentCommand(agent);
    if (!command) return [];
    const { stdout } = await run(command, commands.get(agent), {
      timeout: 6000, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
    });
    return catalogIds(agent, stdout);
  })().catch(() => []);
  cache.set(agent, { result, until: Date.now() + 60_000 });
  return result;
}
