// PacketTunnelProvider.swift
//
// Packet Tunnel Provider extension bundled with react-native-vault-wg.
//
// Compiled as part of the tunnel extension target that the package's Expo
// config plugin adds to the consumer's Xcode project. The extension target
// gets the WireGuardKit SPM dependency and the correct entitlements wired
// up automatically on `expo prebuild`.

import NetworkExtension
import os
#if canImport(WireGuardKit)
import WireGuardKit
#endif

class PacketTunnelProvider: NEPacketTunnelProvider {
  private let log = OSLog(subsystem: Bundle.main.bundleIdentifier ?? "vault-wg.tunnel", category: "PacketTunnelProvider")

  #if canImport(WireGuardKit)
  private lazy var adapter: WireGuardAdapter = {
    WireGuardAdapter(with: self) { logLevel, message in
      os_log("[WG %{public}@] %{public}@", log: self.log, type: .default, "\(logLevel)", message)
    }
  }()
  #endif

  override func startTunnel(
    options: [String: NSObject]?,
    completionHandler: @escaping (Error?) -> Void
  ) {
    os_log("startTunnel called", log: log, type: .default)

    guard
      let proto = self.protocolConfiguration as? NETunnelProviderProtocol,
      let providerConfig = proto.providerConfiguration,
      let wgQuickConfig = providerConfig["wgQuickConfig"] as? String
    else {
      completionHandler(NSError(
        domain: "vault-wg.tunnel",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "Missing wgQuickConfig in providerConfiguration"]
      ))
      return
    }

    #if canImport(WireGuardKit)
    guard let tunnelConfig = try? TunnelConfiguration(fromWgQuickConfig: wgQuickConfig) else {
      completionHandler(NSError(
        domain: "vault-wg.tunnel",
        code: 2,
        userInfo: [NSLocalizedDescriptionKey: "Failed to parse wgQuickConfig"]
      ))
      return
    }

    adapter.start(tunnelConfiguration: tunnelConfig) { error in
      if let error = error {
        os_log("adapter.start error: %{public}@", log: self.log, type: .error, "\(error)")
        completionHandler(error)
        return
      }
      os_log("WireGuard tunnel up", log: self.log, type: .default)
      completionHandler(nil)
    }
    #else
    completionHandler(NSError(
      domain: "vault-wg.tunnel",
      code: 3,
      userInfo: [NSLocalizedDescriptionKey: "WireGuardKit not linked. Add the Swift Package dependency to this target."]
    ))
    #endif
  }

  override func stopTunnel(
    with reason: NEProviderStopReason,
    completionHandler: @escaping () -> Void
  ) {
    os_log("stopTunnel called (reason: %{public}d)", log: log, type: .default, reason.rawValue)
    #if canImport(WireGuardKit)
    adapter.stop { error in
      if let error = error {
        os_log("adapter.stop error: %{public}@", log: self.log, type: .error, "\(error)")
      }
      completionHandler()
    }
    #else
    completionHandler()
    #endif
  }

  override func handleAppMessage(
    _ messageData: Data,
    completionHandler: ((Data?) -> Void)? = nil
  ) {
    completionHandler?(nil)
  }

  override func sleep(completionHandler: @escaping () -> Void) {
    completionHandler()
  }

  override func wake() {}
}
