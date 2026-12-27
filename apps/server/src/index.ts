import "dotenv/config";
import { mcpEndpoint } from "./runtime.js";
import { createApp } from "./app.js";

const port = Number(process.env.PORT ?? "4000");
if (!process.env.TOKEN_PEPPER) throw new Error("Set TOKEN_PEPPER before starting the API");
if (process.env.NODE_ENV === "production") {
  mcpEndpoint();
  if (!process.env.DATABASE_URL || !process.env.WEB_ORIGIN) throw Error("Set DATABASE_URL and WEB_ORIGIN");
  for (const origin of process.env.WEB_ORIGIN.split(",")) {
    const url = new URL(origin.trim());
    if (url.protocol !== "https:" || url.origin !== origin.trim().replace(/\/$/, "")) {
      throw Error("WEB_ORIGIN must contain HTTPS origins without paths");
    }
  }
}
const app = createApp();

app.listen(port, () => {
  console.log(`Twiggy Genie server listening on port ${port}`);
});
