import { copyFile, readFile } from 'node:fs/promises';
const source = new URL('../src/protocol.ts', import.meta.url);
const dest = new URL('../../keeporganizedai-extension/src/mcp/protocol.ts', import.meta.url);
if (process.argv.includes('--check')) {
  if (!(await readFile(source)).equals(await readFile(dest)))
    throw Error('Run npm run sync:protocol');
} else await copyFile(source, dest);
