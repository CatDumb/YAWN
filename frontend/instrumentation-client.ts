import * as Sentry from "@sentry/nextjs";

import { sentryDataCollection } from "@/lib/sentry-privacy";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

Sentry.init({
  dsn,
  enabled: Boolean(dsn),
  dataCollection: sentryDataCollection,
  tracesSampleRate: Number(
    process.env.NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE ?? "0",
  ),
});

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
