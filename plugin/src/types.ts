export interface VaultWGPluginProps {
  /**
   * Bundle identifier for the Packet Tunnel Provider extension target.
   * MUST be registered in the Apple Developer portal under the same team
   * as the main app, with the Network Extensions capability enabled.
   *
   * Defaults to `<main-app-bundle-id>.tunnel`.
   */
  tunnelBundleIdentifier?: string;

  /**
   * Xcode target name for the extension. Cosmetic only (appears in Xcode
   * navigator). Defaults to "VaultWGTunnel".
   */
  tunnelTargetName?: string;

  /**
   * WireGuardKit Swift Package URL. Override only if mirroring.
   * Default: "https://git.zx2c4.com/wireguard-apple".
   */
  wireguardKitRepo?: string;

  /**
   * Swift Package dependency rule. Default: branch "master".
   * Valid shapes:
   *   { kind: "branch", value: "master" }
   *   { kind: "exactVersion", value: "1.0.16" }
   *   { kind: "upToNextMajorVersion", value: "1.0.0" }
   */
  wireguardKitRequirement?: {
    kind: "branch" | "exactVersion" | "upToNextMajorVersion";
    value: string;
  };
}

export interface ResolvedOptions extends Required<VaultWGPluginProps> {}
