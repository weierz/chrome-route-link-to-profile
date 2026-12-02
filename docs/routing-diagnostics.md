# Diagnosing slow profile handoffs

A routed current-tab link follows this sequence:

1. The source extension checks its cached rules and profile.
2. It preserves the source window with a New Tab if needed, then closes the source tab.
3. Chrome emits `tabs.onRemoved`; the extension asks the native helper to route the link.
4. The helper validates the saved rule and starts Chrome with the destination profile.
5. Chrome forwards the launch request to its running browser and opens the destination tab.

The helper returns after starting the Chrome process. A successful native response is **not** confirmation that the destination window is visible or that its page finished loading. Do not add a timeout that blindly reopens the link: the original launch may still complete and create a duplicate.

## Baseline observed on 2026-09-17

Read-only checks of the installed native helper, 12 calls per operation:

| Operation | Median | Maximum |
| --- | ---: | ---: |
| Health | 3.3 ms | 4.7 ms |
| List profiles | 3.4 ms | 4.4 ms |
| Read rules | 2.8 ms | 3.0 ms |

Two actual routed clicks used the existing example.com rule, with both Chrome profiles already running. Temporary source and destination tabs were closed afterward; no routing rules were changed.

| Run | Click to destination tab open/focus | Secondary Chrome process lifetime |
| --- | ---: | ---: |
| 1 | approximately 420 ms | approximately 336 ms |
| 2 | approximately 396 ms | approximately 296 ms |

The tab figure compares the automation click-start timestamp with Chrome's returned tab open/focus timestamp. The process figure uses short-interval process sampling. These are diagnostic approximations, not page-load benchmarks or evidence of worst-case latency.

The reported intermittent long delay did not occur in these runs. A three-second sample of the main Chrome process showed it mostly waiting for events, rather than a sustained stall. This snapshot does not rule out a stall during a later profile launch.

The running extension was loaded from `dist/extension`, whose routing code predates the current source changes. Keep source tests, rebuilt artifacts, and live-extension observations distinct.

## Route log

The native helper appends one JSON line per routed link to `~/Library/Logs/Profile Link Router/routes.log` (rotated to `routes.1.log` at 1 MB). Other helper requests, such as the per-minute refresh, are logged only when they take 500 ms or more. Lines contain the destination host, profile directories, outcome, and timestamps; never the full URL.

`ms` gives each stage's offset from the click, in milliseconds:

| Stage | Meaning |
| --- | --- |
| `click` | The page received the click (or the route page began loading for an address-bar route). |
| `workerStarted` | The source extension's service worker started. Close to `workerReceived` (see `workerAgeMs`) means the click woke a stopped worker. |
| `workerReceived` | The worker received the routing request. |
| `sourceClosed` | The worker saw the source tab close (current-tab routes only). |
| `nativeSent` | The worker called `sendNativeMessage`. |
| `helperStarted` | The kernel started the helper process. A gap after `nativeSent` is Chrome spawning the helper. |
| `helperMain` | The helper's code began running. A gap after `helperStarted` is process loading. |
| `requestRead` / `configLoaded` / `profilesRead` | The helper read the request, the rules, and Chrome's profile list. |
| `chromeStarted` | The helper started a Chrome process for the destination profile. |
| `chromeExited` | That process handed the link to the running browser and exited (`chromeStillRunning` after 8 s). |
| `replied` | The helper replied to the extension. |

A multi-second `chromeStarted→chromeExited` right after Chrome updated itself is macOS loading and verifying the new, uncached Chrome binary while the old version still runs. The helper's `health` check runs `Google Chrome --version` once per installed version (recorded in `warmed-chrome-version` in the support folder) so that cost lands on the per-minute refresh instead of a click.

`slowest` names the largest gap between consecutive stages. The destination tab appears shortly after `chromeExited`; a fast `chromeExited` with a late window points at the browser itself. Show the latest routes with:

```sh
tail -n 20 ~/Library/Logs/"Profile Link Router"/routes.log
```

## Session timing records

The source extension records up to 20 recent routes in `chrome.storage.session`, under keys beginning with `routeTiming:`. Each stage has a separate key so a delayed diagnostic write cannot overwrite a later stage. Writes are best-effort and are not awaited by the routing path. These records stay local and disappear when the extension session ends.

Records contain timestamps, elapsed times, a source tab ID, the click disposition, and fixed outcome labels. They do not include URLs, profile names, account details, or raw error text.

| Stage | What it establishes |
| --- | --- |
| `request` | The source worker received an eligible routing request. |
| `sourceClosed` | The source worker received the tab-removal event. Omitted for new-tab gestures. |
| `nativeStart` | The extension started the native request. |
| `nativeAck` | The native helper replied; check `outcome` for whether it dispatched the route. |
| `failed` | An error occurred during the routing operation. |

After reproducing a slow handoff, open the source profile's extension service-worker inspector through `chrome://extensions` and run this read-only query:

```js
const timingState = await chrome.storage.session.get(null);
const stageOrder = { request: 0, sourceClosed: 1, nativeStart: 2, nativeAck: 3, failed: 4 };
const latestTimings = new Map();
for (const [key, record] of Object.entries(timingState)) {
  if (!key.startsWith("routeTiming:") || !record?.routeId) continue;
  const previous = latestTimings.get(record.routeId);
  if (!previous || stageOrder[record.stage] > stageOrder[previous.stage]) {
    latestTimings.set(record.routeId, record);
  }
}
console.table([...latestTimings.values()]
  .sort((left, right) => right.startedAt - left.startedAt)
  .map(record => ({
    started: new Date(record.startedAt).toISOString(),
    stage: record.stage,
    disposition: record.disposition,
    sourceClosedMs: record.elapsedMs.sourceClosed,
    nativeStartedMs: record.elapsedMs.nativeStart,
    nativeReplyMs: record.elapsedMs.nativeAck,
    nativeCallMs: record.elapsedMs.nativeAck === undefined
      ? undefined
      : record.elapsedMs.nativeAck - record.elapsedMs.nativeStart,
    outcome: record.outcome,
  })));
```

A large gap before `nativeStart` points to the source-side handoff. A large `nativeCallMs` points to the native request or its response. A fast `nativeAck` followed by a late destination window requires a Chrome launch/profile trace; these records cannot time destination visibility. Worker startup before the routing listener executes is also outside the measured interval.

Inspect the extension **after** reproducing the issue. Keeping service-worker DevTools open changes worker lifetime and can hide a cold-worker delay. The diagnostics must be present in the loaded extension; modifying source alone does not update an unpacked build under `dist/extension`.
