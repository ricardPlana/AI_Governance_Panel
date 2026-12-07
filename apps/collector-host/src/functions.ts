import { app, type InvocationContext, type Timer } from '@azure/functions';

import { runCollection } from '@aigov/collectors';
import { createLogger } from '@aigov/core';

/** When the collection in progress started, or null when none is running. */
let runningSince: Date | null = null;

/**
 * Say so when the host shuts down mid-collection.
 *
 * Flex Consumption recycles instances on its own schedule and puts the host in drain mode first. A
 * run caught by that either finishes in the grace period or is cut off. When it is cut off, the
 * execution simply stops logging: no error, no "collection finished". This line is the only trace
 * left. Nothing is lost beyond the run itself. Unfinished collectors keep their watermarks, so the
 * next run collects the same windows, and the run lock frees itself when the connection drops.
 *
 * Only a graceful shutdown runs this hook. A forced kill leaves no line at all.
 */
app.hook.appTerminate(() => {
  if (!runningSince) return;
  createLogger({ run: runningSince.toISOString() }).warn('host shutting down mid-collection', {
    seconds: Math.round((Date.now() - runningSince.getTime()) / 1000),
  });
});

/**
 * The nightly collection, as an Azure Functions timer.
 *
 * Deliberately nothing but a trigger around `runCollection`, the same function `npm run collect`
 * calls on a laptop, so what runs in Azure is exactly what was run and checked locally.
 *
 * **Schedule.** `AIGOV_COLLECT_SCHEDULE` (NCRONTAB, UTC), set by the Bicep to 03:30 every night.
 * That time is chosen against the sources, not the office: GitHub publishes the previous days by
 * early UTC morning, Microsoft 365 usage reports refresh overnight, and a Purview audit search
 * started one night is finished — and harvested — the next.
 *
 * **Failure.** A run where any collector fails still writes everything else; then the handler
 * throws, so the execution shows as failed in Application Insights and an alert on failed
 * executions catches it. Watermarks of the failed collectors are untouched, so the next night
 * retries the same window — the host's own retry is not wanted on top of that. A collector the
 * deployment is known not to have access to yet (Copilot Studio before its Power Platform
 * registration) is logged as refused and does not fail the run.
 *
 * **Overlap.** A run started while another is still going (a manual trigger during the nightly,
 * say) finds the run lock taken and stops at once, without failing.
 *
 * **Identity.** Every credential is the Function App's user-assigned managed identity
 * (`AZURE_CLIENT_ID`), except the two GitHub tokens, which are read from Key Vault through it.
 */
app.timer('collectNightly', {
  schedule: '%AIGOV_COLLECT_SCHEDULE%',
  runOnStartup: false,
  useMonitor: true,
  handler: async (timer: Timer, context: InvocationContext): Promise<void> => {
    if (timer.isPastDue) {
      // The host was down at the scheduled time. Collecting late is right — the windows are
      // sliding and idempotent — but worth saying, because the data lands later than usual.
      context.warn('collectNightly is running late: the previous schedule was missed.');
    }

    runningSince = new Date();
    let result;
    try {
      result = await runCollection();
    } finally {
      runningSince = null;
    }
    if (result.skipped) {
      // Another run holds the lock and is doing this run's work. Not a failure.
      context.warn(`collectNightly skipped: ${result.skipped}.`);
      return;
    }
    if (result.problem) {
      throw new Error(`Collection finished with problems: ${result.problem}`);
    }
  },
});
