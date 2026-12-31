import { defineConfig } from 'rolldown';
import { dts } from 'rolldown-plugin-dts';

const input = {
    index: 'src/index.ts',
    express: 'src/adapters/express.ts',
    fastify: 'src/adapters/fastify.ts',
    koa: 'src/adapters/koa.ts',
    hono: 'src/adapters/hono.ts',
    schemas: 'src/schemas/index.ts',
    context: 'src/context.ts',
};

/** One file for each entry, and `shared` for what they have in common. No hashes: the names stay the same. */
const files = (extension: string) => ({ entryFileNames: `[name]${extension}`, chunkFileNames: `[name]${extension}` });

// No source maps: the output is not minified, and keeps its comments.
export default defineConfig([
    {
        input,
        platform: 'node',
        transform: { target: 'node20' }, // the oldest that `engines` promises
        output: [
            // ES modules are always strict, CommonJS only where it says so: without it the code would change meaning.
            { ...files('.js'), format: 'cjs', strict: true, cleanDir: true },
            { ...files('.mjs'), format: 'esm', minifyInternalExports: false },
        ],
    },
    {
        input,
        // `stripInternal` is in tsconfig.json: compiler options given here do not reach TypeScript 7.
        plugins: [dts({ dtsOnly: true })],
        output: [files('.d.ts'), files('.d.mts')],
    },
]);
