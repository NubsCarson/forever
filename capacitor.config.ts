import type { CapacitorConfig } from "@capacitor/cli";

const serverUrl = process.env.CAPACITOR_SERVER_URL?.trim();

const config: CapacitorConfig = {
  appId: "app.forever.iq",
  appName: "Forever",
  webDir: "web/dist",
  backgroundColor: "#000000",
  ios: {
    contentInset: "automatic",
    backgroundColor: "#000000",
  },
  android: {
    backgroundColor: "#000000",
  },
  plugins: {
    StatusBar: {
      style: "DARK",
      backgroundColor: "#000000",
    },
  },
  ...(serverUrl
    ? {
        server: {
          url: serverUrl,
          cleartext: serverUrl.startsWith("http://"),
        },
      }
    : {}),
};

export default config;
