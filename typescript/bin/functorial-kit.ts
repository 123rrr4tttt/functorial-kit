#!/usr/bin/env node
import { resolve } from 'node:path';
import { runContributionCli, CONTRIBUTIONS_USAGE } from '../src/contribution-cli.ts';
import { writeScaffold } from '../src/init.ts';

const [command, dir, ...rest] = process.argv.slice(2);
if (command === 'init') {
  if (dir === undefined) {
    process.stderr.write('usage: functorial-kit init <dir> [--kit <dependency-spec>]\n');
    process.exit(2);
  }
  const kitIndex = rest.indexOf('--kit');
  const kitSpec = kitIndex >= 0 && rest[kitIndex + 1] !== undefined ? rest[kitIndex + 1]! : '^0.1.0';
  const written = writeScaffold(resolve(dir), { kitSpec });
  process.stdout.write(`${JSON.stringify({ command: 'init', dir: resolve(dir), written }, null, 2)}\n`);
} else if (command === 'contributions') {
  const cli = await runContributionCli([dir, ...rest].filter((value): value is string => value !== undefined));
  process.stdout.write(cli.output);
  process.exit(cli.status);
} else {
  process.stderr.write(`usage: functorial-kit init <dir> [--kit <dependency-spec>]\n${CONTRIBUTIONS_USAGE}\n`);
  process.exit(2);
}
