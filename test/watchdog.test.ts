import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { alive, cleanUp, dog, folder, json, real, simulated, stopping, stranger, track, unseen, until } from "../demo/reuse.ts";
import { read } from "../src/proc.ts";
import { clock, launch } from "../src/watchdog.ts";

after(cleanUp);
const file = (at: string, name: string) => readFileSync(join(at, name), "utf8");
const contents = (at: string) => readdirSync(at).sort().map((name) => [name, file(at, name)]);
const calm = { result: "ended", signalled: [], left: [], reused: true };
const untouched = ({ ours, lives }: { ours: object[]; lives: boolean }) =>
  assert.deepEqual({ ours, lives }, { ours: [calm, calm], lives: true });

describe("watchdog", { concurrency: true }, () => {
test("A1: the recorded number belongs to a stranger", async () => untouched(await simulated()));
test("A2: Linux really gives the agent's number to a stranger", (t) => {
  const met = real();
  return "refused" in met ? t.skip(met.refused) : untouched(met);
});

for (const restart of [false, true])
  test(`A3: all children are found and stopped${restart ? ", also by a new watchdog" : ""}`, async () => {
    const at = folder(), note = 'echo $! >> "$0/pids"';
    const first = dog("start", at, "--limit", "2", "--grace", "3", "--", "sh", "-c", `sleep 60 & ${note}
      setsid sleep 60 & ${note}
      (sleep 60 & ${note})
      sh -c 'setsid sleep 60 & ${note}; sleep 1' "$0" &
      wait; wait`, at);
    await until(() => existsSync(join(at, "pids")) && file(at, "pids").split("\n").length === 5);
    const kids = file(at, "pids").trim().split("\n").map((pid) => track(Number(pid)));
    const agent = track(json(at, "run.json").agent.pid), neighbour = stranger();
    await until(() => read(kids[3]!.pid)?.parent !== kids[3]!.parent); // it left the session and lost its parent
    if (restart) first.kill();
    const { result, signalled, left } = await (restart ? dog("resume", at) : first).result(), ours = [agent, ...kids];
    assert.deepEqual([...ours, neighbour].filter(alive), [neighbour]);
    assert.deepEqual([result, left, signalled.toSorted()], ["stopped", [], ours.map((one) => one.pid).toSorted()]);
    assert.ok(clock() < json(at, "stop.json").killAt, "SIGTERM was enough");
  });

for (const [name, down] of [["A4: a restart keeps the deadline", 1000], ["A5: a restart after the deadline", 3500]] as const)
  test(name, async () => {
    const { at, watchdog, agent, killAt } = await stopping('trap "" TERM; exec sleep 60', "3"), stop = file(at, "stop.json");
    watchdog.kill();
    await sleep(down);
    const due = Math.max(killAt, clock()), second = dog("resume", at);
    await until(() => !alive(agent));
    assert.ok(clock() >= due && clock() < due + 1000, `ended ${clock() - due} ms after it was due`);
    assert.deepEqual([(await second.result()).result, file(at, "stop.json")], ["stopped", stop]);
  });

test("A6: a helper without proof is left alone and named", async () => {
  const { at, helper } = await unseen(), second = dog("resume", at);
  const left = [{ pid: helper.pid, reason: "nobody in its session is proven" }];
  assert.deepEqual([await second.code, await second.result()], [1, { result: "left", signalled: [], left, reused: false }]);
  assert.ok(alive(helper));
});

test("A7: a record from elsewhere, or a damaged one, proves nothing", async () => {
  const at = folder(), agent = track(launch(at, ["sleep", "60"], 0, 0).agent.pid), good = file(at, "run.json");
  const edited = (change: object) => JSON.stringify({ ...JSON.parse(good), ...change });
  for (const [name, bad] of [
    ["run.json", edited({ boot: "another" })], ["run.json", edited({ namespace: "pid:[1]" })],
    ["run.json", good.slice(0, -9)], ["run.json", "{}"], ["members.json", "[]"], ["stop.json", '{"killAt":null}'],
  ] as const) {
    const before = existsSync(join(at, name)) ? file(at, name) : undefined;
    writeFileSync(join(at, name), bad);
    const second = dog("resume", at);
    assert.deepEqual([await second.code, await second.result()], [1, { result: "unproven", signalled: [], left: [], reused: null }], bad);
    assert.ok(alive(agent), bad);
    if (before) writeFileSync(join(at, name), before);
  }
});

test("A8: a used folder starts nothing", async () => {
  const at = folder(), marker = join(folder(), "ran");
  track(launch(at, ["sleep", "60"], 60, 0).agent.pid);
  const before = contents(at);
  assert.equal(await dog("start", at, "--limit", "1", "--grace", "1", "--", "touch", marker).code, 2);
  await sleep(500);
  assert.ok(!existsSync(marker), "the command ran");
  assert.deepEqual(contents(at), before);
});
});
