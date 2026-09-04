#!/usr/bin/env node
import { resolve } from 'node:path';
import { writeScaffold } from '../src/init.ts';

const [command, dir, ...rest] = process.argv.slice(2);
if (command !== 'init' || dir === undefined) {
  process.stderr.write('usage: functorial-kit init <dir> [--kit <dependency-spec>]\n');
  process.exit(2);
}
const kitIndex = rest.indexOf('--kit');
const kitSpec = kitIndex >= 0 && rest[kitIndex + 1] !== undefined ? rest[kitIndex + 1]! : '^0.1.0';
const written = writeScaffold(resolve(dir), { kitSpec });
process.stdout.write(`${JSON.stringify({ command: 'init', dir: resolve(dir), written }, null, 2)}\n`);
