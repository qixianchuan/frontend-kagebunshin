process.env.KAGE_TRIAL_ALLOW_LOOPBACK = "1";
const { listenWebServer } = await import("../packages/web/src/server");
await listenWebServer();
