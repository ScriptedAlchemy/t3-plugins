// One project's index and the host's change feed. A change names a thread; the worker then reads that
// thread and saves how far it got. The server can stop at any moment, and a thread can change while
// it is read. This checks the order of the steps. Each switch is one rule; false is the gap it closes.

// worker.run: the position is saved only after every thread it covers is in the index.
const SAVE_POSITION_LAST: boolean = true;
// worker.refresh: a thread that changed during the read stays on the list, and is not yet complete.
const CHANGED_THREAD_COMES_BACK: boolean = true;
// worker.run: complete=true is reported only while no named thread is waiting.
const COMPLETE_MEANS_INDEXED: boolean = true;
// search.readOutput: a result is read again from the thread, so a rewound item is left out.
const RESULTS_ARE_READ_AGAIN: boolean = true;

// The thread's newest tool output, and the one the index holds. 0 is none.
let output = 0;
let rewound = false;
let indexed = 0;
// Positions in the change feed: the newest change, the one this run has read, and the saved one.
let feed = 0;
let position = 0;
let saved = 0;
// The output that the position read so far covers.
let covered = 0;
let waiting = false;
// The output at the start of a read that is under way. -1 is no read.
let reading = -1;
let complete = false;
let running = true;
let showedRewound = false;
let claimedTooMuch = false;

export function toolFinishes() {
  if (output === 2 || rewound) return;
  output += 1;
  feed += 1;
}
export function rewind() {
  if (output === 0 || rewound) return;
  rewound = true;
  feed += 1;
}
export function readFeed() {
  if (!running || reading >= 0 || position === feed) return;
  position = feed;
  covered = output;
  waiting = true;
  if (COMPLETE_MEANS_INDEXED) complete = false;
  if (!SAVE_POSITION_LAST) saved = position;
}
export function startThread() {
  if (!running || !waiting || reading >= 0) return;
  reading = output;
}
export function finishThread() {
  if (!running || reading < 0) return;
  const changed = reading !== output;
  if (!changed) indexed = reading;
  reading = -1;
  if (changed && CHANGED_THREAD_COMES_BACK) return;
  waiting = false;
  saved = position;
  complete = true;
}
export function stopServer() {
  if (!running) return;
  running = false;
  reading = -1;
  complete = false;
}
export function startServer() {
  if (running) return;
  running = true;
  position = saved;
  waiting = false;
}
export function search() {
  if (!running) return;
  if (indexed > 0 && rewound && !RESULTS_ARE_READ_AGAIN) showedRewound = true;
  if (complete && (waiting || indexed < covered)) claimedTooMuch = true;
}

export function savedPositionIsIndexed() {
  return saved < feed || rewound || indexed === output || waiting;
}
export function completeIsTrue() {
  return !claimedTooMuch;
}
export function rewoundOutputStaysHidden() {
  return !showedRewound;
}
