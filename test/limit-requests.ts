// A test file loads over 200 files of t3_api. Requested all at once, they overflow the connection
// queue of a local server on macOS, and some fail. t3_api loads its files with its own federation
// runtime, so a runtime plugin here cannot limit them.
const { fetch } = globalThis;
const api = process.env.T3_API_URL!;
const waiting: (() => void)[] = [];
let free = 8;

globalThis.fetch = async (input, init) => {
  if (!String(input).startsWith(api)) return fetch(input, init);
  if (free > 0) free--;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    const response = await fetch(input, init);
    // The connection stays in use until the body has arrived.
    return new Response(await response.arrayBuffer(), response);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else free++;
  }
};

export {};
