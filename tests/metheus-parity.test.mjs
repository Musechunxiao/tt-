// Request-level Metheus parity loop. Compile this checkout's existing test
// entries first: npm run test:build. Run: node --test tests/metheus-parity.test.mjs
// These fixtures assert exact manual-prompt equality under Metheus defaults;
// a request difference is not itself a visual or content-filter symptom.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { deflateSync, inflateSync, crc32 } from 'node:zlib';
import { installHost, loopbackFetch } from './helpers/host.mjs';

installHost();
const generation = await import('./.dist/generation.mjs');
const api = await import('./.dist/api.mjs');

function png(width = 8, height = 8) {
  const chunk = (tag, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(Buffer.concat([Buffer.from(tag), data])) >>> 0);
    return Buffer.concat([length, Buffer.from(tag), data, checksum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 3] = 180;
      raw[row + 2 + x * 3] = 180;
      raw[row + 3 + x * 3] = 180;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

const image = png();
const rgb = Buffer.alloc(8 * 8 * 3, 180).toString('base64');
const requests = [];
const probes = [];
let nativeFormat = 'rgb';
let nativeError = '';
let healthStatus = 200;
const server = createServer((req, res) => {
  const url = req.url?.split('?')[0];
  const chunks = [];
  req.on('data', chunk => { chunks.push(chunk); });
  req.on('end', () => {
    const send = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if ((url === '/health' || url === '/sdapi/v1/options') && req.method === 'GET') {
      probes.push(`${req.method} ${url}`);
      return send(url === '/health' ? healthStatus : 200, { status: 'ok', model: 'offline-fixture' });
    }
    if (url === '/api/sd/ping' && req.method === 'POST') {
      probes.push(`${req.method} ${url}`);
      return send(200, {});
    }
    if (url === '/api/sd/generate' && req.method === 'POST') {
      const rawBody = Buffer.concat(chunks);
      requests.push({ route: url, rawBody, payload: JSON.parse(rawBody.toString('utf8')) });
      return send(200, { images: [image], info: JSON.stringify({ seed: 24680, width: 8, height: 8 }) });
    }
    if ((url === '/sdapi/v1/txt2img' || url === '/generate') && req.method === 'POST') {
      const rawBody = Buffer.concat(chunks);
      requests.push({ route: url, rawBody, payload: JSON.parse(rawBody.toString('utf8')) });
      if (url === '/generate') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (nativeError) {
          res.end(`data: ${JSON.stringify({ type: 'error', message: nativeError })}\n\n`);
          return;
        }
        res.end(`data: ${JSON.stringify({ type: 'progress', step: 1, total_steps: 1, percent: 100 })}\n\ndata: ${JSON.stringify({ type: 'complete', format: nativeFormat, width: 8, height: 8, image: rgb, seed: 24680 })}\n`);
        return;
      }
      return send(200, { images: [image], info: JSON.stringify({ seed: 24680 }) });
    }
    return send(404, { error: `unexpected fixture route: ${req.method} ${url}` });
  });
});

const port = await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const origin = `http://127.0.0.1:${port}`;
const restoreFetch = loopbackFetch(origin);
const initialBackend = generation.settings.defaultBackend;
const initialA1111 = generation.settings.a1111;

after(async () => {
  restoreFetch();
  generation.settings.defaultBackend = initialBackend;
  generation.settings.a1111 = initialA1111;
  await new Promise(resolve => server.close(resolve));
});

function configureMetheus(overrides = {}) {
  generation.settings.defaultBackend = 'webui';
  generation.settings.a1111 = {
    ...api.a1111Defaults(),
    apiFlavor: 'metheus',
    mode: 'direct',
    url: origin,
    ...overrides,
  };
}

function promptInsertion(base, final) {
  const at = final.indexOf(base);
  assert.notEqual(at, -1, `final prompt must retain fixture bytes: ${JSON.stringify(final)}`);
  return {
    prefix: final.slice(0, at),
    suffix: final.slice(at + base.length),
    inputUtf8Bytes: Buffer.byteLength(base),
    finalUtf8Bytes: Buffer.byteLength(final),
  };
}

function assertRgbPixels(url) {
  const bytes = Buffer.from(url.split(',')[1], 'base64');
  const idat = [];
  for (let pos = 8; pos < bytes.length;) {
    const length = bytes.readUInt32BE(pos);
    const tag = bytes.toString('ascii', pos + 4, pos + 8);
    const end = pos + 8 + length;
    assert.equal(bytes.readUInt32BE(end), crc32(bytes.subarray(pos + 4, end)) >>> 0);
    if (tag === 'IDAT') idat.push(bytes.subarray(pos + 8, end));
    pos = end + 4;
  }
  const scanlines = inflateSync(Buffer.concat(idat));
  const expected = Buffer.alloc((8 * 3 + 1) * 8, 180);
  for (let y = 0; y < 8; y++) expected[y * 25] = 0;
  assert.deepEqual(scanlines, expected);
}

test('Metheus direct request captures snapshot prompt and transport fields', async () => {
  requests.length = 0;
  const fixturePrompt = 'A red bicycle beside a window.\n雨后，路牌写着“hello”。 literal \\n stays literal.';
  const fixtureNl = 'soft window light';
  const fixtureNegative = 'extra limbs';
  configureMetheus({
    qualityTags: 'quality prefix',
    negativePrompt: 'default avoid',
    metheusAppendNegative: true,
    metheusLoraSpec: 'line-art@0.8\ncolour@1.25',
    steps: 7,
    portraitSize: '640×960',
    landscapeSize: '1024×768',
  });

  // Freeze the settings at the generation seam, then mutate live settings to
  // prove the request is driven by the captured snapshot rather than globals.
  const snapshot = generation.captureGenerationSnapshot();
  generation.settings.a1111.qualityTags = 'MUTATED AFTER SNAPSHOT';
  generation.settings.a1111.negativePrompt = 'MUTATED NEGATIVE';
  generation.settings.a1111.metheusLoraSpec = 'MUTATED-LORA@2';
  const output = await generation.generateImage({
    prompt: fixturePrompt,
    nl: fixtureNl,
    negative: fixtureNegative,
    seed: 1234,
    size: 'landscape',
  }, undefined, {}, snapshot);

  assert.equal(requests.length, 1, 'exactly one final Metheus request should be captured');
  const { route, payload: body, rawBody } = requests[0];
  assert.equal(route, '/generate');
  const expectedPrompt = `quality prefix, ${fixturePrompt}, soft window light, avoid: default avoid, extra limbs`;
  const insertion = promptInsertion(fixturePrompt, body.prompt);
  const report = {
    route,
    handEnteredPrompt: fixturePrompt,
    finalPrompt: body.prompt,
    relativeToHandEntered: insertion,
    expectedSettingsBehavior: {
      qualityPrefix: 'quality prefix',
      naturalLanguageSuffix: ', soft window light',
      negativeTextSuffix: ', avoid: default avoid, extra limbs',
      negativeConditioningField: 'omitted by Metheus contract',
      loras: [{ name: 'line-art', pct: 80 }, { name: 'colour', pct: 125 }],
      seed: 1234,
      steps: 7,
      size: '1024×768',
    },
    unattributedPromptBytes: body.prompt === expectedPrompt ? '' : 'present',
    requestBody: body,
    rawBodyUtf8: rawBody.toString('utf8'),
    rawBodyByteLength: rawBody.length,
  };
  console.log(`METHEUS_PARITY ${JSON.stringify(report)}`);

  assert.deepEqual(Object.keys(body).sort(), ['height', 'loras', 'prompt', 'seed', 'steps', 'width']);
  assert.equal(body.prompt, expectedPrompt, 'all prompt bytes must be attributable to snapshot settings or fixture inputs');
  assert.equal(body.steps, 7);
  assert.equal(body.width, 1024);
  assert.equal(body.height, 768);
  assert.equal(body.seed, 1234);
  assert.deepEqual(body.loras, [{ name: 'line-art', pct: 80 }, { name: 'colour', pct: 125 }]);
  assert.deepEqual(rawBody, Buffer.from(JSON.stringify({
    prompt: expectedPrompt,
    steps: 7,
    width: 1024,
    height: 768,
    seed: 1234,
    loras: [{ name: 'line-art', pct: 80 }, { name: 'colour', pct: 125 }],
  }), 'utf8'), 'final HTTP JSON body must match expected UTF-8 bytes');
  assert.equal(output.seed, 24680, 'response seed is returned separately from submitted seed');
  assert.equal(output.size, 'landscape');
  assert.equal(output.backend, 'webui');
  assertRgbPixels(output.result.url);
});

test('Metheus direct connection test verifies its health endpoint', async () => {
  probes.length = 0;
  configureMetheus({ mode: 'direct' });
  const result = await api.testA1111Connection(generation.settings.a1111);
  assert.equal(result.mode, 'direct');
  assert.deepEqual(result.models, []);
  assert.ok(probes.includes('GET /health'));
});

test('Metheus server mode verifies the TT proxy without probing direct HTTP', async () => {
  probes.length = 0;
  configureMetheus({ mode: 'server' });
  const result = await api.testA1111Connection(generation.settings.a1111);
  assert.equal(result.mode, 'server');
  assert.ok(probes.includes('POST /api/sd/ping'));
  assert.equal(probes.includes('GET /health'), false);
});

test('Metheus server mode uses the compatible TT proxy with image JSON', async () => {
  requests.length = 0;
  configureMetheus({ mode: 'server', qualityTags: '', negativePrompt: '', metheusLoraSpec: '', steps: 1 });
  const snapshot = generation.captureGenerationSnapshot();
  const output = await generation.generateImage({ prompt: 'one adult figure in a quiet studio', seed: 77, size: 'portrait' }, undefined, {}, snapshot);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].route, '/api/sd/generate');
  assert.equal(requests[0].payload.url, origin);
  assert.equal(requests[0].payload.auth, '');
  assert.equal(requests[0].payload.prompt, 'one adult figure in a quiet studio');
  assert.equal('output_format' in requests[0].payload, false);
  assert.equal(output.seed, 24680);
  assert.deepEqual([output.meta.width, output.meta.height], [8, 8]);
  assertRgbPixels(output.result.url);
});

