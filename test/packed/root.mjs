// Run from a consumer that installed the packed tarball (see the Dagger `pack`
// check): the root entry must load through ESM.
import { err, ok, problemDetails } from "@forge-ahead/errors";

if (ok("value").unwrapOr("fallback") !== "value") {
  throw new Error("ESM root entry did not expose a working Ok result");
}
if (err("failure").unwrapOr("fallback") !== "fallback") {
  throw new Error("ESM root entry did not expose a working Err result");
}
if (problemDetails(404, "missing").status !== 404) {
  throw new Error("ESM root entry did not expose problemDetails");
}
