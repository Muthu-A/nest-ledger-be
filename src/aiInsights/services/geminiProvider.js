const { GoogleGenAI } = require("@google/genai");
const { AIProvider } = require("./aiProvider");

class GeminiProvider extends AIProvider {
  constructor(options = {}) {
    super();
    this.apiKey = options.apiKey ?? process.env.GEMINI_API_KEY;
    this.model = options.model ?? process.env.GEMINI_MODEL ?? "gemini-flash-latest";
    this.clientFactory = options.clientFactory || ((apiKey) => new GoogleGenAI({ apiKey }));
    this.client = options.client || null;
  }

  getClient() {
    if (this.client) return this.client;
    if (!this.apiKey) {
      throw new Error("GEMINI_API_KEY is not configured");
    }

    this.client = this.clientFactory(this.apiKey);
    return this.client;
  }

  async generate(prompt) {
    const client = this.getClient();
    const response = await client.models.generateContent({
      model: this.model,
      contents: prompt
    });

    if (typeof response?.text === "string" && response.text.trim()) {
      return response.text;
    }

    const flattened = (response?.candidates || [])
      .flatMap((candidate) => candidate?.content?.parts || [])
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("");

    if (flattened.trim()) {
      return flattened;
    }

    if (typeof response?.output_text === "string" && response.output_text.trim()) {
      return response.output_text;
    }

    throw new Error("Gemini response did not contain text output");
  }
}

module.exports = {
  GeminiProvider
};
