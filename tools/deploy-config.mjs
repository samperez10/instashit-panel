// Deploy configuration and Wrangler helper utilities for deploy-panel.sh and
// deploy-panel.ps1.
//
// Default (no flags, backwards-compatible with deploy-panel.ps1):
//   Generates .wrangler.deploy.json from wrangler.jsonc using:
//     PANEL_NAME        Worker name
//     PANEL_DB_NAME     D1 database name
//     PANEL_DB_ID       D1 database UUID
//     PANEL_ACCOUNT_ID  Optional Cloudflare Account ID
//     PANEL_CONFIG      Output path (default: .wrangler.deploy.json)
//
// Helper modes used by deploy-panel.sh:
//   --read [path]                         Emit shell-safe saved config vars
//   --parse-d1-list [--find-name N | --find-id ID]
//   --parse-d1-create                     Extract D1 UUID from JSONC/TOML output
//   --parse-whoami                        Extract auth summary & accounts
//   --validate-worker <name>              Validate Cloudflare Worker name
//   --validate-db <name>                  Validate Cloudflare D1 database name
//   --validate-uuid <uuid>                Validate D1 UUID format
//   --lock-hash                           SHA-256 hash of package-lock.json
//   --run-deploy <cfg> <mode> <url-out>   Stream wrangler deploy & extract URL
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

function stripAnsi(text) {
  return String(text || '').replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
}

function shellQuote(value) {
  return `'${String(value || '').replace(/'/g, "'\\''")}'`;
}

function readStdin() {
  return readFileSync(0, 'utf8');
}

function writeDeployConfig() {
  const name = process.env.PANEL_NAME?.trim();
  const databaseName = process.env.PANEL_DB_NAME?.trim();
  const databaseId = process.env.PANEL_DB_ID?.trim();
  const accountId = process.env.PANEL_ACCOUNT_ID?.trim() || '';
  const output = process.env.PANEL_CONFIG?.trim() || '.wrangler.deploy.json';

  if (!name) throw new Error('PANEL_NAME is required.');
  if (!databaseName) throw new Error('PANEL_DB_NAME is required.');
  if (!databaseId) throw new Error('PANEL_DB_ID is required.');

  const config = JSON.parse(stripJsonc(readFileSync('wrangler.jsonc', 'utf8')));
  config.name = name;
  if (accountId) {
    config.account_id = accountId;
  } else {
    delete config.account_id;
  }
  const existing = Array.isArray(config.d1_databases) && config.d1_databases[0] ? config.d1_databases[0] : {};
  config.d1_databases = [{
    ...existing,
    binding: 'DB',
    database_name: databaseName,
    database_id: databaseId,
  }];

  writeFileSync(output, JSON.stringify(config, null, 2) + '\n');
  process.stdout.write(output + '\n');
}

function readSavedConfig(configPath) {
  const file = configPath || '.wrangler.deploy.json';
  if (!existsSync(file)) return;
  try {
    const cfg = JSON.parse(stripJsonc(readFileSync(file, 'utf8')));
    const db = Array.isArray(cfg.d1_databases) && cfg.d1_databases[0] ? cfg.d1_databases[0] : {};
    const fields = {
      SAVED_NAME: typeof cfg.name === 'string' ? cfg.name.trim() : '',
      SAVED_DB_NAME: typeof db.database_name === 'string' ? db.database_name.trim() : '',
      SAVED_DB_ID: typeof db.database_id === 'string' ? db.database_id.trim() : '',
      SAVED_ACCOUNT_ID: typeof cfg.account_id === 'string' ? cfg.account_id.trim() : '',
    };
    for (const [key, value] of Object.entries(fields)) {
      process.stdout.write(`${key}=${shellQuote(value)}\n`);
    }
  } catch {
    // Ignore malformed local deploy config; caller will regenerate it.
  }
}

function parseJsonArray(raw) {
  const cleaned = stripAnsi(raw).trim();
  if (!cleaned) return [];
  try {
    const parsed = JSON.parse(cleaned);
    return Array.isArray(parsed) ? parsed : [];
  } catch {}

  const start = cleaned.indexOf('[');
  if (start === -1) return [];
  let end = cleaned.lastIndexOf(']');
  while (end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1));
      if (Array.isArray(parsed)) return parsed;
    } catch {}
    end = cleaned.lastIndexOf(']', end - 1);
  }
  return [];
}