test('Metheus native raw RGB events are converted to valid PNG data URLs', async () => {
  requests.length = 0;
  nativeFormat = 'raw';
  configureMetheus({ mode: 'direct', qualityTags: '', negativePrompt: '', metheusLoraSpec: '', steps: 1 });
  const snapshot = generation.captureGenerationSnapshot();
  const output = await generation.generateImage({ prompt: 'a red bicycle', seed: 8, size: 'portrait' }, undefined, {}, snapshot);
  nativeFormat = 'rgb';
  assert.equal(requests[0].route, '/generate');
  assert.match(output.result.url, /^data:image\/png;base64,/);
  assert.deepEqual([output.meta.width, output.meta.height], [8, 8]);
  assertRgbPixels(output.result.url);
});

test('Metheus preflight failure does not switch transport', async () => {
  probes.length = 0;
  requests.length = 0;
  configureMetheus();
  healthStatus = 503;
  try {
    await assert.rejects(api.testA1111Connection(generation.settings.a1111), /HTTP 503/);
    assert.deepEqual(probes, ['GET /health']);
    assert.equal(requests.length, 0);
  } finally {
    healthStatus = 200;
  }
});

test('Metheus SSE errors surface without resubmission or proxy fallback', async () => {
  requests.length = 0;
  configureMetheus();
  nativeError = 'Request refused by service policy';
  try {
    await assert.rejects(generation.generateImage({ prompt: 'a red bicycle', seed: 8, size: 'portrait' }, undefined, {}, generation.captureGenerationSnapshot()), /Request refused by service policy/);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].route, '/generate');
  } finally {
    nativeError = '';
  }
});

