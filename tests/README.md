# Offline regression harness

Run `npm test` from this checkout. The script uses the locally installed Vite/Vue
toolchain to rebuild the current TypeScript exports and actual Vue CSS into
`tests/.dist/` (ignored), then runs Node's built-in test runner. No prebuilt test
bundle, browser, API key, paid image service, or npm download is used.

`npm run test:build` only rebuilds the test entries. `npm run build` is the
production bundle. The repository's existing `tsconfig.check.json` currently
reports host API typing errors outside this change, so it is not a release gate.
Use Node 22+ (the PNG fixture uses `node:zlib`'s `crc32`). Install the exact
dependencies in `package.json` beforehand; `npm test` never installs anything.

The confirmed seams are public A1111/Metheus backend functions, actual automatic
prompt construction with captured environments, host settings hydration,
generation snapshots, image-plan/tag round trips, evidence checking, and compiled
CSS layering. Network fixtures bind a random `127.0.0.1` port and reject other
fetch destinations. They cannot prove device CORS, model visual quality, or real
host/proxy interoperability.

The ignored legacy `test/run.mjs` and `test/a1111.mjs` are not part of this suite.
Relevant API/PNG/proxy/direct/busy/LoRA/evidence cases were ported from the former;
retired SDXL/Anima preset and nonexistent OpenAI cases were deliberately excluded.
