// The .test.mjs files here call server code that t3_api does not provide, so they need a T3 Code checkout.
// Everything they share with the server, such as Effect, must come from that checkout.
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

if (!process.env.T3_ROOT) throw new Error('Set T3_ROOT to a T3 Code checkout with its dependencies installed.');
const t3 = resolve(process.env.T3_ROOT);
const { appModules } = await import(pathToFileURL(join(t3, 'packages/plugin-api/src/federation.ts')));
const server = pathToFileURL(join(t3, 'apps/server/package.json')).href;
const here = pathToFileURL(resolve(import.meta.dirname, '..')).href;

registerHooks({
  resolve(specifier, context, next) {
    if (!context.parentURL?.startsWith(here) || !/^(t3_api|@t3tools|@effect|effect)\//.test(specifier))
      return next(specifier, context);
    const name = specifier.startsWith('t3_api/') ? appModules[specifier.slice(7)].module : specifier;
    return next(name, { ...context, parentURL: server });
  },
});