function parseD1List(args) {
  const rows = parseJsonArray(readStdin())
    .filter(row => row && typeof row === 'object')
    .map(row => ({
      name: String(row.name || '').trim(),
      id: String(row.uuid || row.id || '').trim(),
    }))
    .filter(row => row.name && row.id);

  if (args[0] === '--find-name') {
    const target = String(args[1] || '').trim();
    const match = rows.find(row => row.name === target);
    if (match) process.stdout.write(match.id);
    return;
  }
  if (args[0] === '--find-id') {
    const target = String(args[1] || '').trim().toLowerCase();
    const match = rows.find(row => row.id.toLowerCase() === target);
    if (match) process.stdout.write(match.name);
    return;
  }
  for (const row of rows) {
    process.stdout.write(`${row.name}\t${row.id}\n`);
  }
}

function parseD1Create() {
  const text = stripAnsi(readStdin());
  const patterns = [
    /"database_id"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i,
    /\bdatabase_id\s*=\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i,
    /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i,
  ];
  for (const re of patterns) {
    const match = re.exec(text);
    if (match) {
      process.stdout.write(match[1]);
      return;
    }
  }
}

function parseWhoami() {
  const text = stripAnsi(readStdin());
  const lines = text.split(/\r?\n/);

  let auth = '';
  for (const line of lines) {
    const oauthMatch = /logged in with an? (OAuth Token|API Token)(?:.*email\s+([^\s,]+))?/i.exec(line);
    if (oauthMatch) {
      const email = oauthMatch[2] ? oauthMatch[2].replace(/[.;:]+$/, '') : '';
      auth = email ? `${oauthMatch[1]} (${email})` : oauthMatch[1];
      break;
    }
  }
  if (auth) process.stdout.write(`AUTH\t${auth}\n`);

  const seen = new Set();
  for (const line of lines) {
    const match = /[│|]\s*([^│|\n]+?)\s*[│|]\s*([0-9a-f]{32})\s*[│|]/i.exec(line);
    if (match) {
      const name = match[1].trim();
      const id = match[2].trim();
      if (name && id && !seen.has(id)) {
        seen.add(id);
        process.stdout.write(`ACCOUNT\t${name}\t${id}\n`);
      }
    }
  }
}

function validateWorker(name) {
  const value = String(name || '').trim();
  if (!value) {
    process.stderr.write('Worker name cannot be empty.\n');
    process.exit(1);
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value)) {
    process.stderr.write(
      `Invalid Worker name '${value}'. Use 1-63 lowercase letters, digits, or hyphens (cannot start or end with a hyphen).\n`,
    );
    process.exit(1);
  }
}

function validateDb(name) {
  const value = String(name || '').trim();
  if (!value) {
    process.stderr.write('D1 database name cannot be empty.\n');
    process.exit(1);
  }
  if (value.toLowerCase() === 'db') {
    process.stderr.write(
      "'DB' is the Worker binding name, not the D1 database name. Choose a descriptive name like 'instashit-db'.\n",
    );
    process.exit(1);
  }
  if (!/^[a-z0-9][a-z0-9_-]{2,63}$/.test(value)) {
    process.stderr.write(
      `Invalid D1 database name '${value}'. Use 3-64 lowercase letters, digits, hyphens, or underscores, starting with a letter or digit.\n`,
    );
    process.exit(1);
  }
}

function validateUuid(id) {
  const value = String(id || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    process.stderr.write(`Invalid D1 database UUID '${value}'. Expected standard 36-character UUID.\n`);
    process.exit(1);
  }
}

function lockHash() {
  const target = existsSync('package-lock.json') ? 'package-lock.json' : 'package.json';
  const hash = createHash('sha256').update(readFileSync(target)).digest('hex');
  process.stdout.write(hash + '\n');
}