test('empty Metheus settings do not add unconditional prompt, negative, or LoRA bytes', async () => {
  requests.length = 0;
  const fixturePrompt = 'A red bicycle beside a window.';
  configureMetheus({
    qualityTags: '',
    negativePrompt: '',
    metheusLoraSpec: '',
    steps: 4,
    portraitSize: '640×960',
    landscapeSize: '1024×768',
  });
  const snapshot = generation.captureGenerationSnapshot();
  const output = await generation.generateImage({ prompt: fixturePrompt, seed: 99, size: 'portrait' }, undefined, {}, snapshot);

  assert.equal(requests.length, 1);
  const { payload: body, rawBody } = requests[0];
  const report = {
    route: requests[0].route,
    handEnteredPrompt: fixturePrompt,
    finalPrompt: body.prompt,
    relativeToHandEntered: promptInsertion(fixturePrompt, body.prompt),
    expectedSettingsBehavior: {
      qualityPrefix: '',
      naturalLanguageSuffix: '',
      negativeTextSuffix: '',
      negativeConditioningField: 'omitted by Metheus contract',
      loras: [],
      seed: 99,
      steps: 4,
      size: '640×960',
    },
    unconditionalInsertionDetected: body.prompt !== fixturePrompt
      || 'negative_prompt' in body
      || 'loras' in body,
    requestBody: body,
    rawBodyUtf8: rawBody.toString('utf8'),
  };
  console.log(`METHEUS_PARITY_CONTROL ${JSON.stringify(report)}`);

  assert.deepEqual(Object.keys(body).sort(), ['height', 'prompt', 'seed', 'steps', 'width']);
  assert.equal(body.prompt, fixturePrompt);
  assert.equal(body.steps, 4);
  assert.equal(body.width, 640);
  assert.equal(body.height, 960);
  assert.equal(body.seed, 99);
  assert.equal(output.seed, 24680);
  assert.equal(report.unconditionalInsertionDetected, false);
});

