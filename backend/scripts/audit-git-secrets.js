import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const cwd = fileURLToPath(new URL("../../", import.meta.url));
const sensitive = (name) =>
  /(^|\/)(?:\.env(?:\..*)?|(?:backups?|node_modules|dist|build|coverage|tmp|temp|test-results|playwright-report|\.vercel|\.phase1-local)\/.*)$|\.(?:dump(?:\..*)?|backup|bak|sql\.gz|sql\.zip|log|tmp|zip|7z|tar(?:\.gz)?|tgz)$/i.test(name)
  && !/(^|\/)\.env(?:\.[^/]+)?\.example$/i.test(name);
const trackedOnly = process.argv.includes("--tracked-only");
const tracked = spawnSync("git", ["-c", "core.quotePath=false", "ls-files"], {
  cwd,
  encoding: "utf8",
});
if (tracked.status !== 0)
  throw new Error(
    "Cannot inspect Git tracking: " + (tracked.error?.code || tracked.status),
  );
const history = trackedOnly ? { status: 0, stdout: "" } : spawnSync(
  "git",
  ["-c", "core.quotePath=false", "log", "--all", "--format=%H", "--name-only"],
  { cwd, encoding: "utf8" },
);
if (history.status !== 0) throw new Error("Cannot inspect Git history");
const files = new Set(
  history.stdout
    .split(/\r?\n/)
    .filter(sensitive),
);
const commits = history.stdout.split(/(?=^[0-9a-f]{40}$)/m)
  .filter((commit) => commit.split(/\r?\n/).some(sensitive)).length;
const trackedPaths = tracked.stdout.split(/\r?\n/).filter(sensitive);
console.log(
  JSON.stringify(
    {
      trackedSensitivePaths: trackedPaths,
      historicalSensitivePaths: [...files],
      commitsToReview: commits,
      historyChanged: false,
    },
    null,
    2,
  ),
);
if (trackedPaths.length || files.size) process.exitCode = 1;
