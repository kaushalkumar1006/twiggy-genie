import { describe, expect, it } from "vitest";
import { cartPreviewCommand, mcpEndpoint } from "./runtime.js";

describe("hosted runtime", () => {
  it("uses only HTTPS public MCP in production", () => {
    const prod = { NODE_ENV: "production" };
    expect(mcpEndpoint({ ...prod, RENDER_EXTERNAL_URL: "https://api.example.org" })).toBe("https://api.example.org/mcp");
    for (const MCP_URL of ["", "http://example.org/mcp", "https://localhost/mcp", "https://127.0.0.1/mcp", "https://api.example.org/mcp?key=value"]) {
      expect(() => mcpEndpoint({ ...prod, MCP_URL })).toThrow();
    }
  });
  it("routes explicit standalone previews without model mutations", () => {
    for (const text of ["Preview my current cart only.", "preview_order", "Show me a preview", "Please preview my cart!", "Mera cart ka preview dikhao", "मेरा कार्ट दिखाओ"]) {
      expect(cartPreviewCommand(text)).toBe(true);
    }
    for (const text of ["add two and preview", "don't preview", "confirm order", "preview then checkout", "mera cart ka preview dikhao aur add karo"]) {
      expect(cartPreviewCommand(text)).toBe(false);
    }
  });
});