import "dotenv/config";
import { createApp } from "./app.js";

const port = Number(process.env.PORT ?? "4000");
if (!process.env.TOKEN_PEPPER) throw new Error("Set TOKEN_PEPPER before starting the API");
const app = createApp();

app.listen(port, () => {
  console.log(`Twiggy Genie server listening on port ${port}`);
});
