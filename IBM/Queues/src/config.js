'use strict';

const QUEUES = [
  
];

// Values come from env vars (see scripts/set-env.ps1); defaults mirror the test environment.
function loadConfig() {
  const cfg = {
    connType: process.env.MQ_CONN_TYPE || 'MQSERIES_MANAGED',
    qmgr: process.env.MQ_QMGR || 'QMMFT',
    host: process.env.MQ_HOST || 'mq.test.insideaag.com',
    port: parseInt(process.env.MQ_PORT || '1415', 10),
    channel: process.env.MQ_CHANNEL || 'GRNDOPS.TEST',
    user: process.env.MQ_USER || 'infrmsrvts',
    password: process.env.MQ_PASSWORD,
    // Optional TLS settings used by mq.js; leave unset for a non-TLS channel.
    cipherSpec: process.env.MQ_CIPHER_SPEC,
    keyRepo: process.env.MQ_KEY_REPO,
  };

  if (!cfg.password) {
    throw new Error('MQ_PASSWORD is not set. Run: . .\\scripts\\set-env.ps1');
  }
  return cfg;
}

module.exports = { QUEUES, loadConfig };
