import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { loadProduct, preparePublicDir } from "../../scripts/product.mjs";

export default defineConfig(() => {
  const product = loadProduct();
  const assets = preparePublicDir(product);
  return {
    plugins: [
      vue(),
      {
        name: "momo-music-product",
        closeBundle: assets.dispose,
        transformIndexHtml(html) {
          const title = product.publicConfig.title
            .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
          return {
            html: html.replace("<title></title>", () => `<title>${title}</title>`),
            tags: product.publicConfig.favicon ? [{
              tag: "link",
              attrs: { rel: "icon", href: `/${product.publicConfig.favicon}` },
              injectTo: "head",
            }] : [],
          };
        },
      },
    ],
    define: { __MOMO_MUSIC_PRODUCT__: JSON.stringify(product.publicConfig) },
    css: { postcss: { plugins: [] } },
    publicDir: assets.dir,
    build: { outDir: product.dist, emptyOutDir: true },
    server: { port: product.port, strictPort: true },
    clearScreen: false,
  };
});
