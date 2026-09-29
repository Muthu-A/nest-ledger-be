const { OllamaProvider } = require("./ollamaProvider");
const { GeminiProvider } = require("./geminiProvider");

function createAIProvider(options = {}) {
  const configuredProvider = (options.provider || process.env.AI_PROVIDER || "ollama").toLowerCase();

  if (configuredProvider === "gemini") {
    return new GeminiProvider(options);
  }

  if (configuredProvider === "ollama") {
    return new OllamaProvider(options);
  }

  console.warn(`Unsupported AI_PROVIDER value "${configuredProvider}". Falling back to ollama.`);
  return new OllamaProvider(options);
}

module.exports = {
  createAIProvider
};
