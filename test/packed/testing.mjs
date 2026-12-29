// Run from a consumer that installed the packed tarball and Vitest (see the
// Dagger `pack` check): the testing subpath must load through ESM.
import { err, ok } from "@forge-ahead/errors";
import { expectErr, expectOk } from "@forge-ahead/errors/testing";

if (expectOk(ok("value")) !== "value") {
  throw new Error("expectOk did not unwrap an Ok from the packed package");
}
if (expectErr(err("failure")) !== "failure") {
  throw new Error("expectErr did not unwrap an Err from the packed package");
}
