import { ConfigPlugin } from "@expo/config-plugins";

import type { ResolvedOptions, VaultWGPluginProps } from "./types";
import { withInfoAndEntitlements } from "./withInfoAndEntitlements";
import { withTunnelTarget } from "./withTunnelTarget";

const withVaultWG: ConfigPlugin<VaultWGPluginProps | void> = (
  config,
  props,
) => {
  const resolved: ResolvedOptions = resolveOptions(config, props || {});
  config = withInfoAndEntitlements(config, resolved);
  config = withTunnelTarget(config, resolved);
  return config;
};

export default withVaultWG;

function resolveOptions(
  config: { ios?: { bundleIdentifier?: string } },
  props: VaultWGPluginProps,
): ResolvedOptions {
  const mainBundle = config.ios?.bundleIdentifier ?? "com.app";
  const tunnelBundleIdentifier =
    props.tunnelBundleIdentifier ?? `${mainBundle}.tunnel`;

  return {
    tunnelBundleIdentifier,
    tunnelTargetName: props.tunnelTargetName ?? "VaultWGTunnel",
    wireguardKitRepo:
      props.wireguardKitRepo ??
      "https://github.com/rizwanatta/wireguard-apple",
    wireguardKitRequirement: props.wireguardKitRequirement ?? {
      kind: "branch",
      value: "fix/swift-tools-version",
    },
  };
}
