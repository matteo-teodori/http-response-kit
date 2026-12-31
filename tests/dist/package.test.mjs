/**
 * The package as npm packs it: what attw and publint think of it, what its files must have and
 * must not, and whether an application that installs it compiles, bundles and runs.
 */
import test from 'node:test';
import assert from 'node:assert';
import { execFile, execSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPackage, createPackageFromTarballData } from '@arethetypeswrong/core';
import { publint } from 'publint';
import { formatMessage } from 'publint/utils';
import { build } from 'rolldown';

const require = createRequire(import.meta.url);
const manifest = require('../../package.json');
const root = fileURLToPath(new URL('../../', import.meta.url));

// An application that has installed the package.
const app = `${root}node_modules/.cache/consumer`;
rmSync(app, { recursive: true, force: true });
mkdirSync(app, { recursive: true });
// `npm publish --dry-run` hands that setting down to this command, which has to write its file.
execSync(`npm pack --silent --dry-run=false --pack-destination "${app}"`, { cwd: root });
const tarball = readFileSync(`${app}/${readdirSync(app).find((file) => file.endsWith('.tgz'))}`);
const packed = createPackageFromTarballData(tarball);
const files = packed.listFiles().map((path) => ({ path, text: packed.readFile(path) }));
for (const { path, text } of files) {
    mkdirSync(dirname(app + path), { recursive: true });
    writeFileSync(app + path, text);
}

test('attw finds nothing wrong with the types, in any module resolution', async () => {
    const { problems } = await checkPackage(packed);
    assert.deepStrictEqual(problems, []);
});

test('publint finds nothing wrong with the manifest', async () => {
    const { messages, pkg } = await publint({ pack: { tarball: new Uint8Array(tarball).buffer }, level: 'warning' });
    assert.deepStrictEqual(messages.map((message) => formatMessage(message, pkg)), []);
});

test('the files are what they should be', () => {
    const built = files.filter(({ path }) => path.includes('/dist/'));
    for (const entry of Object.keys(manifest.exports)) {
        const name = entry === '.' ? 'index' : entry.slice(2);
        if (name === 'package.json') continue;
        for (const extension of ['js', 'mjs', 'd.ts', 'd.mts']) assert.ok(built.some(({ path }) => path.endsWith(`/dist/${name}.${extension}`)), `${name}.${extension}`);
    }
    for (const { path, text } of built) {
        assert.match(path, /\.(d\.)?m?[jt]s$/); // no source maps
        // Without it a CommonJS file is not strict, and what throws in the sources fails in silence.
        if (path.endsWith('.js')) assert.match(text, /^"use strict";/, path);
        // The build strips these members. attw and publint do not notice when it stops.
        assert.ok(!/\.m?ts$/.test(path) || !text.includes('@internal'), `${path} declares internal members`);
        // No dependencies, not even in the types.
        const code = text.replace(/\/\*[\s\S]*?\*\//g, '');
        for (const [, name] of code.matchAll(/\b(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g)) assert.match(name, /^(\.\/|node:)/, path);
    }
});

test('an application compiles, with the oldest TypeScript and the newest', { concurrency: true }, async (t) => {
    const config = { target: 'es2022', lib: ['es2022'], types: [], strict: true, exactOptionalPropertyTypes: true, skipLibCheck: false, noEmit: true };
    // One text, read as an ES module, as CommonJS, and as what `node10` and bundlers make of a plain .ts.
    for (const extension of ['mts', 'cts', 'ts']) copyFileSync(new URL('./consumer.ts', import.meta.url), `${app}/app.${extension}`);
    // An error and a kit of one copy of the package, where the other copy expects its own.
    writeFileSync(`${app}/mixed.mts`, `
        import { createResponseKit } from 'http-response-kit';
        import { errorHandler } from 'http-response-kit/express';
        import { error, kit } from './app.cjs';
        export const both = [createResponseKit().error(error), errorHandler({ kit })];`);
    // The names that the types promise are those that the files export, no more and no less.
    const entries = Object.keys(manifest.exports).filter((entry) => entry !== './package.json');
    writeFileSync(`${app}/names.mts`, (await Promise.all(entries.map(async (entry, i) => {
        const specifier = manifest.name + entry.slice(1);
        const names = Object.keys(await import(specifier)).map((name) => `${name}: true`);
        return `import * as e${i} from '${specifier}'; export const n${i}: Record<keyof typeof e${i}, true> = { ${names} };`;
    }))).join('\n'));

    const all = ['app.mts', 'app.cts', 'mixed.mts', 'names.mts'];
    const programs = [
        ['typescript5', 'commonjs', 'node', ['app.ts']],
        ['typescript5', 'node16', 'node16', all],
        ['typescript5', 'esnext', 'bundler', ['app.ts', ...all]],
        ['typescript', 'nodenext', 'nodenext', all],
        ['typescript', 'esnext', 'bundler', ['app.ts', ...all]],
    ];
    await Promise.all(programs.map(([compiler, module, moduleResolution, names]) => {
        const { version } = require(`${compiler}/package.json`);
        const project = `${app}/tsconfig.${version}.${moduleResolution}.json`;
        writeFileSync(project, JSON.stringify({ compilerOptions: { ...config, module, moduleResolution }, files: names }));
        return t.test(`TypeScript ${version}, ${moduleResolution}`, async () => {
            const { error, stdout } = await new Promise((resolve) => {
                execFile(process.execPath, [`${root}node_modules/${compiler}/bin/tsc`, '-p', project, '--pretty', 'false'], (error, stdout) => { resolve({ error, stdout }); });
            });
            assert.strictEqual(stdout, '');
            assert.ifError(error);
        });
    }));
});

test('an application that only uses HttpError does not bundle the adapters', async () => {
    const entry = `${app}/bundle.mjs`;
    writeFileSync(entry, `export { HttpError } from 'http-response-kit';`);
    const { output: [{ code }] } = await build({ input: entry, platform: 'node', write: false });
    assert.match(code, /class HttpError/);
    assert.doesNotMatch(code, /instancePath/); // a word of the Fastify adapter
});
