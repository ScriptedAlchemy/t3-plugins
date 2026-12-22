// Outside T3 Code nothing answers t3_api, so load it from a URL. Inside, the host has already answered.
export default ({ url }: { url: string }) => ({
  name: "t3-api-route",
  registerRemote<Args extends { remote: { name: string; entry?: string }; origin: { moduleCache: Map<string, unknown> } }>(
    args: Args,
  ) {
    if (args.remote.name === "t3_api" && !args.origin.moduleCache.has("t3_api")) args.remote.entry = url;
    return args;
  },
});
