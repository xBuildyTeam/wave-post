// Relative asset paths so the built ui/dist runs from file:// inside Wave desktop's
// strict CSP window and inside the Tauri app (SPEC 1).
// `vite build --mode dapp` builds the Wave dApp (post.dapps.theta) into dist-dapp: Wave holds keys and relays
// (src/dapp), nostr-tools' crypto and pool are swapped for small stand-ins, Wavey's cards are read from Theta,
// and the code comes out as named AMD sections (one card each, 16 KB max) so an update re-mints only what changed.
import { defineConfig } from "vite";
const root = new URL(".", import.meta.url).pathname;
const r = (p: string) => root + p;

const SECTIONS: Array<[string, RegExp]> = [
  // The post-quantum chat keys and the curve code come from a few packages; each gets its own card so no
  // section goes over the 16 KB one.
  ["kem", /post-quantum/],
  ["curve-nist", /@noble\/curves\/(nist|secp256k1)/],
  ["curve-weier", /@noble\/curves\/abstract\/weierstrass/],
  ["curve-mod", /@noble\/curves/],
  ["hash", /@noble\/hashes/],
  ["cipher", /@noble\/ciphers/],
  ["guide", /src\/guide\//],
  ["wavey", /src\/ui\/wavey\.ts/],
  ["views", /src\/ui\/views\.ts/],
  ["modals", /src\/ui\/modals\.ts/],
  ["actions", /src\/actions\.ts/],
  ["keys", /src\/(keyboard\.ts|engage\.ts|ui\/chats\.ts)/],
  ["render", /src\/ui\/render\.ts/],
  // layers, so sections only depend downward: base <- lib <- core <- screens/app
  ["base", /(node_modules|src\/(appctx\.ts|config\.ts|lib\/(text|keys|relayLabel|theme)\.ts|dapp\/shims\/))/],
  ["chatkeys", /src\/lib\/chat\/crypto\.ts/],
  ["chat", /src\/(chats\.ts|lib\/chat\/|dapp\/chat-signer\.ts)/],
  ["lib", /src\/lib\//],
  ["core", /src\/(state\.ts|dapp\/)/],
];

export default defineConfig(({ mode }) => {
  if (mode !== "dapp") {
    return {
      base: "./",
      build: {
        target: "es2022",
        outDir: "dist",
        emptyOutDir: true,
        sourcemap: false,
        assetsInlineLimit: 0,
        rollupOptions: {
          output: {
            entryFileNames: "assets/app.js",
            chunkFileNames: "assets/[name].js",
            assetFileNames: "assets/[name][extname]",
            manualChunks: undefined,
            inlineDynamicImports: true,
          },
        },
      },
      worker: { format: "es" },
    };
  }
  return {
    base: "./",
    resolve: {
      alias: [
        { find: /^nostr-tools\/pure$/, replacement: r("src/dapp/shims/pure.ts") },
        { find: /^nostr-tools\/nip19$/, replacement: r("src/dapp/shims/nip19.ts") },
        { find: /^nostr-tools\/nip49$/, replacement: r("src/dapp/shims/nip49.ts") },
        { find: /^nostr-tools\/nip13$/, replacement: r("src/dapp/shims/nip13.ts") },
        { find: /^\.\/lib\/relays$/, replacement: r("src/dapp/relays.ts") },
        { find: /^\.\/lib\/pow$/, replacement: r("src/dapp/shims/pow.ts") },
        { find: /^\.\/pow$/, replacement: r("src/dapp/shims/pow.ts") },
        { find: /^\.\/host\/(web|tauri)$/, replacement: r("src/dapp/shims/hosts.ts") },
        { find: /^\.\.\/guide\/wavey-cards\.json$/, replacement: r("src/dapp/shims/wavey-cards.json") },
      ],
    },
    build: {
      target: "es2022",
      outDir: "dist-dapp",
      emptyOutDir: true,
      sourcemap: false,
      minify: "esbuild",
      cssCodeSplit: false,
      modulePreload: false,
      assetsInlineLimit: 0,
      rollupOptions: {
        input: r("src/main.ts"),
        output: {
          format: "amd",
          amd: { autoId: true },
          entryFileNames: "app.js",
          chunkFileNames: "[name].js",
          assetFileNames: "style[extname]",
          manualChunks: (id) => SECTIONS.find(([, re]) => re.test(id.replace(/\\/g, "/")))?.[0],
        },
      },
    },
  };
});
