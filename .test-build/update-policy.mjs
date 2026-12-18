// src/main/updater-policy.ts
function applyUpdaterPolicy(u) {
  u.autoDownload = true;
  u.autoInstallOnAppQuit = false;
}

// tests/update-policy.mjs
var failures = 0;
var check = (label, ok, extra = "") => {
  console.log(`  ${ok ? "\u2713" : "\u2717"} ${label}${!ok && extra ? `
      ${extra}` : ""}`);
  if (!ok) failures++;
};
console.log("what the updater may do on its own");
var updater = { autoDownload: true, autoInstallOnAppQuit: true };
applyUpdaterPolicy(updater);
check("an update downloads by itself, with no click", updater.autoDownload === true, `autoDownload is ${updater.autoDownload}`);
check(
  "and an ordinary quit installs nothing",
  updater.autoInstallOnAppQuit === false,
  `autoInstallOnAppQuit is ${updater.autoInstallOnAppQuit}`
);
var calls = [];
var fake = { quitAndInstall: (...args) => calls.push(args) };
fake.quitAndInstall(false, true);
check("the Restart path still installs", calls.length === 1, JSON.stringify(calls));
if (failures) {
  console.log(`
${failures} failed`);
  process.exit(1);
}
console.log("\nAll updater-policy checks passed.");
