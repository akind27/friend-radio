# Friend Radio

A group chat can have forty unread messages and one piece of news you really wanted to hear. Friend Radio turns short updates from a small circle into a daily show. Press play to hear the voices you missed, record up to thirty seconds, or reply privately to the person who spoke.

[Watch the 55-second demo on YouTube](https://youtu.be/AjYUZqCqE5w)

## The Toggle Wars experiment

Would a listener finish more often if a single tap started the show? We tested two real entry screens against the same three voice clips. A self-hosted Flagsmith experiment assigned each new browser identity. The control started playback immediately. The alternative opened a speaker picker and started playback after a second tap.

| First action | Simulated listeners | Reached all three clip endings | Completion |
| --- | ---: | ---: | ---: |
| Play the mix | 87 | 70 | 80.5% |
| Choose first clip | 73 | 40 | 54.8% |

The one-tap group finished **25.7 percentage points more often** in this simulation. The browser totals matched the Flagsmith warehouse results exactly. [Results screenshot](experiment/dashboard.png) · [Measured data](experiment/results.json)

### How to interpret the result

We defined 160 listener profiles **before** flag assignment. One quarter could make only one tap before putting the phone away. Independently, one quarter had time for only the first clip. Other listeners could make two taps or stay for the full show. Ten repeats of the same sixteen-profile block went through fresh Chrome contexts. Both groups used the same policy. Audio played at 12× during automation, with completion triggered by the app's real playback events.

A one-tap listener can start the immediate-play version and cannot get past the picker. The result measures that design consequence under our specified mix of interruptions. It does not estimate how frequently people actually face those constraints, which speaker they prefer, or whether they would return tomorrow. We would put **Play the mix** first in a pilot and leave individual speakers selectable in the lineup. The next test needs real listeners.

### Flagsmith integration

- A multivariate flag named `mix_entry` controls the station's primary action. The baseline value is `continuous`. The keyed alternative is `choose`. The running experiment enrolls 100% of eligible traffic with a 50/50 allocation.
- The synthetic station calls the official Node SDK's `getExperimentFlag` when a browser loads the entry experience. The SDK records exposure. When the player reaches every sample clip's end, the server calls `trackEvent("mix_finished")` with the same opaque listener identifier. The occurrence metric counts distinct converted listeners.
- We used the Flagsmith CLI and management API to configure a dedicated local instance with PostgreSQL as its experimentation warehouse. The experiment ran on a separate station database with recording disabled. Friends' voice clips, names and messages never go to Flagsmith.
- The default private station uses the same SDK with a local environment document, so it works without an account or network connection.

## Run the station

Install Node.js 22.13 or newer and FFmpeg on PATH. From this directory run:

```sh
npm ci
npm start
```

Open **http://127.0.0.1:4187**. Three clearly labeled fictional updates are ready to play. To try a circle, open **My circle → Get invite link**, open that link in another browser profile on the same computer, and join. Record and preview an update, add it to the mix, and use the other profile to listen and send a private reply.

This prototype binds to loopback. Invites work across browser profiles on the same host. A cookie identifies each listener. Clearing it loses access to that identity. SQLite stores audio, replies and heard state in the ignored `.local/` folder. The player selects up to five minutes of unheard clips from the past seven days. The posting limit resets at midnight in Athens. Older audio remains on disk.

## Reproduce the synthetic experiment

1. Start a test instance with the [official local setup guide](https://docs.flagsmith.com/getting-started/run-locally-with-a-coding-agent). Use a dedicated environment with a connected warehouse.
2. Create the flag, keyed alternative, split, and occurrence metric described above. Start the experiment using the [Flagsmith experiment setup guide](https://docs.flagsmith.com/experimentation/set-up-with-a-coding-agent).
3. Export `FLAGSMITH_ENVIRONMENT_KEY` for that test environment and run the following in a new shell with the key set. Use a fresh private data directory and install Google Chrome. The following URLs assume the local Flagsmith default port.

```sh
RADIO_SYNTHETIC_EXPERIMENT=1 RADIO_DATA=./.synthetic-data PORT=4188 \
FLAGSMITH_API_URL=http://127.0.0.1:8000/api/v1/ \
FLAGSMITH_EVENTS_URL=http://127.0.0.1:8000/api/ npm start
```

4. In another shell, run `node experiment/run.mjs`. The runner refuses the private station. Each session uses the normal interface. Independent runs get fresh randomized assignments, so counts will vary.
5. Refresh the experiment results in Flagsmith and compare them with the local `synthetic-run.json` totals. Use a fresh experiment to avoid combining cohorts.

## Verify and credits

Run `npm test` with Google Chrome installed. Tests use isolated temporary storage and a synthetic microphone. They cover both flag variants, concurrent daily submissions, cross-circle isolation, private replies, persistence, microphone preview, full playback, invitations, and mobile layout.

The sleeve and portraits are original generated artwork. All three friends and their stories are fictional. Sample voices and demo narration were synthesized locally with Piper using the [LibriTTS-R medium model](https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US/libritts_r/medium), based on the [LibriTTS-R corpus](https://www.openslr.org/141/) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Audio was normalized and timing-adjusted. Font licenses for Barlow Condensed, DM Sans and IBM Plex Mono are included under public/media.
