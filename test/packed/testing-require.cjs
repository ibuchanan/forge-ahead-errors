// Run from a consumer that installed the packed tarball (see
// test/check-packed.mjs): the testing subpath is ESM-only, so CommonJS require
// must be rejected.
let rejection;
try {
  require("@forge-ahead/errors/testing");
} catch (error) {
  rejection = error;
}

if (rejection === undefined) {
  throw new Error(
    "CommonJS require of @forge-ahead/errors/testing must be rejected",
  );
}
if (rejection.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") {
  throw new Error(
    "Expected ERR_PACKAGE_PATH_NOT_EXPORTED for @forge-ahead/errors/testing, received " +
      (rejection.code || rejection.message),
  );
}
