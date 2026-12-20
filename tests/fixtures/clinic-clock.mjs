import { mock } from "node:test";

// Loaded only by the forked test server. Keep timers, browser polling and PostgreSQL real.
let enabled = false;
process.on("message", message => {
  if (!Number.isSafeInteger(message?.clinicTime)) return;
  if (enabled) mock.timers.setTime(message.clinicTime);
  else mock.timers.enable({ apis: ["Date"], now: message.clinicTime });
  enabled = true;
  process.send({ clinicTime: Date.now() });
});
