import lighthouse from "lighthouse";
import * as chromeLauncher from "chrome-launcher";

const [url, proxyPort] = process.argv.slice(2);
if (!url || !proxyPort) {
  process.stderr.write("Lighthouse runner requires a URL and restricted proxy port.\n");
  process.exit(2);
}

let chrome;
try {
  chrome = await chromeLauncher.launch({
    chromePath: process.env.CHROME_PATH,
    chromeFlags: [
      "--headless=new",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-background-networking",
      "--disable-extensions",
      "--disable-quic",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
      `--proxy-server=http://127.0.0.1:${proxyPort}`,
      "--proxy-bypass-list=<-loopback>",
      "--host-resolver-rules=MAP * ~NOTFOUND",
    ],
  });

  const result = await lighthouse(url, {
    port: chrome.port,
    onlyCategories: ["performance"],
    output: "json",
    logLevel: "error",
    throttlingMethod: "simulate",
    maxWaitForFcp: 45000,
    maxWaitForLoad: 45000,
  });
  const lhr = result?.lhr;
  const performance = lhr?.categories?.performance;
  if (!performance) {
    throw new Error("Lighthouse did not return a performance category.");
  }

  const metricIds = [
    "first-contentful-paint",
    "largest-contentful-paint",
    "speed-index",
    "total-blocking-time",
    "cumulative-layout-shift",
  ];
  const metrics = Object.fromEntries(
    metricIds
      .map((id) => {
        const audit = lhr.audits[id];
        return audit
          ? [
              id,
              {
                title: audit.title,
                display_value: audit.displayValue ?? null,
                numeric_value: audit.numericValue ?? null,
              },
            ]
          : null;
      })
      .filter(Boolean),
  );
  const opportunities = (performance.auditRefs ?? [])
    .map((reference) => lhr.audits[reference.id])
    .filter(
      (audit) =>
        audit &&
        audit.details?.type === "opportunity" &&
        typeof audit.score === "number" &&
        audit.score < 1,
    )
    .slice(0, 5)
    .map((audit) => ({
      title: audit.title,
      display_value: audit.displayValue ?? null,
    }));

  process.stdout.write(
    JSON.stringify({
      score: Math.round(performance.score * 100),
      requested_url: lhr.requestedUrl,
      final_url: lhr.finalDisplayedUrl,
      metrics,
      opportunities,
    }),
  );
} catch (error) {
  process.stderr.write(
    error instanceof Error ? error.message : "Lighthouse failed unexpectedly.",
  );
  process.exitCode = 1;
} finally {
  if (chrome) {
    await chrome.kill();
  }
}
