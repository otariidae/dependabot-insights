import { parseArgs } from "node:util";
import { analyzePRs, displayResults } from "./main";

async function run(): Promise<void> {
  const argOptions = {
    count: { type: "string", short: "c" },
    label: { type: "string", multiple: true, short: "l" },
    help: { type: "boolean", short: "h" },
  } as const;

  const { values, positionals } = parseArgs({
    options: argOptions,
    allowPositionals: true,
  });

  if (values.help) {
    printUsage();
    return;
  }

  const [owner, repo] = positionals;

  const countRaw = values.count;
  const labels = values.label;

  if (!owner || !repo) {
    console.error("Missing required positionals: owner and repo");
    printUsage();
    process.exitCode = 1;
    return;
  }

  const count = countRaw ? Number.parseInt(countRaw, 10) : 20;
  if (!Number.isFinite(count) || count <= 0) {
    console.error("--count must be a positive integer");
    process.exitCode = 1;
    return;
  }

  const githubToken = process.env.GITHUB_TOKEN;

  if (!githubToken) {
    console.error(
      "GitHub token is required. Set GITHUB_TOKEN environment variable",
    );
    process.exitCode = 1;
    return;
  }

  const directoryStats = await analyzePRs({
    githubToken,
    owner,
    repo,
    count,
    labels: labels ?? [],
  });

  displayResults(directoryStats);
}

function printUsage(): void {
  console.log(
    [
      "Usage: tsx cli.ts <owner> <repo> [options]",
      "",
      "Positional:",
      "  <owner>                       Repository owner",
      "  <repo>                        Repository name",
      "",
      "Options:",
      "  -c, --count <n>               Number of recent PRs to analyze (default: 20)",
      "  -l, --label <label>           Label filter (repeatable)",
      "  -h, --help                    Show this help",
      "",
      "Environment variables:",
      "  GITHUB_TOKEN                  GitHub access token (required)",
      "",
      "Output: Results are always displayed in CSV format.",
    ].join("\n"),
  );
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});


