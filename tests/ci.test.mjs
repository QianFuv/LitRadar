/** Preserve the complete quality contract when scheduling independent CI lanes. */
import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  cgoSetting,
  goCheckPlan,
} from "../apps/server/scripts/go-check-plan.mjs";

/** Require every shipped client Go variant to be linted after its embedded assets exist. */
test("client lint covers web, native, smoke and Android after packaging", () => {
  const workflow = fs.readFileSync(".github/workflows/package.yaml", "utf8");
  const packageStep = workflow.indexOf("id: package");
  const lintStep = workflow.indexOf("id: lint");
  const lintEnd = workflow.indexOf("- name: Verify signed Android package", lintStep);
  assert(packageStep >= 0 && lintStep > packageStep && lintEnd > lintStep);
  const lint = workflow.slice(lintStep, lintEnd);
  assert.match(lint, /matrix.target != 'android' \|\| steps.signing.outputs.build == 'true'/);
  for (const tags of ["server,production", "production", "production,smoke", "android,production"]) {
    assert(lint.includes(`--build-tags ${tags} ./apps/client/...`));
  }
  assert.match(lint, /CGO_ENABLED=1 GOOS=android GOARCH=arm64/);
  const taskfile = fs.readFileSync("apps/client/Taskfile.yml", "utf8");
  const minimumSdk = taskfile.match(/ANDROID_MIN_SDK: '(\d+)'/)[1];
  assert(lint.includes(`aarch64-linux-android${minimumSdk}-clang`));
  const backend = fs.readFileSync(".github/workflows/backend.yaml", "utf8");
  const lintVersion = backend.match(/GOLANGCI_LINT_VERSION: (v[\d.]+)/)[1];
  assert(workflow.includes(`GOLANGCI_LINT_VERSION: ${lintVersion}`));
});

test("regular and race lanes test the linked go-sdk replacement once each", () => {
  const expected = [
    "environment",
    "format",
    "modules",
    "sdk",
    "vet",
    "regular",
    "race",
    "sdk-root-regular",
    "sdk-root-race",
  ].sort();
  assert.deepEqual(
    goCheckPlan()
      .map(([id]) => id)
      .sort(),
    expected,
  );
  const lanes = [goCheckPlan("regular"), goCheckPlan("race")];
  assert.deepEqual(
    [...new Set(lanes.flat().map(([id]) => id))].sort(),
    expected,
  );
  for (const mode of ["regular", "race"]) {
    const checks = goCheckPlan(mode);
    for (const [id, , args] of checks.filter(([, , args]) =>
      args.includes("test"),
    )) {
      assert(args.includes("-count=1"), id);
      assert(args.includes("-mod=readonly"), id);
      assert(!args.includes("-tags"), id);
      assert(!args.includes("-short"), id);
      assert.equal(args.includes("-race"), mode === "race", id);
      if (id === mode) assert(args.includes("-timeout=20m"), id);
      if (id !== "regular") assert(!args.includes("-vet=off"), id);
    }
  }
  const regular = goCheckPlan("regular");
  assert(
    regular.findIndex(([id]) => id === "vet") <
      regular.findIndex(([id]) => id === "regular"),
  );
  assert.equal(
    goCheckPlan("race").filter(([, , args]) => args.includes("test")).length,
    2,
  );
});

test("only race checks enable cgo, so the regular lane needs no C compiler", () => {
  for (const [id, , args] of goCheckPlan("regular"))
    assert.equal(cgoSetting(args), "0", id);
  for (const [id, , args] of goCheckPlan("race"))
    assert.equal(cgoSetting(args), id === "environment" ? "0" : "1", id);
  const backend = fs.readFileSync(".github/workflows/backend.yaml", "utf8");
  assert.match(backend, /^ {2}CGO_ENABLED: "0"$/m);
  assert.match(backend, /if: matrix\.lane == 'race'\s+run: gcc --version/);
});

