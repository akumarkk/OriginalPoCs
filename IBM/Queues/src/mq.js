const mq = require("ibmmq");
const MQC = mq.MQC;

async function connect(cfg) {
  const cno = new mq.MQCNO();
  cno.Options = MQC.MQCNO_CLIENT_BINDING;

  const csp = new mq.MQCSP();
  csp.UserId = cfg.user;
  csp.Password = cfg.password;
  cno.SecurityParms = csp;

  const cd = new mq.MQCD();
  cd.ConnectionName = `${cfg.host}(${cfg.port})`;
  cd.ChannelName = cfg.channel;

  if (cfg.cipherSpec) {
    cd.SSLCipherSpec = cfg.cipherSpec;
    const sco = new mq.MQSCO();
    sco.KeyRepository = cfg.keyRepo;
    cno.SSLConfig = sco;
  }
  cno.ClientConn = cd;

  return mq.ConnxPromise(cfg.qmgr, cno);
}

async function openQueue(hConn, queue, options) {
  const od = new mq.MQOD();
  od.ObjectName = queue;
  od.ObjectType = MQC.MQOT_Q;
  return mq.OpenPromise(hConn, od, options | MQC.MQOO_FAIL_IF_QUIESCING);
}

// Returns the MsgId (hex) assigned by the queue manager.
async function putMessage(hConn, queue, body) {
  const hObj = await openQueue(hConn, queue, MQC.MQOO_OUTPUT);
  try {
    const mqmd = new mq.MQMD();
    mqmd.Format = MQC.MQFMT_STRING;
    const pmo = new mq.MQPMO();
    pmo.Options = MQC.MQPMO_NO_SYNCPOINT | MQC.MQPMO_NEW_MSG_ID | MQC.MQPMO_NEW_CORREL_ID;
    await mq.PutPromise(hObj, mqmd, pmo, body);
    return Buffer.from(mqmd.MsgId);
  } finally {
    await mq.ClosePromise(hObj, 0);
  }
}

// Non-destructive check that a message with msgId is on the queue.
async function browseByMsgId(hConn, queue, msgId, waitMs = 3000) {
  const hObj = await openQueue(hConn, queue, MQC.MQOO_BROWSE);
  try {
    const mqmd = new mq.MQMD();
    mqmd.MsgId = msgId;
    const gmo = new mq.MQGMO();
    gmo.Options =
      MQC.MQGMO_BROWSE_FIRST | MQC.MQGMO_NO_SYNCPOINT | MQC.MQGMO_WAIT | MQC.MQGMO_CONVERT;
    gmo.MatchOptions = MQC.MQMO_MATCH_MSG_ID;
    gmo.WaitInterval = waitMs;
    const buf = Buffer.alloc(1024 * 1024);
    try {
      const len = mq.GetSync(hObj, mqmd, gmo, buf);
      return { found: true, body: buf.toString("utf8", 0, len) };
    } catch (err) {
      if (err.mqrc === MQC.MQRC_NO_MSG_AVAILABLE) return { found: false };
      throw err;
    }
  } finally {
    await mq.ClosePromise(hObj, 0);
  }
}

// Reads up to `max` messages. consume=false browses (messages stay on the queue); consume=true removes them.
async function getMessages(hConn, queue, { max = 10, waitMs = 3000, consume = false } = {}) {
  const hObj = await openQueue(hConn, queue, consume ? MQC.MQOO_INPUT_AS_Q_DEF : MQC.MQOO_BROWSE);
  const messages = [];
  try {
    const buf = Buffer.alloc(4 * 1024 * 1024);
    for (let i = 0; i < max; i++) {
      const mqmd = new mq.MQMD();
      const gmo = new mq.MQGMO();
      const next = consume ? 0 : i === 0 ? MQC.MQGMO_BROWSE_FIRST : MQC.MQGMO_BROWSE_NEXT;
      gmo.Options = next | MQC.MQGMO_NO_SYNCPOINT | MQC.MQGMO_WAIT | MQC.MQGMO_CONVERT;
      gmo.WaitInterval = waitMs;
      let len;
      try {
        len = mq.GetSync(hObj, mqmd, gmo, buf);
      } catch (err) {
        if (err.mqrc === MQC.MQRC_NO_MSG_AVAILABLE) break;
        throw err;
      }
      messages.push({
        msgId: Buffer.from(mqmd.MsgId).toString("hex"),
        format: (mqmd.Format || "").trim(),
        putDate: mqmd.PutDate,
        putTime: mqmd.PutTime,
        body: buf.toString("utf8", 0, len),
      });
    }
  } finally {
    await mq.ClosePromise(hObj, 0);
  }
  return messages;
}

async function disconnect(hConn) {
  await mq.DiscPromise(hConn);
}

function describeError(err) {
  return err.mqrcstr ? `${err.message} (${err.mqrcstr}, mqrc=${err.mqrc})` : err.message;
}

module.exports = { connect, putMessage, browseByMsgId, getMessages, disconnect, describeError };
