export function mcpEndpoint(env: NodeJS.ProcessEnv = process.env) {
  const hosted = env.RENDER_EXTERNAL_URL;
  const target = env.MCP_URL || (hosted ? new URL("/mcp", hosted).href : undefined);
  if (!target && env.NODE_ENV === "production") throw Error("Production requires a public MCP_URL or RENDER_EXTERNAL_URL");
  const url = new URL(target ?? "http://127.0.0.1:4000/mcp");
  if (url.username || url.password || url.search || url.hash ||
      (env.NODE_ENV === "production" && (url.protocol !== "https:" ||
       ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"].includes(url.hostname)))) {
    throw Error("Invalid MCP endpoint. Use a public HTTPS URL in production.");
  }
  return url.href;
}

// Only standalone requests for the existing cart. Mixed edit/preview turns still use the agent.
export function cartPreviewCommand(text: string) {
  const normalized = text.trim().normalize("NFC").toLowerCase().replace(/[-_\s]+/g, " ");
  if (/^(?:please )?(?:(?:mera |mere )?cart (?:ka )?preview (?:dikhao|dikha do)|मेरा कार्ट दिखाओ|कार्ट का प्रीव्यू दिखाओ)[.!?]*$/.test(normalized)) return true;
  return /^(?:please )?(?:show (?:me )?(?:(?:a|the) )?)?(?:preview(?: (?:my |the )?(?:current |existing )?(?:cart|order))?|(?:cart|order) preview)(?: only)?(?: please)?[.!?]*$/.test(
    normalized
  );
}