test("unknown lanes fail before native preparation", () => {
  const result = spawnSync(
    process.execPath,
    ["apps/server/scripts/check-go.mjs", "short"],
    {
      encoding: "utf8",
      timeout: 10000,
      windowsHide: true,
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unknown Go check lane/);
  assert.equal(result.stdout, "");
});

test("release prerequisites include every lane and only pull requests cancel superseded runs", () => {
  const ci = fs.readFileSync(".github/workflows/ci.yaml", "utf8");
  const backend = fs.readFileSync(".github/workflows/backend.yaml", "utf8");
  const [linux, windows] = backend.split("\n  windows:\n");
  assert.match(linux, /\n  linux:\s+name: Go Linux \(\$\{\{ matrix\.lane \}\}\)\s+runs-on: ubuntu-26\.04/);
  assert.match(windows, /^ {4}name: Go Windows \(\$\{\{ matrix\.lane \}\}\)\s+runs-on: windows-latest/);
  for (const job of [linux, windows]) {
    assert.match(job, /fail-fast: false\s+matrix:\s+lane: \[regular, race\]/);
    assert.match(job, /run: node apps\/server\/scripts\/check-go\.mjs \$\{\{ matrix\.lane \}\}/);
    assert.match(job, /golangci-lint run \. \.\/apps\/server\/\.\.\./);
  }
  assert.match(linux, /sqlc diff -f apps\/server\/sqlc\.yaml/);
  assert.match(linux, /sqlc-schema -check/);
  assert.match(windows, /steps:\s+- name: Keep LF line endings\s+id: \w+\s+run: git config --global core\.autocrlf input/);
  assert.match(windows, /cache: false/);
  assert.match(ci, /needs: \[release-rules, backend, frontend, package\]/);
  assert(
    ci.includes(
      "group: ci-${{ github.event.pull_request.number && format('pr-{0}', github.event.pull_request.number) || github.run_id }}",
    ),
    "Pushes to main must never share a cancellation group",
  );
  assert.equal(ci.match(/concurrency:/g).length, 1);
  for (const name of ["backend", "frontend", "package"]) {
    assert.match(
      ci,
      new RegExp(
        `  ${name}:\\s+name: \\w+\\s+needs: release-rules\\s+if: \\$\\{\\{ !cancelled\\(\\) \\}\\}`,
      ),
      "Quality workflows must still execute when release-rule verification fails",
    );
    const reusable = fs.readFileSync(`.github/workflows/${name}.yaml`, "utf8");
    assert(
      !/^concurrency:/m.test(reusable),
      "Only the caller owns cancellation",
    );
  }
  assert.match(
    backend,
    /key: go-build-.*matrix.lane.*inputs.source_ref \|\| github.sha/,
  );
});

test("workflow files, job ids and display names match the shared CI skeleton", () => {
  const read = (name) => fs.readFileSync(`.github/workflows/${name}`, "utf8");
  assert.deepEqual(fs.readdirSync(".github/workflows").sort(), [
    "backend.yaml",
    "ci.yaml",
    "frontend.yaml",
    "package.yaml",
    "release.yaml",
  ]);
  const jobs = (text) =>
    [...text.matchAll(/^ {2}([a-z-]+):\n {4}name: (.+)$/gm)].map(
      ([, id, name]) => `${id}=${name}`,
    );
  assert.match(read("ci.yaml"), /^name: CI$/m);
  assert.deepEqual(jobs(read("ci.yaml")), [
    "release-rules=Release rules",
    "backend=Backend",
    "frontend=Frontend",
    "package=Package",
    "release=Release",
  ]);
  assert.match(read("backend.yaml"), /^name: Backend$/m);
  assert.deepEqual(jobs(read("backend.yaml")), [
    "linux=Go Linux (${{ matrix.lane }})",
    "windows=Go Windows (${{ matrix.lane }})",
  ]);
  assert.match(read("frontend.yaml"), /^name: Frontend$/m);
  assert.deepEqual(jobs(read("frontend.yaml")), ["frontend=Frontend checks"]);
  assert.match(read("package.yaml"), /^name: Package$/m);
  assert.match(read("release.yaml"), /^name: Release$/m);
  assert.deepEqual(jobs(read("release.yaml")), [
    "context=Validate version and source",
    "publish=Publish release",
    "promote=Update latest pointers",
    "complete=Confirm complete release",
  ]);
});
