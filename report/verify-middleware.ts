/** Reads the output of an app's list-middleware.php from stdin and fails when any middleware is left. */

const { global, routes } = (await Bun.stdin.json()) as {
  global: string[];
  routes: Record<string, string[]>;
};

const withMiddleware = Object.entries(routes).filter(([, middleware]) => middleware.length > 0);
if (global.length > 0 || withMiddleware.length > 0) {
  console.error("FAIL middleware found", { global, routes: withMiddleware });
  process.exit(1);
}

console.log(`ok   no global or route middleware (${Object.keys(routes).length} routes)`);
