// 按入口验收:使用方只引用一部分时,打包结果里只应有那一部分。
// 只检查安装好的 tarball 经 esbuild 打包后的产物;React 由使用方自带,不计入。
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const name = "@violetjs/kite-player";
const dist = `node_modules/${name}/dist`;
const elements = {
  "kite-player": "KitePlayerElement",
  "kite-track": "KiteTrackElement",
  "kite-playlist": "KitePlaylistElement",
};

// 每个元素的实现在哪个文件由分包决定,文件名带哈希,这里按类定义找。
const owners = {};
for (const file of (await readdir(dist, { recursive: true })).filter((f) => f.endsWith(".js") && !f.includes("iife"))) {
  const code = await readFile(join(dist, file), "utf8");
  for (const [tag, className] of Object.entries(elements)) {
    if (!new RegExp(`\\b${className} = class|\\bclass ${className}\\b`).test(code)) continue;
    assert.equal(owners[tag], undefined, `${className} is defined in more than one published file`);
    owners[tag] = `${dist}/${file.replaceAll("\\", "/")}`;
  }
}
assert.equal(new Set(Object.values(owners)).size, 3, "Each element must live in its own published chunk");

const hooks = "usePlayer, usePlayerState, usePlaybackTime";
const use = (what) => `globalThis.consumed = [${what}];`;
const scenarios = [
  { id: "core", code: `import { Player } from "${name}"; ${use("Player")}`, tags: [] },
  { id: "react-hooks-entry", code: `import { ${hooks} } from "${name}/react/hooks"; ${use(hooks)}`, tags: [] },
  { id: "react-hooks-only", code: `import { ${hooks} } from "${name}/react"; ${use(hooks)}`, tags: [] },
  {
    id: "react-player",
    code: `import { KitePlayer } from "${name}/react"; ${use("KitePlayer")}`,
    tags: ["kite-player"],
  },
  { id: "react-track", code: `import { KiteTrack } from "${name}/react"; ${use("KiteTrack")}`, tags: ["kite-track"] },
  {
    id: "react-playlist",
    code: `import { KitePlaylist } from "${name}/react"; ${use("KitePlaylist")}`,
    tags: ["kite-playlist"],
  },
  { id: "element-player", code: `import "${name}/element/player";`, tags: ["kite-player"] },
  { id: "element-track", code: `import "${name}/element/track";`, tags: ["kite-track"] },
  { id: "element-playlist", code: `import "${name}/element/playlist";`, tags: ["kite-playlist"] },
  { id: "element-all", code: `import "${name}/element";`, tags: Object.keys(elements) },
  {
    id: "hooks-lazy-element",
    code: `import { ${hooks} } from "${name}/react/hooks"; ${use(hooks)} globalThis.load = () => import("${name}/element");`,
    tags: [],
    lazyTags: Object.keys(elements),
  },
];

await mkdir("entries", { recursive: true });
const rows = [];
for (const { id, code, tags, lazyTags = [] } of scenarios) {
  const { metafile, outputFiles } = await build({
    stdin: { contents: code, resolveDir: process.cwd(), sourcefile: `${id}.js` },
    outdir: `entries/${id}`,
    entryNames: "entry",
    bundle: true,
    splitting: true,
    minify: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    external: ["react"],
    metafile: true,
    write: false,
  });
  // 初始静态闭包:从入口沿静态 import 能到达的全部输出文件;import() 才加载的算延迟部分。
  const outputs = metafile.outputs;
  const initial = new Set();
  const visit = (file) => {
    if (initial.has(file) || !outputs[file]) return;
    initial.add(file);
    for (const dep of outputs[file].imports) if (dep.kind === "import-statement") visit(dep.path);
  };
  visit(`entries/${id}/entry.js`);
  assert.ok(initial.size > 0, `${id}: entry output not found`);
  const all = Object.keys(outputs);
  const lazy = all.filter((file) => !initial.has(file));

  const contributed = (files) => {
    const inputs = new Set();
    for (const file of files) {
      for (const [input, { bytesInOutput }] of Object.entries(outputs[file].inputs)) {
        if (bytesInOutput > 0) inputs.add(input);
      }
    }
    return inputs;
  };
  const check = (label, files, expected) => {
    const inputs = contributed(files);
    const found = Object.keys(elements).filter((tag) => inputs.has(owners[tag]));
    assert.deepEqual(found, expected, `${id}: unexpected element implementations in the ${label} bundle`);
    const lit = [...inputs].some((input) => /node_modules\/(?:lit|lit-html|lit-element|@lit)\//.test(input));
    assert.equal(lit, expected.length > 0, `${id}: ${label} bundle ${lit ? "must not" : "must"} include Lit`);
  };
  check("initial", initial, tags);
  if (lazyTags.length) check("lazy", lazy, lazyTags);
  else assert.deepEqual(lazy, [], `${id}: unexpected lazy chunks`);

  const bytes = new Map(outputFiles.map((file) => [file.path.replaceAll("\\", "/"), file.contents]));
  const gzip = (files) => {
    let sum = 0;
    for (const file of files) {
      const contents = [...bytes].find(([path]) => path.endsWith(`/${file}`))?.[1];
      assert.ok(contents, `${id}: missing output ${file}`);
      sum += gzipSync(contents, { level: 9 }).length;
    }
    return `${(sum / 1024).toFixed(2)} KiB`;
  };
  rows.push({ scenario: id, initial: gzip(initial), lazy: lazy.length ? gzip(lazy) : "-", files: initial.size });

  // 单文件的元素场景交给浏览器验收,确认实际注册了哪些元素。
  if (id.startsWith("element-")) {
    assert.equal(outputFiles.length, 1);
    await writeFile(`entries/${id}.js`, outputFiles[0].contents);
  }
}
await writeFile(
  "entries/expected.json",
  JSON.stringify(Object.fromEntries(scenarios.filter((s) => s.id.startsWith("element-")).map((s) => [s.id, s.tags]))),
);
console.table(rows);
console.log("Consumer entry points accepted: module composition matches what each scenario imports");
