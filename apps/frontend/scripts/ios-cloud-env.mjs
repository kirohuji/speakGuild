// Prints FRONTEND_ENV_BASE64 for Xcode Cloud: only the VITE_ entries that a
// local `vite build` would use. Other secrets in .env* are never included.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entries = new Map();

// Same precedence as Vite in production mode: later files and later lines win.
for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) {
  const file = resolve(root, name);
  if (!existsSync(file)) continue;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?(VITE_[A-Z0-9_]+)\s*=\s*(.*)$/);
    if (match) entries.set(match[1], `${match[1]}=${match[2]}`);
  }
}

if (!entries.has('VITE_API_BASE_URL')) {
  console.error('VITE_API_BASE_URL not found in apps/frontend/.env*');
  process.exit(1);
}

console.error(`Included: ${[...entries.keys()].join(', ')}`);
process.stdout.write(Buffer.from(`${[...entries.values()].join('\n')}\n`).toString('base64'));
