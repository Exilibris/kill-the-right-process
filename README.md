# Kill the right process

A watchdog writes down the number of the agent it started, and later kills that number. If the agent has ended and Linux has given its number away, the watchdog kills a stranger.

**What this example proves: a process number is an address, not a name. Before every signal the watchdog proves again that the process it started still lives there, and without proof it does not shoot.**

```mermaid
flowchart LR
  you["you"] -->|"start: command, limit, grace"| dog["watchdog"]
  dog -->|"gate opens after the record is written"| agent["agent<br/>own session"]
  agent --> kids["its children"]
  dog <-->|"who, since when, until when"| files[("run folder")]
  proc["/proc: number, birth time,<br/>parent, session"] -->|"look, then prove"| dog
  dog -->|"signal, only with proof"| agent & kids
  dog -->|"left alone, and why"| you
```

## Run it

You need Linux and Node 22.18 or newer. No API key, no root, no account.

```bash
npm ci
npm run demo
```

```
1. The hung agent ignores SIGTERM and has two children, one of them left its session
   watchdog: {"result":"stopped","signalled":[3899883,3899886,3899887],"left":[],"reused":false}
   agent and both children: dead, dead, dead; neighbour: alive

2. The restart: the stop has 3 s of grace, and the watchdog dies in the middle
   0.0 s  SIGTERM, the agent ignores it
   1.0 s  watchdog killed: true
   2.0 s  new watchdog started
   3.1 s  agent ended
   watchdog: {"result":"stopped","signalled":[3900384],"left":[],"reused":false}

3. The reused number: the agent ends and a stranger gets its number
   watchdog: {"result":"ended","signalled":[],"left":[],"reused":true}
   stranger 8 after our watchdog: alive
   stranger 8 after the usual kill(number): dead

4. No proof: while the watchdog is down, the agent starts a helper and ends
   watchdog: {"result":"left","signalled":[],"left":[{"pid":3901038,"reason":"nobody in its session is proven"}],"reused":false}
   helper 3901038: alive
```

Scene 3 makes Linux really reuse a number, inside a private process namespace. Many systems do not allow that to an ordinary user. Then the demo changes the recorded birth time instead and prints `SIMULATED` with the reason.

The same claims as tests: `npm test`. Types: `npm run typecheck`.

## Use it

```bash
node src/cli.ts start runs/42 --limit 600 --grace 10 -- my-agent --task 42
node src/cli.ts resume runs/42   # after the watchdog died
```

`start` runs one command and watches it. After `--limit` seconds the agent counts as hung and gets `SIGTERM`. After `--grace` more seconds it gets `SIGKILL`. Use a new folder for each run.

The result is one line of JSON:

| `result` | Meaning | Exit |
|---|---|---|
| `ended` | everything proven was gone before this watchdog sent a signal | 0 |
| `stopped` | this watchdog sent signals and everything proven is gone | 0 |
| `left` | something remains; `left` lists number and reason | 1 |
| `unproven` | the record is damaged, or from another boot or namespace; no signal sent, the agent's state is unknown | 1 |

- `signalled` lists the numbers that this watchdog sent a signal to. After a `resume`, look for `stop.json` too: if it exists, the old watchdog had begun a stop and may have sent `SIGTERM`.
- `reused: true` means that the agent's number now belongs to somebody else. `null` means unknown.
- The reasons in `left` are "nobody in its session is proven", "not permitted" and "alive after SIGKILL".
- Wrong usage, a folder that already has a run, and any other error exit with 2 and a message.

| File in the run folder | Holds | Written |
|---|---|---|
| `run.json` | boot id, process namespace, the agent's number and birth time, `stopAt`, `grace` | once |
| `members.json` | number, birth time and session of every process proven so far | replaced whole when it grows, before any signal |
| `stop.json` | `killAt` | once |
| `agent.log` | the agent's output | by the agent |

"Once" means: write a temporary file, then `link` it to the final name. A second `link` fails, so the first content stays. Times are milliseconds on the monotonic clock, so a changed wall clock moves nothing.

## The four rules

All tests are in `test/watchdog.test.ts` and use real processes.

