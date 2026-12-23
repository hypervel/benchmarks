/** Prints the framework versions of the given targets as JSON, read from their lock files. */

import { readFileSync } from "node:fs";

const APPS = "/apps";

function composer(target: string, names: string[]): string {
  const { packages } = JSON.parse(readFileSync(`${APPS}/${target}/composer.lock`, "utf8"));

  return names
    .map((name) => {
      const { version, source } = packages.find((entry: { name: string }) => entry.name === name);
      // A branch such as "0.4.x-dev" says nothing without its commit.
      return `${name} ${version}${version.includes("dev") ? `@${source.reference.slice(0, 8)}` : ""}`;
    })
    .join(", ");
}

function match(file: string, pattern: RegExp): string {
  const found = readFileSync(`${APPS}/${file}`, "utf8").match(pattern);
  if (!found) {
    throw new Error(`${file} has no match for ${pattern}`);
  }

  return found[1];
}

const versionOf: Record<string, () => string> = {
  hypervel: () => composer("hypervel", ["hypervel/framework"]),
  "laravel-octane": () => composer("laravel-octane", ["laravel/framework", "laravel/octane"]),
  "symfony-swoole": () =>
    composer("symfony-swoole", ["symfony/framework-bundle", "swoole-bundle/swoole-bundle", "doctrine/orm"]),
  "laravel-rust": () => `laravel-rust ${match("laravel-rust/Cargo.lock", /name = "laravel-rust"\nversion = "(.+)"/)}`,
  "laravel-go": () => `go.laravel.com ${match("laravel-go/go.mod", /go\.laravel\.com (\S+)/)}`,
};

console.log(JSON.stringify(Object.fromEntries(Bun.argv.slice(2).map((target) => [target, versionOf[target]()]))));
