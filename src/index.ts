import {
  EventEmitter,
  requireNativeModule,
  type EventSubscription,
} from "expo-modules-core";

/**
 * Native VPN status strings emitted by the iOS NEVPNStatusDidChange observer.
 */
export type NativeVpnStatus =
  | "invalid"
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnecting"
  | "unknown";

type VaultWGEvents = {
  onVpnStatusChange: (event: { status: NativeVpnStatus }) => void;
};

/**
 * Minimal WireGuard config shape passed to the native layer.
 * The private key stays on-device; only the public key is sent to the backend.
 */
export interface WireGuardPeerConfig {
  /** Client WG private key (base64, 32 bytes). Generated on-device, never leaves the app. */
  privateKey: string;
  /** Server WG public key (base64, 32 bytes). */
  serverPublicKey: string;
  /** Server endpoint "host:port", e.g. "34.226.16.248:51820". */
  endpoint: string;
  /** Tunnel interface address in CIDR, e.g. "10.0.0.5/32". */
  address: string;
  /** Routing scope for the tunnel, e.g. ["0.0.0.0/0"]. */
  allowedIPs: string[];
  /** DNS servers. */
  dns?: string[];
  /** MTU override. */
  mtu?: number;
  /** Optional PSK (base64, 32 bytes). */
  presharedKey?: string;
  /** Keepalive seconds. */
  persistentKeepalive?: number;
}

const VaultWG = requireNativeModule("VaultWG");
const emitter = new EventEmitter<VaultWGEvents>(VaultWG);

/**
 * Installs the WireGuard VPN profile under NETunnelProviderManager and triggers
 * the iOS "Allow VPN Configurations" permission prompt on first run.
 * Safe to call repeatedly — updates the existing profile in place.
 */
export async function configureVpn(
  config: WireGuardPeerConfig,
): Promise<boolean> {
  return await VaultWG.configureVpn(config);
}

/**
 * Starts the WireGuard tunnel. Must be called after {@link configureVpn}.
 */
export async function startVpn(): Promise<boolean> {
  return await VaultWG.startVpn();
}

/**
 * Disconnects the active WireGuard tunnel.
 */
export function stopVpn(): void {
  VaultWG.stopVpn();
}

/**
 * Returns the current system VPN tunnel status.
 */
export function getVpnStatus(): NativeVpnStatus {
  return VaultWG.getVpnStatus();
}

/**
 * Subscribe to real-time VPN status changes.
 */
export function addVpnStatusListener(
  listener: (event: { status: NativeVpnStatus }) => void,
): EventSubscription {
  return emitter.addListener("onVpnStatusChange", listener);
}
