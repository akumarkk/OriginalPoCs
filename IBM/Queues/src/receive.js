const fs = require("fs");
const { QUEUES, loadConfig } = require("./config");
const { connect, getMessages, disconnect, describeError } = require("./mq");

function parseArgs(argv) {
  const args = { queues: [], max: 10, waitMs: 3000, consume: false, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--queue" || a === "-q") args.queues.push(argv[++i]);
    else if (a === "--all") args.queues = [...QUEUES];
    else if (a === "--max" || a === "-n") args.max = parseInt(argv[++i], 10);
    else if (a === "--wait" || a === "-w") args.waitMs = parseInt(argv[++i], 10) * 1000;
    else if (a === "--consume") args.consume = true;
    else if (a === "--latest") args.last = 1;
    else if (a === "--last" || a === "-l") args.last = parseInt(argv[++i], 10);
    else if (a === "--contains" || a === "-c") args.contains = argv[++i];
    else if (a === "--out" || a === "-o") args.out = argv[++i];
    else if (a === "--list") args.list = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!Number.isInteger(args.max) || args.max < 1) throw new Error("--max must be a positive integer");
  if (!Number.isInteger(args.waitMs) || args.waitMs < 0) throw new Error("--wait must be a non-negative number of seconds");
  if (args.last !== undefined && (!Number.isInteger(args.last) || args.last < 1)) throw new Error("--last must be a positive integer");
  if (args.consume && (args.contains || args.last)) throw new Error("--latest/--last/--contains only work in browse mode (not with --consume)");
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.list) {
    QUEUES.forEach((q) => console.log(q));
    return;
  }
  if (!args.queues.length) {
    throw new Error("Specify --queue <name> (repeatable) or --all. Use --list to see queues.");
  }
  const unknown = args.queues.filter((q) => !QUEUES.includes(q));
  if (unknown.length) throw new Error(`Not a configured queue: ${unknown.join(", ")}`);

  const cfg = loadConfig();
  const hConn = await connect(cfg);
  console.log(`Connected to ${cfg.qmgr} at ${cfg.host}(${cfg.port}) via ${cfg.channel}`);
  console.log(args.consume ? "Mode: CONSUME (messages are removed)" : "Mode: BROWSE (messages stay on the queue)");

  const results = {};
  let failures = 0;
  try {
    for (const queue of args.queues) {
      try {
        const msgs = await getMessages(hConn, queue, args);
        results[queue] = msgs;
        console.log(`\n=== ${queue}: ${msgs.length} message(s) ===`);
        msgs.forEach((m, idx) => {
          console.log(`--- #${idx + 1} MsgId ${m.msgId} | ${m.putDate} ${m.putTime} | ${m.format}`);
          console.log(m.body);
        });
      } catch (err) {
        failures++;
        console.error(`${queue}: FAILED ${describeError(err)}`);
      }
    }
  } finally {
    await disconnect(hConn);
  }

  if (args.out) {
    fs.writeFileSync(args.out, JSON.stringify(results, null, 2));
    console.log(`\nSaved to ${args.out}`);
  }
  if (failures) process.exitCode = 1;
}

main().catch((err) => {
  console.error(describeError(err));
  process.exitCode = 1;
});
