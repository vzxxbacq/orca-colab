import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { resolveOAuthClientConfig, saveOAuthCredentials } from "../bin/lib/colab-oauth.mjs";
import { DashboardSnapshotBuilder, snapshotTasks } from "../bin/lib/dashboard-snapshot.mjs";
import { writeTask } from "../bin/lib/task-store.mjs";

test("the panel snapshot stays under Orca's 1 MiB message limit with thousands of finished tasks", async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), "orca-colab-snapshot-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  saveOAuthCredentials(
    "default",
    {
      refreshToken: "r",
      accessToken: "a",
      expiryDate: Date.now() + 3_600_000,
      email: "u@example.com",
      clientId: resolveOAuthClientConfig(home).clientId,
    },
    home,
  );
  const command = ["python", "train.py", "--config", "x".repeat(600)];
  const base = Date.parse("2026-01-01T00:00:00Z");
  for (let i = 0; i < 2000; i += 1) {
    writeTask(
      {
        id: `task-${String(i).padStart(5, "0")}`,
        command,
        sessionName: "orca-colab-a",
        status: "succeeded",
        exitCode: 0,
        createdAt: new Date(base + i * 60_000).toISOString(),
        finishedAt: new Date(base + i * 60_000 + 30_000).toISOString(),
      },
      home,
    );
  }
  writeTask({ id: "task-running", command, sessionName: "orca-colab-a", status: "running", createdAt: new Date(base).toISOString() }, home);
  writeTask({ id: "task-old-selected", command, status: "failed", exitCode: 1, createdAt: "2025-01-01T00:00:00Z" }, home);

  const builder = new DashboardSnapshotBuilder({
    homeDir: home,
    env: {},
    fetchImpl: async () => new Response("{}", { status: 200 }),
  });
  const snap = await builder.build({ selectedTaskId: "task-old-selected" });

  assert.ok(Buffer.byteLength(JSON.stringify(snap)) < 1024 * 1024);
  assert.equal(snap.auth.authenticated, true);
  assert.equal(snap.totalTasks, 2002);
  assert.equal(snap.tasks.length, 52);
  assert.equal(snap.tasks[0].id, "task-01999");
  assert.ok(snap.tasks.some((x) => x.id === "task-running" && x.status === "running"));
  assert.ok(snap.tasks.some((x) => x.id === "task-old-selected"));
  assert.equal(snap.activeTaskOutput.taskId, "task-old-selected");
});

function finishedTasks(count, sessionName, startMs, command = ["true"]) {
  return Array.from({ length: count }, (_, i) => ({
    id: `${sessionName}-${i}`,
    command,
    env: { TOKEN: "x".repeat(30_000) },
    sessionName,
    status: "succeeded",
    createdAt: new Date(startMs - i * 1000).toISOString(),
  }));
}

test("a runtime's filter keeps its newest tasks and full count behind many newer tasks of another", () => {
  const now = Date.parse("2026-01-02T00:00:00Z");
  const tasks = [
    ...finishedTasks(60, "live-busy", now),
    ...finishedTasks(20, "live-quiet", now - 1e6),
    ...finishedTasks(3, "past-1", now - 2e6),
    ...finishedTasks(3, "past-2", now - 3e6),
    ...finishedTasks(3, "past-3", now - 4e6),
  ];
  const snap = snapshotTasks(tasks, { sessionNames: ["live-quiet", "live-busy", "live-unused"] });
  const kept = (name) => snap.tasks.filter((t) => t.sessionName === name).map((t) => t.id);

  assert.equal(kept("live-busy").length, 50);
  assert.equal(kept("live-quiet").length, 15);
  assert.equal(kept("live-quiet")[0], "live-quiet-0");
  assert.equal(kept("past-1").length, 3);
  assert.equal(kept("past-2").length, 3);
  assert.equal(kept("past-3").length, 0);
  assert.equal(snap.totalTasks, 89);
  assert.deepEqual(snap.taskCountBySession, {
    "live-quiet": 20,
    "live-busy": 60,
    "live-unused": 0,
    "past-1": 3,
    "past-2": 3,
  });
});

test("long inline scripts and environments do not push the task list over the message limit", () => {
  const tasks = finishedTasks(60, "s", Date.parse("2026-01-02T00:00:00Z"), ["python", "-c", "x".repeat(30_000)]);
  const snap = snapshotTasks(tasks, { sessionNames: ["s"] });

  assert.ok(Buffer.byteLength(JSON.stringify(snap)) < 100_000);
  assert.deepEqual(snap.tasks[0].command, [`python -c ${"x".repeat(990)}…`]);
  assert.equal(tasks[0].command[2].length, 30_000);
});
