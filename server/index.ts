import { loadEnvFiles } from "./env.js";
import { createApp } from "./app.js";

loadEnvFiles();

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 4186);

const app = createApp({ port: PORT });

app.server.listen(PORT, HOST, () => {
  console.log(
    `[forever] Backend listening on http://${HOST}:${PORT} (mode=${app.mode}, mainnetBroadcast=${app.relayer.isBroadcastConfigured()}, privy=${app.auth.isPrivyEnabled()}, steward=${app.steward.getMode()}, writeRpm=${app.writeRpm})`,
  );
});

process.on("SIGINT", () => {
  app.server.close(() => process.exit(0));
});
process.on("SIGTERM", () => {
  app.server.close(() => process.exit(0));
});
