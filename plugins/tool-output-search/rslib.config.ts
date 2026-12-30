import { definePlugin, featureVersions, loadApi } from "../../rslib.shared.ts";
import { release } from "./src/release.ts";

const { decodeFeaturePluginSelection } = await loadApi("feature-release");

function forHost() {
  const candidate = { ...release, ...featureVersions };
  try {
    decodeFeaturePluginSelection({ format: 1, plugins: [{ enabled: true, release: candidate }] });
    return candidate;
  } catch {
    // Older format 29 hosts reject placements. Publish their Settings-only release.
    const [search, output] = candidate.screens;
    const { placements: _, ...settings } = search;
    const legacy = { ...candidate, releaseId: "tool-output-search-v1", screens: [settings, output] };
    decodeFeaturePluginSelection({ format: 1, plugins: [{ enabled: true, release: legacy }] });
    return legacy;
  }
}

const manifest = forHost();
// A format 29 feature needs platform entries, even when the program is pure JavaScript.
const variants = ["arm64", "x64"].flatMap((architecture) =>
  [{ platform: "darwin" }, { platform: "linux", libc: "glibc" }, { platform: "win32" }].map(
    (target) => ({ ...target, architecture, files: "files", release: manifest }),
  ),
);

export default definePlugin("feature.json", { variants }, [
  {
    name: "t3_tool_output_search_node",
    target: "node",
    output: "dist/files/node",
    exposes: { "./feature": "./src/server.ts" },
    lib: { source: { define: { __TOOL_OUTPUT_RELEASE_ID__: JSON.stringify(manifest.releaseId) } } },
  },
]);
