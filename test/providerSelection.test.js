const assert = require("assert");
const { createAIProvider } = require("../src/aiInsights/services/providerFactory");
const { GeminiProvider } = require("../src/aiInsights/services/geminiProvider");
const { OllamaProvider } = require("../src/aiInsights/services/ollamaProvider");

function run() {
  const originalProvider = process.env.AI_PROVIDER;

  try {
    process.env.AI_PROVIDER = "gemini";
    const geminiProvider = createAIProvider({ apiKey: "test-key", model: "gemini-flash-latest" });
    assert.ok(geminiProvider instanceof GeminiProvider);

    process.env.AI_PROVIDER = "ollama";
    const ollamaProvider = createAIProvider();
    assert.ok(ollamaProvider instanceof OllamaProvider);

    delete process.env.AI_PROVIDER;
    const defaultProvider = createAIProvider();
    assert.ok(defaultProvider instanceof OllamaProvider);

    console.log("Provider selection tests passed");
  } finally {
    if (originalProvider === undefined) {
      delete process.env.AI_PROVIDER;
    } else {
      process.env.AI_PROVIDER = originalProvider;
    }
  }
}

run();
