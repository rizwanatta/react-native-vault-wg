import {
  ConfigPlugin,
  withEntitlementsPlist,
  withInfoPlist,
} from "@expo/config-plugins";

import type { ResolvedOptions } from "./types";

/**
 * Modifies the MAIN APP Info.plist + entitlements for WireGuard VPN usage.
 *
 *  - Adds NSLocalNetworkUsageDescription (required when talking to a VPN server)
 *  - Ensures UIBackgroundModes includes "network-authentication" + "fetch"
 *  - Writes VaultWGTunnelBundleIdentifier so the main Swift module can find
 *    the extension without hardcoding
 *  - Adds com.apple.developer.networking.vpn.api = ["allow-vpn"]
 *  - Adds com.apple.developer.networking.networkextension = ["packet-tunnel-provider"]
 */
export const withInfoAndEntitlements: ConfigPlugin<ResolvedOptions> = (
  config,
  options,
) => {
  config = withInfoPlist(config, (c) => {
    const info = c.modResults;

    if (!info.NSLocalNetworkUsageDescription) {
      info.NSLocalNetworkUsageDescription =
        "Required to establish and maintain the VPN tunnel.";
    }

    const existing = Array.isArray(info.UIBackgroundModes)
      ? (info.UIBackgroundModes as string[])
      : [];
    const merged = Array.from(
      new Set([...existing, "network-authentication", "fetch"]),
    );
    info.UIBackgroundModes = merged;

    info.VaultWGTunnelBundleIdentifier = options.tunnelBundleIdentifier;
    return c;
  });

  config = withEntitlementsPlist(config, (c) => {
    const ent = c.modResults;

    const addArrayValue = (key: string, value: string) => {
      const current = ent[key];
      const arr = Array.isArray(current)
        ? [...(current as string[])]
        : current != null
          ? [String(current)]
          : [];
      if (!arr.includes(value)) arr.push(value);
      ent[key] = arr;
    };

    addArrayValue("com.apple.developer.networking.vpn.api", "allow-vpn");
    addArrayValue(
      "com.apple.developer.networking.networkextension",
      "packet-tunnel-provider",
    );

    return c;
  });

  return config;
};
