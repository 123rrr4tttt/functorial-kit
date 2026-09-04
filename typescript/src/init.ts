/** `functorial-kit init <dir>` — scaffold a project that runs the gates and one example law suite. */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface InitOptions {
  /** Dependency spec for functorial-kit in the generated package.json (e.g. `file:../kit` or `^0.1.0`). */
  readonly kitSpec: string;
}

export function scaffoldFiles(options: InitOptions): ReadonlyMap<string, string> {
  const files = new Map<string, string>();
  const put = (path: string, text: string) => files.set(path, text.endsWith('\n') ? text : `${text}\n`);

  put(
    'package.json',
    JSON.stringify(
      {
        name: 'functorial-project',
        private: true,
        type: 'module',
        scripts: { test: 'node --test "tests/**/*.test.ts"', typecheck: 'tsc --noEmit' },
        devDependencies: { 'functorial-kit': options.kitSpec, 'fast-check': '^4.5.0', typescript: '^5.9.0', '@types/node': '^24.0.0' },
      },
      null,
      2,
    ),
  );
  put(
    'tsconfig.json',
    JSON.stringify(
      {
        compilerOptions: {
          target: 'es2022',
          module: 'nodenext',
          moduleResolution: 'nodenext',
          strict: true,
          noUncheckedIndexedAccess: true,
          exactOptionalPropertyTypes: true,
          noImplicitOverride: true,
          noFallthroughCasesInSwitch: true,
          useUnknownInCatchVariables: true,
          allowImportingTsExtensions: true,
          verbatimModuleSyntax: true,
          noEmit: true,
          types: ['node'],
        },
        include: ['src', 'tests'],
      },
      null,
      2,
    ),
  );
  put(
    'functorial-kit.json',
    JSON.stringify(
      {
        version: 'functorial-kit-config.v1',
        core_paths: ['src/core'],
        shell_paths: ['src/shell'],
        test_paths: ['tests'],
        registries_dir: 'registries',
        sketches: 'sketches.json',
      },
      null,
      2,
    ),
  );
  put('registries/codecs.json', JSON.stringify({ version: 'kit-registry.codecs.v1', entries: [] }, null, 2));
  put('registries/vocabularies.json', JSON.stringify({ version: 'kit-registry.vocabularies.v1', entries: [] }, null, 2));
  put('registries/failures.json', JSON.stringify({ version: 'kit-registry.failures.v1', entries: [] }, null, 2));
  put('registries/ports.json', JSON.stringify({ version: 'kit-registry.ports.v1', entries: [{ name: 'Counter' }] }, null, 2));
  put(
    'sketches.json',
    JSON.stringify(
      {
        version: 'kit-sketches.v1',
        entries: [
          {
            shape: 'capability-interface',
            objects: [{ name: 'Counter', kind: 'record', owner: 'src/core/counter.ts' }],
            operations: [{ name: 'increment', order_depends_on: [] }, { name: 'read', order_depends_on: ['increment'] }],
            equations: [
              { claim: 'read twice observes the same value', class: 'testable', witness: 'test:read is idempotent' },
              { claim: 'increment(a); increment(b) = increment(b); increment(a)', class: 'testable', witness: 'test:increments commute' },
            ],
            failures: [],
            axes: { open: 'interpreters', closed: 'operations' },
            change: { kind: 'extension', declared_loss: [] },
          },
        ],
      },
      null,
      2,
    ),
  );
  put(
    'src/core/counter.ts',
    `/** Example port. Core: interface only; interpreters live in src/shell. */
export interface Counter {
  increment(by: number): Promise<void>;
  read(): Promise<number>;
}
`,
  );
  put(
    'src/shell/in-memory-counter.ts',
    `import type { Counter } from '../core/counter.ts';

export class InMemoryCounter implements Counter {
  #value = 0;
  async increment(by: number): Promise<void> {
    this.#value += by;
  }
  async read(): Promise<number> {
    return this.#value;
  }
}
`,
  );
  put(
    'tests/architecture.test.ts',
    `import { describeArchitectureGates } from 'functorial-kit';

describeArchitectureGates(new URL('..', import.meta.url).pathname);
`,
  );
  put(
    'tests/counter.laws.test.ts',
    `import { describePortLaws } from 'functorial-kit';
import { InMemoryCounter } from '../src/shell/in-memory-counter.ts';

describePortLaws('Counter', () => new InMemoryCounter(), {
  idempotent: [{ name: 'read is idempotent', run: (c) => c.read() }],
  ordered: [
    {
      name: 'increments commute',
      first: (c) => c.increment(2),
      second: (c) => c.increment(3),
      observe: (c) => c.read(),
      commutes: true,
    },
  ],
});
`,
  );
  put(
    'tests/example-codec.laws.test.ts',
    `import fc from 'fast-check';
import { describeCodecLaws, kitExampleCodec, type KitExample } from 'functorial-kit';

const arbitrary: fc.Arbitrary<KitExample> = fc.record({
  kind: fc.constant('kit-example.v1' as const),
  id: fc.string(),
  tags: fc.array(fc.string()),
  count: fc.integer(),
  nested: fc.record({ flag: fc.boolean(), note: fc.option(fc.string(), { nil: null }) }),
});

describeCodecLaws(kitExampleCodec, arbitrary);
`,
  );
  put('.gitignore', 'node_modules\n');
  return files;
}

export function writeScaffold(dir: string, options: InitOptions): readonly string[] {
  const written: string[] = [];
  for (const [rel, text] of scaffoldFiles(options)) {
    const full = join(dir, rel);
    if (existsSync(full)) continue;
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
    written.push(rel);
  }
  return written;
}
