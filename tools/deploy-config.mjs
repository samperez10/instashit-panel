// Build .wrangler.deploy.json from wrangler.jsonc without touching the source
// config. Used by deploy-panel.sh and deploy-panel.ps1.
//
// Environment:
//   PANEL_NAME       Worker name
//   PANEL_DB_NAME    D1 database name
//   PANEL_DB_ID      D1 database UUID
//   PANEL_CONFIG     Output path (default: .wrangler.deploy.json)
import { readFileSync, writeFileSync } from 'node:fs';

function stripJsonc(text) {
  let out = '';
  let inString = false;
  let quote = '';
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];
    if (inString) {
      out += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) inString = false;
      continue;
    }
    if (char === '"' || char === "'") {
      inString = true;
      quote = char;
      out += char;
      continue;
    }
    if (char === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') index += 1;
      out += '\n';
      continue;
    }
    if (char === '/' && next === '*') {
      index += 2;
      while (index < text.length - 1 && !(text[index] === '*' && text[index + 1] === '/')) index += 1;
      index += 1;
      continue;
    }
    out += char;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

const name = process.env.PANEL_NAME?.trim();
const databaseName = process.env.PANEL_DB_NAME?.trim();
const databaseId = process.env.PANEL_DB_ID?.trim();
const output = process.env.PANEL_CONFIG?.trim() || '.wrangler.deploy.json';

if (!name) throw new Error('PANEL_NAME is required.');
if (!databaseName) throw new Error('PANEL_DB_NAME is required.');
if (!databaseId) throw new Error('PANEL_DB_ID is required.');

const config = JSON.parse(stripJsonc(readFileSync('wrangler.jsonc', 'utf8')));
config.name = name;
const existing = Array.isArray(config.d1_databases) && config.d1_databases[0] ? config.d1_databases[0] : {};
config.d1_databases = [{
  ...existing,
  binding: 'DB',
  database_name: databaseName,
  database_id: databaseId,
}];

writeFileSync(output, JSON.stringify(config, null, 2) + '\n');
process.stdout.write(output + '\n');
