// A fake Fabric context: an in-memory ledger and a chosen caller.

const state = new Map();
const history = new Map();
let clock = new Date('2026-11-21T10:00:00Z');
let txCount = 0;

function reset(date = '2026-11-21T10:00:00Z') {
  state.clear();
  history.clear();
  clock = new Date(date);
}

// A context for a caller with this MSP ID and certificate attributes.
function as(msp, business, role) {
  const attrs = { 'medverify.business': business, 'medverify.role': role };
  return {
    clientIdentity: {
      getMSPID: () => msp,
      getAttributeValue: (name) => attrs[name] ?? null,
    },
    stub: {
      createCompositeKey: (type, parts) => `\u0000${type}\u0000${parts.join('\u0000')}\u0000`,
      getState: async (key) => state.get(key) ?? Buffer.alloc(0),
      putState: async (key, value) => {
        state.set(key, value);
        if (!history.has(key)) history.set(key, []);
        history.get(key).unshift({ txId: `tx${++txCount}`, value, isDelete: false });
      },
      getDateTimestamp: () => clock,
      setEvent: () => {},
      getHistoryForKey: async function* (key) {
        for (const change of history.get(key) ?? []) yield change;
      },
    },
  };
}

module.exports = { as, reset };