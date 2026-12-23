// `mf dts` reads this file. scripts/types.ts sets the address.
const { T3_API_URL } = process.env;

export default {
  name: "t3_plugins",
  remotes: {
    t3_api_node: `t3_api@${T3_API_URL}/node/mf-manifest.json`,
    t3_api_web: `t3_api@${T3_API_URL}/web/mf-manifest.json`,
  },
  dts: { generateTypes: false, consumeTypes: { abortOnError: true, consumeAPITypes: true } },
};
