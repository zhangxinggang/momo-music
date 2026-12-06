import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));
const desktop = path.join(root, "apps/desktop");
const defaultProduct = "momo-music";
const products = path.join(root, "products");
const tauri = readJson(path.join(desktop, "src-tauri/tauri.conf.json"));

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

function assertText(value, key, pattern = /\S/) {
  if (typeof value !== "string" || !pattern.test(value)) throw Error(`Invalid product ${key}`);
}

export function loadProduct(id = process.env.MOMO_MUSIC_PRODUCT || defaultProduct) {
  assertText(id, "id", /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  const baseline = readJson(path.join(products, defaultProduct, "product.json"));
  const directory = path.join(products, id);
  const overrides = id === defaultProduct ? baseline : readJson(path.join(directory, "product.json"));
  if (id !== defaultProduct && (!overrides.identifier || overrides.identifier === baseline.identifier)) {
    throw Error(`Product ${id} requires a distinct identifier`);
  }
  const product = {
    ...baseline,
    ...overrides,
    title: overrides.title ?? baseline.title.replace(baseline.productName, () => overrides.productName ?? baseline.productName),
    storageNamespace: overrides.storageNamespace ?? id,
  };
  assertText(product.productName, "productName");
  assertText(product.title, "title");
  assertText(product.identifier, "identifier", /^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/);
  assertText(product.storageNamespace, "storageNamespace", /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  for (const sibling of readdirSync(products, { withFileTypes: true })) {
    if (!sibling.isDirectory() || sibling.name === id) continue;
    const manifest = path.join(products, sibling.name, "product.json");
    if (!existsSync(manifest)) continue;
    const other = readJson(manifest);
    if (other.identifier === product.identifier) throw Error(`Duplicate product identifier in ${id} and ${sibling.name}`);
    if ((other.storageNamespace ?? sibling.name) === product.storageNamespace) {
      throw Error(`Duplicate product storageNamespace in ${id} and ${sibling.name}`);
    }
  }
  if (!product.productName.endsWith(` ${product.brandAccent}`)) product.brandAccent = "";
  const port = product.devPort ?? Number(new URL(tauri.build.devUrl).port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid product devPort");

  const output = path.join(root, ".build/products", id);
  const dist = id === defaultProduct ? path.join(desktop, "dist") : path.join(output, "dist");
  const installerIconDirectory = overrides.installerIcon === undefined ? path.join(products, defaultProduct) : directory;
  const installerIcon = product.installerIcon
    ? path.join(installerIconDirectory, relativeFile(product.installerIcon, "installerIcon", installerIconDirectory))
    : undefined;
  const publicConfig = {
    productName: product.productName,
    title: product.title,
    storageNamespace: product.storageNamespace,
    brandAccent: product.brandAccent,
    logo: product.logo ? relativeFile(product.logo, "logo") : "",
    favicon: product.favicon ? relativeFile(product.favicon, "favicon") : "",
  };
  return {
    id, directory, output, dist, port, publicConfig,
    nativeConfig: {
      productName: product.productName,
      version: product.version ?? readJson(path.join(root, "package.json")).version,
      identifier: product.identifier,
      build: {
        devUrl: `http://localhost:${port}`,
        frontendDist: path.relative(path.join(desktop, "src-tauri"), dist).split(path.sep).join("/"),
      },
      app: { windows: [{ ...tauri.app.windows[0], ...baseline.window, ...overrides.window, title: product.title }] },
      ...(installerIcon && {
        bundle: { icon: [path.relative(path.join(desktop, "src-tauri"), installerIcon).split(path.sep).join("/")] },
      }),
    },
  };
}

function relativeFile(file, key, directory) {
  assertText(file, key, /^[\w.-]+(?:\/[\w.-]+)*$/);
  if (file.split("/").some(part => part === ".." || part === ".")) throw Error(`Invalid product ${key}`);
  if (directory && !statSync(path.join(directory, file), { throwIfNoEntry: false })?.isFile()) {
    throw Error(`Missing product ${key}: ${file}`);
  }
  return file;
}

export function preparePublicDir(product) {
  const shared = path.join(root, "static");
  const base = path.join(products, defaultProduct, "static");
  const override = path.join(product.directory, "static");
  const layers = [...new Set([base, override])].filter(dir => existsSync(dir));
  const paths = ["logo", "favicon"].map(key => product.publicConfig[key]).filter(Boolean);
  for (const file of paths) {
    const filePath = [...layers].reverse().concat(shared)
      .map(dir => path.join(dir, file)).find(candidate => existsSync(candidate));
    if (!filePath || !statSync(filePath, { throwIfNoEntry: false })?.isFile()) throw Error(`Missing product static asset: ${file}`);
  }
  if (!layers.length) return { dir: shared, dispose() {} };
  mkdirSync(product.output, { recursive: true });
  const dir = mkdtempSync(path.join(product.output, "public-"));
  const dispose = () => rmSync(dir, { recursive: true, force: true });
  try {
    cpSync(shared, dir, { recursive: true });
    for (const layer of layers) cpSync(layer, dir, { recursive: true });
  } catch (error) {
    dispose();
    throw error;
  }
  return { dir, dispose };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== "identifier") throw Error("Expected identifier");
  console.log(loadProduct().nativeConfig.identifier);
}
