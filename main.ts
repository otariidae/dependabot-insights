import * as github from "@actions/github";
import { GitHub } from "@actions/github/lib/utils";

import {
  parse,
  type updatedDependency,
} from "dependabot-pull-request-action/src/dependabot/update_metadata";

type OctokitClient = InstanceType<typeof GitHub>;

type SearchIssuePrItem = Awaited<
  ReturnType<OctokitClient["rest"]["search"]["issuesAndPullRequests"]>
>["data"]["items"][number];

interface PullRequestAndMetadata {
  pr: PullRequestData;
  metadata: updatedDependency[];
}

interface PullRequestData {
  number: number;
  user: { login: string };
  headRefName: string;
  baseRefName: string;
  body: string;
  commits: {
    edges: {
      node: {
        commit: { message: string };
      };
    }[];
  };
}

interface DirectoryStatsCombination {
  directory: string;
  updateType: string;
  dependencyType: string;
  count: number;
}

interface AnalyzeArgs {
  githubToken: string;
  owner: string;
  repo: string;
  count: number;
  labels?: string[];
}

export async function analyzePRs({
  githubToken,
  owner,
  repo,
  count,
  labels,
}: AnalyzeArgs): Promise<DirectoryStatsCombination[]> {
  const githubClient = github.getOctokit(githubToken) as OctokitClient;

  console.debug(
    `Analyzing ${count} most recent Dependabot PRs from ${owner}/${repo}...`,
  );

  const searchOptions: SearchOptions = {
    labels: labels ?? [],
  };

  // Fetch recent Dependabot PRs
  const prs = await fetchDependabotPRs(
    githubClient,
    owner,
    repo,
    count,
    searchOptions,
  );
  console.debug(`Found ${prs.length} Dependabot PRs`);

  if (prs.length === 0) {
    console.debug("No Dependabot PRs found.");
    return [];
  }

  // Analyze each PR
  const prAndMetadata: PullRequestAndMetadata[] = [];
  for (const pr of prs) {
    console.debug(`Processing PR #${pr.number}`);

    try {
      const result = await analyzeSinglePR(githubClient, owner, repo, pr);
      prAndMetadata.push(result);
    } catch (error) {
      console.debug(`Failed to analyze PR #${pr.number}: ${error}`);
      continue;
    }
  }

  // Calculate statistics
  return calculateStatistics(prAndMetadata);
}

interface SearchOptions {
  labels?: string[];
}

async function fetchDependabotPRs(
  githubClient: OctokitClient,
  owner: string,
  repo: string,
  count: number,
  options: SearchOptions = {},
): Promise<SearchIssuePrItem[]> {
  const prs: SearchIssuePrItem[] = [];
  let page = 1;
  const perPage = Math.min(100, count);

  // Build search query
  let searchQuery = `is:pr repo:${owner}/${repo} author:dependabot[bot]`;

  // Add label filtering to the search query if specified
  if (options.labels && options.labels.length > 0) {
    const labelQuery = options.labels.map((label) => `label:"${label}"`).join(
      " OR ",
    );
    searchQuery += ` (${labelQuery})`;
  }

  console.debug(`Search query: ${searchQuery}`);

  while (prs.length < count) {
    const response = await githubClient.rest.search.issuesAndPullRequests({
      q: searchQuery,
      sort: "created",
      order: "desc",
      advanced_search: true,
      per_page: perPage,
      page,
    });

    if (!response.data.items || response.data.items.length === 0) {
      break;
    }

    // Filter to ensure these are actually PRs (though the search should already do this)
    const searchPRs = response.data.items.filter((item) =>
      (item as SearchIssuePrItem).pull_request
    );

    prs.push(...searchPRs);

    if (response.data.items.length < perPage || prs.length >= count) {
      break;
    }

    page++;
  }

  return prs.slice(0, count);
}

async function analyzeSinglePR(
  githubClient: OctokitClient,
  owner: string,
  repo: string,
  pr: SearchIssuePrItem,
): Promise<PullRequestAndMetadata> {
  // Get PR details and first commit
  const query = `
    query($owner: String!, $repo: String!, $number: Int!) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $number) {
          number
          title
          body
          author {
            login
          }
          headRefName
          baseRefName
          commits(first: 1) {
            edges {
              node {
                commit {
                  message
                  author {
                    name
                    email
                    date
                  }
                }
              }
            }
          }
        }
      }
    }
  `;

  const result = await githubClient.graphql<
    { repository: { pullRequest: PullRequestData } }
  >(query, {
    owner: owner,
    repo: repo,
    number: pr.number,
  });

  const pullRequest = result.repository.pullRequest;
  if (!pullRequest) {
    throw new Error(`PR #${pr.number} not found`);
  }

  if (!pullRequest.body) {
    throw new Error(
      `PR #${pr.number}: Missing PR body - required for metadata parsing`,
    );
  }

  // Get the first commit message
  const firstCommit = pullRequest.commits.edges[0]?.node?.commit;
  if (!firstCommit) {
    throw new Error(`PR #${pr.number}: No commits found`);
  }

  // Parse metadata
  const updatedDependencies = await parse(
    firstCommit.message,
    pullRequest.body,
    pullRequest.headRefName,
    pullRequest.baseRefName,
  );

  return {
    pr: pullRequest,
    metadata: updatedDependencies,
  };
}

function calculateStatistics(
  results: PullRequestAndMetadata[],
): DirectoryStatsCombination[] {
  const allDependencies = results.flatMap((result) => result.metadata);

  // Group and count combinations using native reduce
  const groupedDependencies = Object.groupBy(
    allDependencies,
    (dependency) =>
      `${dependency.directory}|${dependency.updateType}|${dependency.dependencyType}`,
  );

  const stats: DirectoryStatsCombination[] = Object.entries(groupedDependencies)
    .map(([key, dependencies]) => {
      const [directory, updateType, dependencyType] = key.split("|");
      if (!directory || !updateType || !dependencyType || !dependencies) {
        throw new Error("Invalid metadata");
      }
      return ({
        directory,
        updateType,
        dependencyType,
        count: dependencies.length,
      });
    });

  return stats;
}

function displayResults(directoryStats: DirectoryStatsCombination[]): void {
  // Output CSV header
  console.log("directory,update-type,dependency-type,count");

  // Output CSV data
  for (const stat of directoryStats) {
    console.log(
      `${stat.directory},${stat.updateType},${stat.dependencyType},${stat.count}`,
    );
  }
}

async function main() {
  const githubToken = process.env.LOCAL_GITHUB_ACCESS_TOKEN;
  if (!githubToken) {
    throw new Error("LOCAL_GITHUB_ACCESS_TOKEN is not set");
  }
  const directoryStats = await analyzePRs({
    githubToken,
    owner: "example",
    repo: "example",
    count: 1,
  });

  // Output results
  displayResults(directoryStats);
}

if (require.main === module) {
  main();
}
