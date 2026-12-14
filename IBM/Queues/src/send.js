const fs = require("fs");
const { QUEUES, loadConfig } = require("./config");
const { connect, putMessage, browseByMsgId, disconnect, describeError } = require("./mq");

function parseArgs(argv) {
  const args = { queues: [], message: null, file: null, verify: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--queue" || a === "-q") args.queues.push(argv[++i]);
    else if (a === "--all") args.queues = [...QUEUES];
    else if (a === "--message" || a === "-m") args.message = argv[++i];
    else if (a === "--file" || a === "-f") args.file = argv[++i];
    else if (a === "--no-verify") args.verify = false;
    else if (a === "--list") args.list = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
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

  let failures = 0;
  try {
    for (const queue of args.queues) {
      const body = args.file
        ? fs.readFileSync(args.file, "utf8")
        : args.message ?? `MQ test message to ${queue} at ${new Date().toISOString()}`;
      console.log(`\n>>> Sending to ${queue} (${Buffer.byteLength(body, "utf8")} bytes):`);
      console.log(body);
      try {
        const msgId = await putMessage(hConn, queue, body);
        const idHex = msgId.toString("hex");
        let status = "PUT ok";
        if (args.verify) {
          try {
            const r = await browseByMsgId(hConn, queue, msgId);
            status += r.found
              ? ", VERIFIED on queue"
              : ", not found on queue (likely already consumed by INFORMGS)";
          } catch (err) {
            status += `, verify failed: ${describeError(err)}`;
          }
        }
        console.log(`${queue}: ${status} [MsgId ${idHex}]`);
      } catch (err) {
        failures++;
        console.error(`${queue}: FAILED ${describeError(err)}`);
      }
    }
  } finally {
    await disconnect(hConn);
  }
  if (failures) process.exitCode = 1;
}

main().catch((err) => {
  console.error(describeError(err));
  process.exitCode = 1;
});
