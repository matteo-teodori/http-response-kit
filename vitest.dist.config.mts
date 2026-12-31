import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const dist = fileURLToPath(new URL('dist/', import.meta.url)).replaceAll('\\', '/');

/** The tests import the sources: here they get what `npm run build` made of them. */
const onPackage = (name: string, extension: string) => ({
    resolve: {
        alias: [
            { find: /^(\.\.\/)+src\/(adapters\/)?(express|fastify|koa|hono|schemas|context)$/, replacement: `${dist}$3.${extension}` },
            { find: /^(\.\.\/)+src(\/.*)?$/, replacement: `${dist}index.${extension}` },
        ],
    },
    test: {
        name,
        include: ['tests/**/*.test.ts'],
        exclude: ['tests/docs.test.ts'], // it reads the sources
        testTimeout: 30_000,
        server: { deps: { external: [/\/dist\//] } },
    },
});

/**
 * Every test again on the built package, in both module formats: a new version of the build tool can break
 * what is right in the sources. tests/dist has the tests that also run where vitest does not, on Node 20.
 */
export default defineConfig({
    test: { projects: [onPackage('esm', 'mjs'), onPackage('commonjs', 'js')] },
});