function extractDeployUrl(raw) {
  const text = stripAnsi(raw);
  const workersDev = [...text.matchAll(/https:\/\/[a-zA-Z0-9._-]+\.workers\.dev(?:\/[^\s)"'<>]*)?/g)]
    .map(m => m[0].replace(/[.,;:]+$/, ''));
  if (workersDev.length > 0) return workersDev[workersDev.length - 1];

  const ignoredHosts = /(?:^https:\/\/(?:developers|dash|blog|community)\.cloudflare\.com\b|^https:\/\/github\.com\b|^https:\/\/nodejs\.org\b)/i;
  const urls = [...text.matchAll(/https:\/\/[^\s)"'<>]+/g)]
    .map(m => m[0].replace(/[.,;:]+$/, ''))
    .filter(url => !ignoredHosts.test(url));
  return urls.length > 0 ? urls[urls.length - 1] : '';
}

function extractUrlFromOutputFile(filePath) {
  if (!filePath || !existsSync(filePath)) return '';
  let logFilePath = '';
  const targets = [];
  const raw = readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const entry = JSON.parse(trimmed);
      if (entry && entry.type === 'wrangler-session' && typeof entry.log_file_path === 'string') {
        logFilePath = entry.log_file_path;
      }
      if (entry && entry.type === 'deploy' && Array.isArray(entry.targets)) {
        for (const t of entry.targets) {
          if (typeof t !== 'string') continue;
          const clean = t.trim();
          if (/^https?:\/\//i.test(clean)) targets.push(clean);
          else if (/^[a-z0-9._-]+\.workers\.dev(?:\/.*)?$/i.test(clean)) targets.push(`https://${clean}`);
        }
      }
    } catch {}
  }
  const workersDev = targets.filter(u => /\.workers\.dev(?:\/|$)/i.test(u));
  if (workersDev.length > 0) return workersDev[workersDev.length - 1];
  if (targets.length > 0) return targets[targets.length - 1];
  if (logFilePath && existsSync(logFilePath)) {
    try {
      return extractDeployUrl(readFileSync(logFilePath, 'utf8'));
    } catch {}
  }
  return '';
}

function runDeploy(configPath, mode, urlOutPath) {
  if (!configPath || !mode) {
    process.stderr.write('Usage: deploy-config.mjs --run-deploy <config> <global|local|npx> [url-out]\n');
    process.exit(2);
  }
  let cmd;
  let cmdArgs;
  if (mode === 'local') {
    cmd = process.execPath;
    cmdArgs = ['node_modules/wrangler/bin/wrangler.js', 'deploy', '--config', configPath];
  } else if (mode === 'global') {
    cmd = 'wrangler';
    cmdArgs = ['deploy', '--config', configPath];
  } else {
    cmd = 'npx';
    cmdArgs = ['--yes', 'wrangler@4', 'deploy', '--config', configPath];
  }

  // Inherit full TTY stdio so interactive Wrangler prompts (such as registering
  // a workers.dev subdomain on a new Cloudflare account) work natively, while
  // Wrangler writes structured deploy targets to WRANGLER_OUTPUT_FILE_PATH.
  const outputFile = join(tmpdir(), `instashit-wrangler-out-${process.pid}-${Date.now()}.ndjson`);
  const env = { ...process.env, WRANGLER_OUTPUT_FILE_PATH: outputFile };
  const child = spawn(cmd, cmdArgs, { stdio: 'inherit', env });
  child.on('error', err => {
    try { rmSync(outputFile, { force: true }); } catch {}
    process.stderr.write(`error: failed to launch ${cmd}: ${err.message}\n`);
    process.exit(1);
  });
  child.on('close', (code, signal) => {
    let url = '';
    try {
      url = extractUrlFromOutputFile(outputFile);
    } finally {
      try { rmSync(outputFile, { force: true }); } catch {}
    }
    if (urlOutPath) {
      try {
        writeFileSync(urlOutPath, url);
      } catch {}
    }
    if (signal) process.exit(1);
    process.exit(code ?? 1);
  });
}

const [command, ...rest] = process.argv.slice(2);

switch (command) {
  case undefined:
    writeDeployConfig();
    break;
  case '--read':
    readSavedConfig(rest[0]);
    break;
  case '--parse-d1-list':
    parseD1List(rest);
    break;
  case '--parse-d1-create':
    parseD1Create();
    break;
  case '--parse-whoami':
    parseWhoami();
    break;
  case '--validate-worker':
    validateWorker(rest[0]);
    break;
  case '--validate-db':
    validateDb(rest[0]);
    break;
  case '--validate-uuid':
    validateUuid(rest[0]);
    break;
  case '--lock-hash':
    lockHash();
    break;
  case '--run-deploy':
    runDeploy(rest[0], rest[1], rest[2]);
    break;
  default:
    process.stderr.write(`Unknown option: ${command}\n`);
    process.exit(2);
}
