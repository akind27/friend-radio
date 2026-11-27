import { Flagsmith, LocalFileHandler } from "@flagsmith/nodejs";
import { fileURLToPath } from "node:url";

const flagName = "mix_entry";
const path = fileURLToPath(
  new URL("./flagsmith-environment.json", import.meta.url),
);
const offline = new Flagsmith({
  offlineMode: true,
  offlineHandler: new LocalFileHandler(path),
});

// Only the synthetic experiment runner uses a connected environment.
export async function localEntry(identity) {
  const flags = await offline.getIdentityFlags(identity);
  return flags.getFeatureValue(flagName);
}

export function connectedExperiment({ environmentKey, apiUrl, eventsUrl }) {
  if (!environmentKey || !apiUrl || !eventsUrl)
    throw new Error("Set the test environment key and both endpoint URLs.");
  const sdk = new Flagsmith({
    environmentKey,
    apiUrl,
    enableEvents: true,
    eventProcessorConfig: { eventsApiUrl: eventsUrl },
  });
  return {
    async entry(identifier) {
      return (await sdk.getExperimentFlag(flagName, identifier)).value;
    },
    finished(identifier) {
      sdk.trackEvent("mix_finished", { identifier });
    },
    flush() {
      return sdk.flushEvents();
    },
  };
}
