const assert = require("assert");
const { GeminiProvider } = require("../src/aiInsights/services/geminiProvider");

async function run() {
  const successClient = {
    models: {
      generateContent: async ({ model, contents }) => {
        assert.strictEqual(model, "gemini-flash-latest");
        assert.strictEqual(contents, "test prompt");
        return { text: "```json\n{\"summary\":{\"financialHealthScore\":87}}\n```" };
      }
    }
  };

  const provider = new GeminiProvider({
    apiKey: "test-key",
    model: "gemini-flash-latest",
    clientFactory: () => successClient
  });

  const text = await provider.generate("test prompt");
  assert.strictEqual(text, "```json\n{\"summary\":{\"financialHealthScore\":87}}\n```");

  const missingKeyProvider = new GeminiProvider({
    apiKey: "",
    model: "gemini-flash-latest",
    clientFactory: () => successClient
  });

  await assert.rejects(async () => missingKeyProvider.generate("test prompt"), /GEMINI_API_KEY/);

  const fallbackTextClient = {
    models: {
      generateContent: async () => ({
        candidates: [{
          content: {
            parts: [{ text: "fallback text" }]
          }
        }]
      })
    }
  };

  const fallbackProvider = new GeminiProvider({
    apiKey: "test-key",
    model: "gemini-flash-latest",
    clientFactory: () => fallbackTextClient
  });

  const fallbackText = await fallbackProvider.generate("test prompt");
  assert.strictEqual(fallbackText, "fallback text");

  console.log("GeminiProvider tests passed");
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
