const { withDisposablePostgres } = require("./disposable-postgres.cjs");
withDisposablePostgres(({ run, storage }) =>
  run(
    process.execPath,
    ["--import", "tsx", "scripts/statement-session-regression.ts"],
    { CLOVER_IMPORT_STORAGE_DIR: storage },
  ),
).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
