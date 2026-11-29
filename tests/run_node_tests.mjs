import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const [targetDirArg, suffix = ".test.mjs"] = process.argv.slice(2);
if (!targetDirArg) {
    console.error("Usage: node tests/run_node_tests.mjs <dir> [suffix]");
    process.exit(2);
}

const targetDir = path.resolve(process.cwd(), targetDirArg);
if (!fs.existsSync(targetDir)) {
    console.error(`Test directory does not exist: ${targetDir}`);
    process.exit(1);
}

const files = fs
    .readdirSync(targetDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
    .map((entry) => path.join(targetDir, entry.name))
    .sort();

if (files.length === 0) {
    console.error(`No test files matching *${suffix} found in ${targetDir}`);
    process.exit(1);
}

const result = spawnSync(process.execPath, ["--test", ...files], {
    stdio: "inherit",
});
process.exit(result.status ?? 1);
