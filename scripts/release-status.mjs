/** Fail the workflow when any required release stage was skipped or unsuccessful. */
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

/** Require publication and promotion, allowing only an already published retry to skip publication. */
export function verifyReleaseJobs(jobs) {
  assert.equal(jobs.context?.result, "success", "Release context must succeed");
  const published = jobs.context.outputs?.published;
  assert(
    ["true", "false"].includes(published),
    "Missing release publication state",
  );
  const required = published === "true" ? ["promote"] : ["publish", "promote"];
  for (const job of required) {
    assert.equal(
      jobs[job]?.result,
      "success",
      `Required release job ${job} did not succeed`,
    );
  }
  if (published === "true") {
    assert.equal(
      jobs.publish?.result,
      "skipped",
      "Published release must not publish again",
    );
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  verifyReleaseJobs(JSON.parse(process.env.RELEASE_JOB_RESULTS));
}
