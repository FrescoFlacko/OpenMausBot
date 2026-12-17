import { main } from "./cli.ts";
import { endQuietlyOnClosedPipe, exitAfterFlush } from "./exit.ts";

endQuietlyOnClosedPipe();
main().then(exitAfterFlush, (error) => {
  console.error(error instanceof Error ? error.message : String(error));
  exitAfterFlush(1);
});
