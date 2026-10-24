import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, writeFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const dir = await mkdtemp(join(tmpdir(), "ggai-ollama-"));
const out = join(dir, "test.mjs");
try {
  const result = await build({
    stdin: { contents: `
      export * from './src/util/ollama.ts';
      export { detectCompatService } from './src/data/provider-params.ts';
      export { OpenAIAdapter } from './src/providers/openai.ts';
      export { fetchModels } from './src/api/fetchModels.ts';
    `, resolveDir: process.cwd(), loader: "ts" },
    bundle: true, platform: "node", target: "node18", format: "esm", write: false,
    plugins: [{ name: "obsidian-stub", setup(b) {
      b.onResolve({ filter: /^obsidian$/ }, () => ({ path: "obsidian", namespace: "mock" }));
      b.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
        contents: "export const requestUrl = (request) => globalThis.mockRequest(request);",
      }));
    } }],
  });
  await writeFile(out, result.outputFiles[0].text);
  const m = await import(pathToFileURL(out).href);
  for (const [input, expected] of [
    ["https://ollama.com", "https://ollama.com/v1"],
    [" https://ollama.com/ ", "https://ollama.com/v1"],
    ["https://ollama.com/v1/", "https://ollama.com/v1"],
    ["http://localhost:11434", "http://localhost:11434/v1"],
    ["http://127.0.0.1:11434", "http://127.0.0.1:11434/v1"],
    ["http://[::1]:11434", "http://[::1]:11434/v1"],
    ["https://api.z.ai/api/paas/v4", "https://api.z.ai/api/paas/v4"],
    ["https://api.z.ai", "https://api.z.ai"],
    ["https://ollama.com.example.org", "https://ollama.com.example.org"],
    ["https://proxy.example/ollama", "https://proxy.example/ollama"],
    ["https://ollama.com/api", "https://ollama.com/api"],
    ["https://ollama.com?x=1", "https://ollama.com?x=1"],
  ]) assert.equal(m.normalizeOpenAIBaseUrl(input), expected);
  assert.equal(m.detectCompatService("https://ollama.com", "deepseek-v3"), "ollama");
  assert.equal(m.ollamaRequestHeaders("https://ollama.com/v1")["User-Agent"], "GGAI-Core");
  for (const url of ["https://api.z.ai/api/paas/v4", "http://localhost:11434/v1", "https://ollama.com.example.org/v1", "invalid"]) {
    assert.deepEqual(m.ollamaRequestHeaders(url), {});
  }
  const legacy = { provider: "openai-compatible", baseUrl: "https://ollama.com", apiKeyRef: "openai-compatible-default", apiKey: "own-key" };
  assert.equal(m.resolveProfileApiKey(legacy, "other-service-key"), "own-key");
  assert.equal(m.resolveProfileApiKey({ ...legacy, apiKey: undefined }, "stored-key"), "stored-key");
  assert.equal(m.resolveProfileApiKey({ ...legacy, apiKeyRef: "custom" }, "shared-key"), "shared-key");
  assert.equal(m.resolveProfileApiKey({ ...legacy, baseUrl: "https://api.z.ai/api/paas/v4" }, "zai-key"), "zai-key");

  const requests = [];
  globalThis.mockRequest = async request => {
    requests.push(request);
    assert.equal(request.headers["User-Agent"], "GGAI-Core");
    return { status: 200, json: { data: [{ id: "model" }], choices: [{ message: { content: "ok" } }] } };
  };
  const adapter = new m.OpenAIAdapter("openai-compatible");
  const profile = { ...legacy, kind: "chat", model: "model", params: {} };
  await adapter.validate(profile, "test-key");
  assert.equal(requests.at(-1).url, "https://ollama.com/v1/models");
  assert.equal(requests.at(-1).headers.Authorization, "Bearer test-key");
  await adapter.chat({ profile, apiKey: "test-key", request: { messages: [{ role: "user", content: "hello" }] }, signal: new AbortController().signal });
  assert.equal(requests.at(-1).url, "https://ollama.com/v1/chat/completions");
  assert.equal(requests.at(-1).headers.Authorization, "Bearer test-key");
  await m.fetchModels({ baseUrl: "https://ollama.com", modelsEndpoint: "/models", modelsResponsePath: "data", isOpenAICompatible: true, authHeader: "Authorization", authPrefix: "Bearer " }, "test-key");
  assert.equal(requests.at(-1).url, "https://ollama.com/v1/models");
  assert.equal(requests.at(-1).headers.Authorization, "Bearer test-key");
  globalThis.mockRequest = async () => ({ status: 401, text: '{"error":{"message":"Unauthorized"}}' });
  assert.equal((await adapter.validate(profile, "test-key")).ok, false);
  console.log("Ollama URL, service detection, legacy key isolation and request tests passed.");
} finally {
  delete globalThis.mockRequest;
  await unlink(out).catch(() => {});
  await rmdir(dir);
}