| Rule | Where | Test |
|---|---|---|
| **A process is its number plus its birth time,** and both count only within one boot and one process namespace. They are read again right before each signal. | `same`, `place`, `signal` in `src/proc.ts` | A1, A2, A7 |
| **Proof spreads in two ways only.** A process not older than the agent is ours when its parent is proven and alive, or when a proven, living process sits in its session. Linux does not give out a session's number while a member lives, and nobody can join a session from outside. Once proven, a process stays proven after its parent ends. | `prove` in `src/proc.ts` | A3 |
| **The deadline is written once,** before the first `SIGTERM`. A restarted watchdog cannot replace it. | `put` and `resume` in `src/watchdog.ts` | A4, A5 |
| **No proof, no signal, and it says so.** The result names what was left alone, with the reason. | `leftovers` in `src/proc.ts`, `resume` in `src/watchdog.ts` | A6, A7 |

Before all this stands a gate. The watchdog starts a small shell that waits for one line, writes the record, and only then lets the shell become the agent. If the watchdog dies first, or the folder already has a run, the command never runs (`launch` in `src/watchdog.ts`, test A8).

## Decisions and what they cost

- **Check, then signal; not one step.** Linux has a handle that closes this gap (`pidfd`), but Node does not offer it. Cost: a small gap stays, 14 µs median and 4 ms at worst in 5,000 rounds on 2026-12-31. To hit a stranger, Linux must run through its whole range of numbers in that gap.
- **We do not read other programs' environments.** [Jenkins](https://wiki.jenkins.io/display/JENKINS/ProcessTreeKiller) marks a job with a variable and searches all processes for it. That finds more, but a watchdog run as root would read everybody's secrets. Cost: a child that leaves its session and loses its parent between two looks is missed.
- **A leftover without proof stays alive.** Cost: if it is ours, a person must stop it.
- **The deadline runs while the watchdog is down.** Cost: after a long outage the agent gets `SIGKILL` at once, in a rare case without any `SIGTERM`. After a short one it may get `SIGTERM` twice.
- **Children are watched after the agent ends,** until the limit. Cost: a server left running on purpose is stopped too.
- **`SIGTERM` goes out once,** to everything proven at that moment. A process that the agent starts while it cleans up gets only the `SIGKILL` at the deadline.
- **One look every 250 ms.** A look took 12 ms with 570 processes on the machine, about 5% of one core.
- **`SIGKILL` is repeated for 5 s at most,** so a stuck process does not hold the watchdog forever.
- **No rate limit.** There is no network interface.

## Similar projects

The method is not new. This one is for reading. As of 2026-12-31, from public pages and source; I ran none of this code.

- **[systemd](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html) does this job fully, and better.** `systemd-run --user -p RuntimeMaxSec=600 -p TimeoutStopSec=10 <command>` keeps the agent and all its children in one kernel group (cgroup), so no child is missed. After a reload it still counts from the real start of the stop ([source](https://github.com/systemd/systemd/blob/main/src/core/service.c)). If your machine runs systemd, use it.
- [pitchfork](https://github.com/jdx/pitchfork) (Rust, version 2.42.0) runs daemons and finds them again after its own crash. It compares number and start time, and on Linux signals through a `pidfd`, which closes the gap that stays open here.
- [devrig](https://pkg.go.dev/github.com/steveyackey/devrig/internal/supervisor) (Go, version 0.41.0) compares number and start time. Without a recorded start time it accepts any living process.
- [tree-kill](https://github.com/pkrumins/node-tree-kill) (npm) finds children by the parent's number. I found no check for reuse in its page or its code.

## Limits

- The gap between the check and the signal is small, not zero.
- A child that leaves its session and loses its parent between two looks is missed **silently**. So is one that leaves the session while no watchdog runs, if its parent has ended before the next one starts.
- A child born in the last moment before its whole family dies can end up in `left`, although it is ours.
- "Hung" is only a time limit. Time that the machine spends asleep does not count.
- One watchdog per folder at a time, and nobody restarts it for you. Ctrl-C stops the watchdog, not the agent: use `resume`.
- If the run folder cannot be written, for example on a full disk, the watchdog ends with an error and the agent keeps running.
- The agent's exit code is not reported. A command that does not exist gives `ended`, and the reason is in `agent.log`.
- The agent gets an empty standard input.
- Not a sandbox: the agent can edit the run folder or kill the watchdog.
- After a reboot the answer is `unproven`: the record could be from another machine.
- Some systems hide the processes of other users in `/proc`. If reading them is refused, the command never starts. If they are only missing from the list, the watchdog does not know about them.
- "Not permitted" and "alive after SIGKILL" have no test. They need a second user and a stuck process.

Left out on purpose: restarting the agent, macOS and Windows, native code, cgroups and publishing.

## License

MIT
