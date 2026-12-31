import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { read, same, signal, type Proc } from "../src/proc.ts";
import { clock, launch, resume, type Result } from "../src/watchdog.ts";

const started: Proc[] = [], folders: string[] = [];
/** Stops what we started and nothing else: `signal` checks the birth time. */
export function cleanUp(): void {
  for (const one of started) signal(one, "SIGKILL");
  for (const one of folders.splice(0)) rmSync(one, { recursive: true });
}
process.on("exit", cleanUp);
export function track(pid: number | undefined): Proc {
  const found = read(pid ?? 0);
  if (!found) throw new Error(`process ${pid} is not there`);
  return started.push(found), found;
}
export const folder = (): string => folders[folders.push(mkdtempSync(join(tmpdir(), "right-process-"))) - 1]!;
export const json = (at: string, name: string) => JSON.parse(readFileSync(join(at, name), "utf8"));
export const alive = (one: Proc): boolean => [read(one.pid)].some((now) => now && !now.gone && same(now, one));
export const stranger = (): Proc => track(spawn("sleep", ["60"], { detached: true, stdio: "ignore" }).pid);
export async function until(done: () => boolean): Promise<void> {
  for (const end = clock() + 10_000; !done(); await sleep(20)) if (clock() > end) throw new Error(`not in 10 s: ${done}`);
}
export function dog(...args: string[]) {
  const command = [join(import.meta.dirname, "../src/cli.ts"), ...args];
  const child = spawn(process.execPath, command, { stdio: ["ignore", "pipe", "ignore"] });
  const code = new Promise<number | null>((resolve) => child.on("close", resolve)), out = text(child.stdout);
  track(child.pid);
  return { kill: () => child.kill("SIGKILL"), code, result: async (): Promise<Result> => JSON.parse(await out) };
}

/** Starts an agent under a real watchdog and returns when its stop has begun. */
export async function stopping(script: string, grace: string) {
  const at = folder(), watchdog = dog("start", at, "--limit", "1", "--grace", grace, "--", "sh", "-c", script);
  await until(() => existsSync(join(at, "stop.json")));
  return { at, watchdog, agent: track(json(at, "run.json").agent.pid), killAt: json(at, "stop.json").killAt as number };
}
/** No watchdog runs while the agent starts a helper and ends. */
export async function unseen() {
  const at = folder(), script = 'sleep 0.5; sleep 60 & echo $! > "$0/pid"';
  const agent = track(launch(at, ["sh", "-c", script, at], 0, 0).agent.pid);
  await until(() => !alive(agent));
  return { at, helper: track(json(at, "pid")) };
}
export type Reuse = { number: number; ours: Result[]; lives: boolean };
/** Asks our watchdog twice about a stranger with the agent's number, before SIGTERM and after `killAt`. Then the usual way. */
async function meet(at: string, other: Proc): Promise<Reuse> {
  const ours = [await resume(at)];
  writeFileSync(join(at, "stop.json"), JSON.stringify({ killAt: 0 }));
  ours.push(await resume(at));
  const lives = alive(other) && process.kill(other.pid, "SIGKILL");
  await until(() => !alive(other)); // throws if the usual way did not kill it
  return { number: other.pid, ours, lives };
}
/** The simulation: a record that holds a stranger's number with another birth time. */
export function simulated(): Promise<Reuse> {
  const at = folder(), other = stranger(), agent = { pid: other.pid, born: other.born - 1 };
  launch(at, ["true"], 0, 0);
  writeFileSync(join(at, "run.json"), JSON.stringify({ ...json(at, "run.json"), agent }));
  writeFileSync(join(at, "members.json"), JSON.stringify([{ ...agent, session: agent.pid }]));
  return meet(at, other);
}
/** The real thing: runs this file as the first process of a private namespace, or says why that is not allowed. */
export function real(): Reuse | { refused: string } {
  const args = ["--map-root-user", "--pid", "--fork", "--mount-proc", process.execPath, import.meta.filename];
  const { stdout, stderr, error } = spawnSync("unshare", args, { encoding: "utf8" });
  const refused = error?.message ?? /^(unshare: |Error: .*ns_last_pid).*/m.exec(stderr)?.[0] ?? "";
  if (!stdout && !refused) throw new Error(stderr);
  return stdout ? JSON.parse(stdout) : { refused };
}
if (process.argv[1] === import.meta.filename) {
  if (process.pid !== 1) throw new Error("this file needs a process namespace of its own: npm run demo");
  const at = folder(), { agent } = launch(at, ["true"], 0, 0); // we are the parent, so the dead agent is cleared away
  do await sleep(20); while (read(agent.pid));
  writeFileSync("/proc/sys/kernel/ns_last_pid", String(agent.pid - 1));
  const other = stranger();
  if (other.pid !== agent.pid) throw new Error(`wanted number ${agent.pid}, got ${other.pid}`);
  console.log(JSON.stringify(await meet(at, other)));
}