test('default Metheus settings preserve exact manual prompt parity', async () => {
  requests.length = 0;
  const fixturePrompt = 'A red bicycle beside a window.';
  configureMetheus();
  const snapshot = generation.captureGenerationSnapshot();
  await generation.generateImage({ prompt: fixturePrompt, negative: 'extra limbs', seed: 42, size: 'portrait' }, undefined, {}, snapshot);

  assert.equal(requests.length, 1);
  const { payload: body, rawBody } = requests[0];
  const expectedPrompt = fixturePrompt;
  console.log(`METHEUS_PARITY_DEFAULTS ${JSON.stringify({
    route: requests[0].route,
    handEnteredPrompt: fixturePrompt,
    finalPrompt: body.prompt,
    relativeToHandEntered: promptInsertion(fixturePrompt, body.prompt),
    classification: 'default negativePrompt remains stored but append-negative is disabled',
    exactManualPromptParity: body.prompt === fixturePrompt,
    requestBody: body,
    rawBodyUtf8: rawBody.toString('utf8'),
  })}`);
  assert.deepEqual(body, {
    prompt: fixturePrompt,
    steps: 28,
    width: 832,
    height: 1216,
    seed: 42,
  });

  assert.equal(body.prompt, expectedPrompt);
});

test('cleared settings preserve internal UTF-8/newlines but trim boundary whitespace', async () => {
  requests.length = 0;
  const fixturePrompt = ' \tA red bicycle.\n雨后路牌：“hello”。 literal \\n\r\n ';
  configureMetheus({ negativePrompt: '', loraSpec: 'A1111-only-unused@1' });
  const snapshot = generation.captureGenerationSnapshot();
  await generation.generateImage({ prompt: fixturePrompt, seed: 0, size: 'portrait' }, undefined, {}, snapshot);

  assert.equal(requests.length, 1);
  const { payload: body } = requests[0];
  const expected = 'A red bicycle.\n雨后路牌：“hello”。 literal \\n';
  assert.deepEqual(Buffer.from(body.prompt, 'utf8'), Buffer.from(expected, 'utf8'));
  assert.equal(body.seed, 0, 'zero remains a fixed seed at the generation seam');
  assert.equal('loras' in body, false, 'A1111 LoRA settings do not leak into the Metheus dialect');
  console.log(`METHEUS_PARITY_TRIM ${JSON.stringify({
    handEnteredPrompt: fixturePrompt,
    finalPrompt: body.prompt,
    classification: 'String.trim on boundaries; internal Unicode/newline/literal-backslash bytes preserved',
  })}`);
});
