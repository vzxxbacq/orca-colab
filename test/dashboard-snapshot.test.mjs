import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { resolveOAuthClientConfig, saveOAuthCredentials } from "../bin/lib/colab-oauth.mjs";
import { DashboardSnapshotBuilder } from "../bin/lib/dashboard-snapshot.mjs";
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
