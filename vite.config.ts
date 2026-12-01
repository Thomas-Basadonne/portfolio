import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * #106: R3F's <Canvas> registers the whole THREE namespace as JSX elements (`extend(THREE)`), and a namespace passed as
 * a value keeps every export of three in the bundle. The scene builds its objects by hand (src/experience/tb001) and
 * renders no three element as JSX, so the call is dropped from the build: three is tree-shaken, the visual chunk loses
 * ~48 KB gzip, the pixels are identical (measured on a real GPU, 01/12/2026). A three element written as JSX would throw
 * at runtime ("not part of the THREE namespace"): register it with R3F's `extend({ ... })`. If R3F's code changes the
 * build stops here, and scripts/check-bundle.mjs catches the namespace coming back.
 */
function r3fWithoutNamespace(): Plugin {
  const call = "React.useMemo(() => extend(THREE), []);";
  return {
    name: "r3f-without-namespace",
    apply: "build",
    transform(code, id) {
      if (!id.includes("/@react-three/fiber/dist/react-three-fiber.esm.js")) return null;
      if (!code.includes(call)) throw new Error(`@react-three/fiber changed: "${call}" not found (vite.config.ts, #106)`);
      return { code: code.replace(call, ""), map: null };
    },
  };
}

export default defineConfig({
  plugins: [react(), r3fWithoutNamespace()],
  build: {
    target: "es2022",
    cssCodeSplit: true,
    sourcemap: false,
    // The isolated Three.js layer is governed by scripts/check-bundle.mjs at 207 kB gzip.
    chunkSizeWarningLimit: 900,
  },
});
