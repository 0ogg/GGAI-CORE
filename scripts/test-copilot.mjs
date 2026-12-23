import assert from "node:assert/strict";
import { build } from "esbuild";

const result = await build({
  stdin: { contents: `
    export { normalizeOpenAIBaseUrl } from './src/util/ollama.ts';
    export { copilotRequestHeaders } from './src/util/copilot.ts';
    export { detectCompatService, COMPAT_PRESET_BASE_URL } from './src/data/provider-params.ts';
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
const m = await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].text).toString("base64"));

const BASE = "https://api.githubcopilot.com";
const HEADER = "Copilot-Integration-Id";
assert.equal(m.COMPAT_PRESET_BASE_URL.copilot, BASE);
for (const input of [BASE, `${BASE}/`, `${BASE}/v1`, `${BASE}/v1/`]) assert.equal(m.normalizeOpenAIBaseUrl(input), BASE);
assert.equal(m.detectCompatService(BASE, "deepseek-v3"), "copilot");
assert.ok(m.copilotRequestHeaders("https://api.business.githubcopilot.com/models")[HEADER]);
for (const url of ["https://api.openai.com/v1", "https://api.githubcopilot.com.example.org", "https://evilgithubcopilot.com", "http://api.githubcopilot.com", "invalid"]) {
  assert.deepEqual(m.copilotRequestHeaders(url), {});
}

let last;
globalThis.mockRequest = async (request) => {
  last = request;
  return { status: 200, json: {
    data: [
      { id: "chat", supported_endpoints: ["/chat/completions"] },
      { id: "responses-only", supported_endpoints: ["/responses"] },
      { id: "unspecified" },
    ],
    choices: [{ message: { content: "ok" } }],
  } };
};
const check = (path) => {
  assert.equal(last.url, BASE + path);
  assert.equal(last.headers[HEADER], "copilot-developer-cli");
  assert.equal(last.headers.Authorization, "Bearer k");
};
const adapter = new m.OpenAIAdapter("openai-compatible");
const profile = { provider: "openai-compatible", baseUrl: `${BASE}/v1`, kind: "chat", model: "chat", params: {} };
const call = { profile, apiKey: "k", request: { messages: [{ role: "user", content: "hi" }] }, signal: new AbortController().signal };
assert.equal((await adapter.validate(profile, "k")).ok, true);
check("/models");
await adapter.chat(call);
check("/chat/completions");
globalThis.fetch = async (url, init) => { last = { url, headers: init.headers }; return new Response("data: [DONE]\n\n"); };
for await (const _ of adapter.chatStream(call)) { /* 소비만 */ }
check("/chat/completions");

const provider = { name: "OpenAI Compatible", baseUrl: `${BASE}/v1`, modelsEndpoint: "/models", modelsResponsePath: "data", isOpenAICompatible: true, authHeader: "Authorization", authPrefix: "Bearer " };
assert.deepEqual((await m.fetchModels(provider, "k")).map((x) => x.id), ["chat", "unspecified"]);
check("/models");
const other = await m.fetchModels({ ...provider, baseUrl: "https://api.example.com/v1" }, "k");
assert.equal(other.length, 3);
assert.equal(last.headers[HEADER], undefined);

globalThis.mockRequest = async (request) => {
  assert.equal(request.throw, false);
  return { status: 400, text: "Personal Access Tokens are not supported", get json() { throw new Error("not json"); } };
};
await assert.rejects(m.fetchModels(provider, "k"), /400.*Personal Access Tokens are not supported/);
console.log("Copilot URL, header, model filter and error message tests passed.");
